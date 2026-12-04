<script lang="ts">
  import { onMount, onDestroy } from "svelte";
  import { authSession, canWrite } from "$lib/stores/auth";
  import { resolve } from "$app/paths";
  import Icon from "@iconify/svelte";
  import GenAIConsentPanel from "$lib/components/GenAIConsentPanel.svelte";
  import SwipeCards from "$lib/components/SwipeCards.svelte";
  import {
    ApiClientError,
    getDueReviews,
    generateReviewDialogues,
    grantGenAIConsent,
    submitReviews,
  } from "$lib/api/client";
  import type {
    DueCard,
    ReviewContext,
    ReviewResult,
    ReviewSubmissionItem,
  } from "$lib/api/contracts";
  import { getProfile } from "$lib/auth";
  import { markPracticedToday } from "$lib/review/activity";
  import { contextFaces, toOwnedStudyCard, type CardAnswer } from "$lib/review/presentation";
  import {
    clearPendingSubmission,
    createPendingSubmission,
    loadPendingSubmission,
    savePendingSubmission,
    pendingReviewReplay,
    pendingReviewResult,
    type PendingReviewSubmission,
  } from "$lib/review/pending";

  let { ownerId }: { ownerId: number } = $props();
  let active = true;
  let operation = 0;
  onDestroy(() => {
    active = false;
    operation++;
  });

  type ReviewViewState =
    | "loading"
    | "reviewing"
    | "empty"
    | "submitting"
    | "retryable_error"
    | "authentication_required"
    | "conflict"
    | "rejected"
    | "success";

  let cards = $state<DueCard[]>([]);
  let stack: ReturnType<typeof SwipeCards> | undefined = $state();
  let contexts = $state<Record<string, ReviewContext>>({});
  let loadingIds = $state<string[]>([]);
  let contextState = $derived.by(() => {
    const states: Record<string, "loading" | "ready"> = {};
    for (const id of loadingIds) states[id] = "loading";
    for (const id of Object.keys(contexts)) states[id] = "ready";
    return states;
  });
  let consentRequired = $state(false);
  let generationIds: string[] = [];
  let granting = $state(false);
  let consentError = $state("");
  let answers = $state<ReviewSubmissionItem[]>([]);
  let pending = $state<PendingReviewSubmission | null>(null);
  let result = $state<ReviewResult | null>(null);
  let viewState = $state<ReviewViewState>("loading");
  let message = $state("");
  let requestId = $state<string | undefined>();
  let studyCards = $derived(cards.map(toOwnedStudyCard));
  let allAnswered = $derived(
    cards.length > 0 && answers.length === cards.length,
  );

  let replayingKey = $state("");
  let replayInProgress = $derived($pendingReviewReplay?.ownerId === ownerId);
  $effect(() => {
    const flight = $pendingReviewReplay;
    if (
      flight?.ownerId === ownerId &&
      pending?.idempotencyKey === flight.idempotencyKey &&
      replayingKey !== flight.idempotencyKey &&
      $authSession.kind === "authenticated" &&
      $authSession.profile.id === ownerId
    ) {
      replayingKey = flight.idempotencyKey;
      operation++;
      viewState = "submitting";
    }
    const replay = $pendingReviewResult;
    if (
      replay &&
      replay.ownerId === ownerId &&
      replay.idempotencyKey === pending?.idempotencyKey &&
      $authSession.kind === "authenticated" &&
      $authSession.profile.id === ownerId
    ) {
      pendingReviewResult.set(null);
      replayingKey = "";
      operation++;
      result = replay.result;
      pending = null;
      viewState = "success";
      markPracticedToday(String(ownerId));
    }
    if (replayingKey && flight?.idempotencyKey !== replayingKey) {
      replayingKey = "";
      if (pending && viewState === "submitting") {
        viewState = "retryable_error";
        message =
          "Your review is not confirmed yet. Retry the same submission.";
      }
    }
    if (
      $authSession.kind === "authenticated" &&
      $authSession.profile.id === ownerId &&
      viewState === "authentication_required"
    ) {
      void initialize();
    }
  });

  onMount(() => {
    void initialize();
  });

  async function initialize() {
    const subject = getProfile()?.id;
    if (!subject || !$canWrite) {
      showAuthenticationRequired();
      return;
    }

    const recovered = loadPendingSubmission(subject);
    if (recovered) {
      pending = recovered;
      answers = [...recovered.payload.items];
      viewState = "retryable_error";
      message =
        "Your previous review is not confirmed yet. Retry it with the original request.";
      return;
    }

    await loadCards();
  }

  async function loadCards() {
    if (!$canWrite || replayInProgress) return;
    const currentOperation = ++operation;
    viewState = "loading";
    message = "";
    requestId = undefined;
    cards = [];
    contexts = {};
    loadingIds = [];
    consentRequired = false;
    granting = false;
    consentError = "";
    answers = [];
    pending = null;
    result = null;
    try {
      const page = await getDueReviews("en", 10, { includeDialogues: true });
      if (!isCurrent(currentOperation)) return;
      cards = page.items;
      const dialogues = page.dialogues;
      applyContexts(dialogues?.items ?? []);
      cards = cards
        .map((card) => ({ card, ready: Boolean(contexts[card.id]), order: Math.random() }))
        .sort((a, b) => Number(b.ready) - Number(a.ready) || a.order - b.order)
        .map(({ card }) => card);

      viewState = cards.length ? "reviewing" : "empty";
      consentRequired = dialogues?.code === "genai_consent_required";
      // A consent-required GET processed no cards and deliberately returns no deferred IDs.
      // After a POST consent error, keep the original deferred batch: sync fallbacks used quota.
      generationIds = consentRequired
        ? page.items.map((card) => card.id)
        : dialogues?.deferred_card_ids ?? [];
      if (
        dialogues && !consentRequired &&
        dialogues.code !== "generation_not_configured" &&
        dialogues.code !== "unsupported_language"
      ) {
        void prepareDialogues(generationIds, currentOperation);
      }
    } catch (error) {
      if (isCurrent(currentOperation)) handleLoadFailure(error);
    }
  }

  function applyContexts(items: ReviewContext[]) {
    for (const item of items) {
      const card = cards.find((card) => card.id === item.card_id);
      if (
        card && !stack?.hasFlipped(card.id) &&
        (item.source === "generated" || item.source === "cached") &&
        contextFaces(toOwnedStudyCard(card), item)?.savedExample === false
      ) {
        contexts[card.id] = item;
      }
    }
  }

  async function prepareDialogues(ids: string[], currentOperation: number) {
    for (let attempt = 0; attempt < 2; attempt++) {
      const unseen = ids.filter((id) => !stack?.hasFlipped(id) && !contexts[id]).slice(0, 10);
      if (!unseen.length) break;
      loadingIds = unseen;
      try {
        const response = await generateReviewDialogues(unseen);
        if (!isCurrent(currentOperation)) return;
        applyContexts(response.items);
        break;
      } catch (error) {
        if (!isCurrent(currentOperation)) return;
        if (!(error instanceof ApiClientError)) break;
        if (error.kind === "authentication" || error.status === 401) break;
        if (error.status === 403) {
          consentRequired = error.code === "genai_consent_required";
          break;
        }
        if (error.code === "generation_not_configured" || !error.retryable) break;
      }
    }
    loadingIds = [];
  }

  async function grantConsent() {
    if (granting || !$canWrite) return;
    const currentOperation = operation;
    granting = true;
    consentError = "";
    try {
      const consent = await grantGenAIConsent();
      if (!isCurrent(currentOperation)) return;
      if (!consent.genai_consent_at) {
        consentError = "Could not grant consent. Please try again.";
        return;
      }
      consentRequired = false;
      void prepareDialogues(generationIds, currentOperation);
    } catch {
      if (isCurrent(currentOperation)) consentError = "Could not grant consent. Please try again.";
    } finally {
      if (isCurrent(currentOperation)) granting = false;
    }
  }

  function recordAnswer(answer: CardAnswer) {
    if (!$canWrite || replayInProgress || viewState !== "reviewing") return;
    const card = cards.find((item) => item.id === answer.cardId);
    if (!card || answers.some((item) => item.card_id === card.id)) return;
    answers = [
      ...answers,
      {
        card_id: card.id,
        decision: answer.decision,
        expected_version: card.review_state.version,
      },
    ];
    const command = pending
      ? { ...pending, payload: { items: answers } }
      : createPendingSubmission(ownerId, { items: answers });
    try {
      savePendingSubmission(command);
      pending = command;
    } catch {
      message =
        "Answers could not be saved on this device. Keep this page open and try again.";
    }
  }

  function isCurrent(currentOperation: number) {
    return (
      active && operation === currentOperation && getProfile()?.id === ownerId
    );
  }

  async function submit() {
    if (viewState === "submitting" || !$canWrite || replayInProgress) return;
    const subject = getProfile()?.id;
    if (!subject) {
      if (!pending && allAnswered) {
        pending = createPendingSubmission(ownerId, { items: answers });
        savePendingSubmission(pending);
      }
      showAuthenticationRequired();
      return;
    }
    let command = pending;
    if (
      command &&
      (command.ownerId !== subject || command.expiresAt <= Date.now())
    ) {
      clearPendingSubmission();
      pending = null;
      viewState = "rejected";
      message =
        command.ownerId !== subject
          ? "The previous review session was removed after the account changed."
          : "The unconfirmed review expired. Reload current reviews before answering again.";
      return;
    }
    if (!command) {
      command = createPendingSubmission(subject, { items: answers });
      savePendingSubmission(command);
      pending = command;
    }

    const currentOperation = ++operation;
    viewState = "submitting";
    message = "";
    requestId = undefined;
    try {
      const response = await submitReviews(
        command.payload,
        command.idempotencyKey,
      );
      if (!isCurrent(currentOperation)) return;
      result = response;
      clearPendingSubmission();
      pending = null;
      viewState = "success";
      markPracticedToday(String(ownerId));
    } catch (error) {
      if (
        active &&
        operation === currentOperation &&
        (!getProfile()?.id || getProfile()?.id === ownerId)
      ) {
        handleSubmissionFailure(error);
      }
    }
  }

  function handleLoadFailure(error: unknown) {
    if (error instanceof ApiClientError) {
      requestId = error.requestId;
      if (error.kind === "authentication") {
        showAuthenticationRequired();
        return;
      }
      message = error.retryable
        ? "Reviews could not be loaded. Please try again."
        : "Reviews are unavailable because the request was rejected.";
    } else {
      message = "Reviews could not be loaded because of an unexpected error.";
    }
    viewState = "rejected";
  }

  function handleSubmissionFailure(error: unknown) {
    if (!(error instanceof ApiClientError)) {
      viewState = "retryable_error";
      message = "Your review is not confirmed yet. Retry the same submission.";
      return;
    }

    requestId = error.requestId;
    if (error.kind === "authentication") {
      showAuthenticationRequired();
      return;
    }
    if (error.status === 409) {
      clearPendingSubmission();
      pending = null;
      viewState = "conflict";
      message =
        error.code === "stale_review_state"
          ? "A card changed after this review started. None of your answers were saved."
          : "This review conflicts with the current server state. None of your answers were saved.";
      return;
    }
    if (error.retryable || error.status === undefined || error.status >= 500) {
      viewState = "retryable_error";
      message = "Your review is not confirmed yet. Retry the same submission.";
      return;
    }

    clearPendingSubmission();
    pending = null;
    viewState = "rejected";
    message =
      error.status === 404
        ? "One or more review cards are no longer available. No answers were saved."
        : "The review was rejected. No answers were saved.";
  }

  function showAuthenticationRequired() {
    // Keep the current cards in place; the global strip owns reauthentication.
    if (cards.length) viewState = "reviewing";
    else if (pending) viewState = "retryable_error";
    else viewState = "authentication_required";
    message = "Your answers are not confirmed. Sign in again to send them.";
  }
</script>

<svelte:head>
  <title>Daily English review</title>
</svelte:head>

{#snippet consentPanel()}
  {#if consentRequired}
    <div class="review-consent max-h-[32dvh] w-full max-w-md shrink-0 overflow-y-auto">
      <GenAIConsentPanel
        consent="required"
        busy={granting}
        disabled={!$canWrite}
        updateConsent={grantConsent}
        error={consentError}
        failedAction="grant"
        onConfirmWithdraw={() => {}}
        onKeepConsent={() => {}}
      />
    </div>
  {/if}
{/snippet}

<div
  class="review-page-container flex min-h-0 w-full flex-1 flex-col items-center justify-center overflow-hidden bg-[var(--bg)] p-4"
>
  {#if viewState === "loading"}
    <div class="flex flex-col items-center gap-3" aria-live="polite">
      <Icon
        icon="svg-spinners:pulse-multiple"
        width="120px"
        height="120px"
        class="text-slate-400"
      />
      <span class="font-[Contrail_One] text-3xl text-slate-500">Loading...</span
      >
    </div>
  {:else if viewState === "reviewing"}
    <div class="flex min-h-0 w-full flex-1 flex-col items-center gap-4">
      <p class="review-progress font-[Contrail_One] text-slate-500" aria-live="polite">
        {Math.min(answers.length + 1, cards.length)} / {cards.length}
      </p>
      {@render consentPanel()}
      <SwipeCards
        bind:this={stack}
        {contexts}
        {contextState}
        contextual
        wordList={studyCards}
        onAnswer={recordAnswer}
        answerDisabled={!$canWrite || replayInProgress}
      />
      {#if allAnswered}
        <button
          class="review-action"
          disabled={!$canWrite || replayInProgress}
          onclick={() => void submit()}>Submit Results</button
        >
      {/if}
    </div>
  {:else if viewState === "empty"}
    {@render consentPanel()}
    <section class="review-status" aria-live="polite">
      <Icon icon="solar:cat-bold-duotone" width="120px" height="120px" />
      <h1>We don't have any cards for you today.</h1>
    </section>
  {:else if viewState === "submitting"}
    <section class="review-status" aria-live="polite">
      <Icon icon="svg-spinners:pulse-multiple" width="100px" height="100px" />
      <h1>Saving your review...</h1>
      <p>Keep this page open until the result is confirmed.</p>
    </section>
  {:else if viewState === "success"}
    <section class="review-status" aria-live="polite">
      <Icon icon="solar:confetti-bold-duotone" width="120px" height="120px" />
      <h1>Your review batch is saved!</h1>
      <p>{result?.items.length ?? 0} answers were saved.</p>
      <p>
        More cards may still be due. You can review another batch from home.
      </p>
      <a class="review-action" href={resolve("/")}>Back home</a>
    </section>
  {:else if viewState === "authentication_required"}
    <section class="review-status" role="alert">
      <h1>Sign in required</h1>
      <p>{message}</p>
      <a class="review-action" href={resolve("/")}>Go to sign in</a>
    </section>
  {:else if viewState === "conflict"}
    <section class="review-status" role="alert">
      <h1>Review not saved</h1>
      <p>{message}</p>
      <button
        class="review-action"
        disabled={!$canWrite || replayInProgress}
        onclick={() => void loadCards()}>Reload current reviews</button
      >
      {#if requestId}<small>Request ID: {requestId}</small>{/if}
    </section>
  {:else if viewState === "retryable_error"}
    <section class="review-status" role="alert">
      <h1>Review not confirmed</h1>
      <p>{message}</p>
      <button
        class="review-action"
        disabled={!$canWrite || replayInProgress}
        onclick={() => void submit()}>Retry submission</button
      >
      {#if requestId}<small>Request ID: {requestId}</small>{/if}
    </section>
  {:else}
    <section class="review-status" role="alert">
      <h1>Review unavailable</h1>
      <p>{message}</p>
      <button
        class="review-action"
        disabled={!$canWrite || replayInProgress}
        onclick={() => void loadCards()}>Reload reviews</button
      >
      {#if requestId}<small>Request ID: {requestId}</small>{/if}
    </section>
  {/if}
</div>

<style>
  .review-consent :global(.consent) {
    margin-top: 0;
    padding: 0.5rem 0.75rem;
  }

  .review-consent :global(p), .review-consent :global(details) {
    margin: 0.25rem 0;
  }

  .review-status {
    display: flex;
    max-width: 36rem;
    flex-direction: column;
    align-items: center;
    gap: 1rem;
    text-align: center;
    color: rgb(100 116 139);
  }

  .review-status h1 {
    font-family: "Contrail One", sans-serif;
    font-size: 1.875rem;
  }

  .review-action {
    margin-top: 1rem;
    cursor: pointer;
    border-radius: 0.5rem;
    background: rgb(16 185 129);
    padding: 0.75rem 1.5rem;
    font-family: "Contrail One", sans-serif;
    color: white;
    text-decoration: none;
  }

  .review-action:hover {
    background: rgb(5 150 105);
  }
</style>
