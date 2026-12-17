<script lang="ts">
  import { onDestroy, tick, untrack } from "svelte";
  import { resolve } from "$app/paths";
  import { authSession, canWrite, signInOpen } from "$lib/stores/auth";
  import { setPendingProposalsCount } from "$lib/stores/cardProposals";
  import {
    ApiClientError,
    dismissCardProposal,
    getDeck,
    listCardProposals,
  } from "$lib/api/client";
  import type { CardDetail, CardProposal, Deck } from "$lib/api/contracts";
  import type { CardProposalPayload } from "$lib/assistant/pending";
  import AssistantCardProposal from "$lib/components/AssistantCardProposal.svelte";
  import ReadError from "$lib/components/ReadError.svelte";
  import type { ReadErrorCopy } from "$lib/management/errors";

  type ViewState = "loading" | "ready" | "error";
  type InboxNotice =
    | {
        kind: "committed";
        deckTitle: string;
        createdCards: CardDetail[];
        skippedCount: number;
      }
    | { kind: "dismissed" | "gone"; message: string };

  let viewState = $state<ViewState>("loading");
  let proposals = $state<CardProposal[]>([]);
  let decksById = $state<Record<string, Deck>>({});
  let loadError = $state<ReadErrorCopy | null>(null);
  let notice = $state<InboxNotice | null>(null);
  let noticeElement = $state<HTMLDivElement>();

  let currentOwnerId = $derived(
    $authSession.kind === "authenticated" || $authSession.kind === "expired"
      ? ($authSession.profile?.id ?? null)
      : null,
  );
  let loadedOwnerId = $state<number | null>(null);
  let ownerInitialized = $state(false);
  let hasLoadedProposals = $state(false);
  let requestSequence = 0;

  onDestroy(() => {
    requestSequence++;
  });

  function proposalReadErrorCopy(cause: unknown): ReadErrorCopy {
    if (!(cause instanceof ApiClientError)) {
      return {
        title: "Pending proposals are unavailable",
        message: "Check your connection and try again.",
        retryable: true,
      };
    }
    if (cause.status === 401 || cause.kind === "authentication") {
      return {
        title: "Sign in required",
        message: "Sign in again before viewing pending proposals.",
        requestId: cause.requestId,
        retryable: false,
      };
    }
    return {
      title: "Pending proposals are unavailable",
      message: cause.retryable
        ? "Check your connection and try again."
        : cause.message,
      requestId: cause.requestId,
      retryable: true,
    };
  }

  function inferredLanguage(item: CardProposal): "en" | "ja" {
    return item.cards.some(
      (entry) =>
        Boolean(entry.fields.reading?.trim()) ||
        Boolean(entry.fields.romanization?.trim()),
    )
      ? "ja"
      : "en";
  }

  function toProposalPayload(
    item: CardProposal,
    deck: Deck | undefined,
  ): CardProposalPayload {
    return {
      proposal_id: item.proposal_id,
      deck: {
        id: item.deck_id,
        title: deck?.title ?? "Unknown deck",
        target_language: deck?.target_language ?? inferredLanguage(item),
      },
      drafts: item.cards.map((entry) => entry.fields),
      warnings: item.warnings,
    };
  }

  async function focusNotice(
    sequence: number,
    owner: number | null,
  ): Promise<void> {
    await tick();
    if (sequence === requestSequence && owner === currentOwnerId) {
      noticeElement?.focus();
    }
  }

  async function loadProposals(): Promise<void> {
    if (!$canWrite) return;
    const owner = currentOwnerId;
    if (owner === null) return;
    const sequence = ++requestSequence;
    viewState = "loading";
    loadError = null;
    try {
      const items = await listCardProposals();
      if (sequence !== requestSequence || owner !== currentOwnerId) return;

      const distinctDeckIds = [...new Set(items.map((item) => item.deck_id))];
      const missingDeckIds = distinctDeckIds.filter((id) => !(id in decksById));
      if (missingDeckIds.length > 0) {
        const results = await Promise.allSettled(
          missingDeckIds.map(
            async (deckId) => [deckId, await getDeck(deckId)] as const,
          ),
        );
        if (sequence !== requestSequence || owner !== currentOwnerId) return;
        const nextDecks = { ...decksById };
        for (const result of results) {
          if (result.status === "fulfilled") {
            const [deckId, deck] = result.value;
            nextDecks[deckId] = deck;
          }
        }
        decksById = nextDecks;
      }

      proposals = items;
      hasLoadedProposals = true;
      setPendingProposalsCount(items.length);
      viewState = "ready";
    } catch (cause) {
      if (sequence !== requestSequence || owner !== currentOwnerId) return;
      loadError = proposalReadErrorCopy(cause);
      viewState = "error";
    }
  }

  function handleCommitted(
    proposal: CardProposal,
    createdCards: CardDetail[],
  ): void {
    const deck = decksById[proposal.deck_id];
    const sequence = requestSequence;
    const owner = currentOwnerId;
    proposals = proposals.filter(
      (item) => item.proposal_id !== proposal.proposal_id,
    );
    setPendingProposalsCount(proposals.length);
    notice = {
      kind: "committed",
      deckTitle: deck?.title ?? "Unknown deck",
      createdCards,
      skippedCount: Math.max(0, proposal.cards.length - createdCards.length),
    };
    void focusNotice(sequence, owner);
  }

  async function handleDismiss(proposalId: string): Promise<void> {
    const owner = currentOwnerId;
    const sequence = requestSequence;
    try {
      await dismissCardProposal(proposalId);
      if (owner !== currentOwnerId || sequence !== requestSequence) return;
      proposals = proposals.filter((item) => item.proposal_id !== proposalId);
      setPendingProposalsCount(proposals.length);
      notice = {
        kind: "dismissed",
        message: "Dismissed. No cards were added.",
      };
      void focusNotice(sequence, owner);
    } catch (cause) {
      if (
        cause instanceof ApiClientError &&
        cause.status === 404 &&
        cause.code === "card_proposal_not_found"
      ) {
        if (owner !== currentOwnerId || sequence !== requestSequence) return;
        proposals = proposals.filter((item) => item.proposal_id !== proposalId);
        setPendingProposalsCount(proposals.length);
        notice = {
          kind: "gone",
          message:
            "This proposal was already expired, dismissed, or handled.",
        };
        void focusNotice(sequence, owner);
        return;
      }
      throw cause;
    }
  }

  $effect(() => {
    const session = $authSession;
    const nextOwner =
      session.kind === "authenticated" || session.kind === "expired"
        ? (session.profile?.id ?? null)
        : null;
    untrack(() => {
      if (session.kind === "signed-out" || session.kind === "guest") {
        loadedOwnerId = null;
        ownerInitialized = false;
        hasLoadedProposals = false;
        requestSequence++;
        proposals = [];
        decksById = {};
        loadError = null;
        notice = null;
        viewState = "ready";
        return;
      }
      if (session.kind === "initializing") {
        ownerInitialized = false;
        requestSequence++;
        viewState = "loading";
        return;
      }
      if (nextOwner !== loadedOwnerId) {
        loadedOwnerId = nextOwner;
        ownerInitialized = false;
        hasLoadedProposals = false;
        requestSequence++;
        proposals = [];
        decksById = {};
        loadError = null;
        notice = null;
      }
      if (session.kind === "expired") {
        if (!hasLoadedProposals) {
          ownerInitialized = false;
          requestSequence++;
          loadError = null;
        }
        if (viewState === "loading") {
          viewState = "ready";
        }
        return;
      }
      if (session.kind === "authenticated" && !ownerInitialized) {
        ownerInitialized = true;
        void loadProposals();
      }
    });
  });
</script>

<svelte:head>
  <title>Pending proposals · English Learning</title>
  <meta
    name="description"
    content="Review, edit, and confirm card drafts suggested by external assistants."
  />
</svelte:head>

<section class="management-page inbox-page">
  <div class="management-heading">
    <div>
      <p class="management-eyebrow">Card proposals</p>
      <h1>Pending proposals</h1>
      <p class="management-subtitle">
        Drafts suggested by external assistants. Review, edit, then add the ones
        you want. Proposals expire after 7 days.
      </p>
    </div>
  </div>

  {#if $authSession.kind === "signed-out" || $authSession.kind === "guest"}
    <section class="read-state">
      <h2>Account required</h2>
      <p>
        Pending card proposals belong to your private account. Sign in with
        Google to review and confirm them.
      </p>
      <button
        type="button"
        class="primary-button sign-in-action"
        onclick={() => signInOpen.set(true)}>Continue with Google</button
      >
    </section>
  {:else if $authSession.kind === "expired" && !hasLoadedProposals}
    <section class="read-state">
      <h2>Session ended</h2>
      <p>
        Sign in again with Google to view and manage your pending card
        proposals.
      </p>
      <button
        type="button"
        class="primary-button sign-in-action"
        onclick={() => signInOpen.set(true)}>Sign in again</button
      >
    </section>
  {:else if viewState === "loading"}
    <section class="read-state" aria-live="polite">
      Loading pending proposals…
    </section>
  {:else if viewState === "error" && loadError}
    <ReadError {...loadError} onretry={loadProposals} />
  {:else}
    {#if notice}
      <div
        class="inbox-notice"
        role="status"
        aria-live="polite"
        tabindex="-1"
        bind:this={noticeElement}
      >
        {#if notice.kind === "committed"}
          <h2>
            Added to {notice.deckTitle} · {notice.createdCards.length}
            {notice.createdCards.length === 1 ? "card" : "cards"}
          </h2>
          {#if notice.createdCards.length > 0}
            <ul>
              {#each notice.createdCards as card (card.id)}
                <li>
                  <a href={resolve("/cards/[cardId]", { cardId: card.id })}
                    >{card.term}</a
                  >
                </li>
              {/each}
            </ul>
          {/if}
          {#if notice.skippedCount > 0}
            <p class="notice-sub">
              This proposal is now handled. {notice.skippedCount}
              {notice.skippedCount === 1
                ? "unselected draft was"
                : "unselected drafts were"} not kept.
            </p>
          {/if}
        {:else}
          <p>{notice.message}</p>
        {/if}
      </div>
    {/if}

    {#if proposals.length === 0}
      <section class="read-state">
        <h2>No pending proposals</h2>
        <p>
          When an external assistant proposes cards, they will wait here for
          your review.
        </p>
      </section>
    {:else}
      <p class="inbox-count">
        {proposals.length}
        {proposals.length === 1 ? "pending proposal" : "pending proposals"} ·
        oldest first
      </p>
      {#each proposals as item (`${loadedOwnerId}:${item.proposal_id}`)}
        {@const deck = decksById[item.deck_id]}
        <AssistantCardProposal
          source="inbox"
          proposal={toProposalPayload(item, deck)}
          idempotencyKeys={item.cards.map((entry) => entry.idempotency_key)}
          deckKnown={Boolean(deck)}
          deckArchived={Boolean(deck?.archived_at)}
          expiresAt={item.expires_at}
          oncommitted={(cards) => handleCommitted(item, cards)}
          ondismiss={() => handleDismiss(item.proposal_id)}
        />
      {/each}
    {/if}
  {/if}
</section>

<style>
  .sign-in-action {
    margin-top: 1rem;
  }

  .inbox-count {
    margin: 0 0 0.75rem;
    color: #60788c;
    font-family: var(--font-mono);
    font-size: 0.75rem;
    font-weight: 700;
    letter-spacing: 0.08em;
    text-transform: uppercase;
  }

  .inbox-notice {
    margin: 0 0 1.25rem;
    padding: 1rem 1.15rem;
    border: 1px solid rgba(64, 117, 166, 0.25);
    border-left: 4px solid #4075a6;
    border-radius: 0.85rem;
    background: rgba(255, 255, 255, 0.78);
    color: #20394e;
  }

  .inbox-notice:focus-visible {
    outline: 3px solid #4075a680;
    outline-offset: 2px;
  }

  .inbox-notice h2 {
    margin: 0;
    font-family: var(--font-body);
    font-size: 1.05rem;
    font-weight: 700;
  }

  .inbox-notice p {
    margin: 0;
  }

  .inbox-notice .notice-sub {
    margin-top: 0.45rem;
    color: #60788c;
    font-size: 0.86rem;
  }

  .inbox-notice ul {
    display: flex;
    flex-wrap: wrap;
    gap: 0.5rem 1rem;
    margin: 0.55rem 0 0;
    padding: 0;
    list-style: none;
  }

  .inbox-notice a {
    color: #315f89;
    font-weight: 700;
    text-decoration: underline;
  }

  .inbox-page :global(.proposal-panel) {
    margin: 0 0 1.25rem;
    padding: 1.1rem 1.2rem 1.2rem;
    border: 1px solid rgba(64, 117, 166, 0.2);
    border-left: 4px solid #4075a6;
    border-radius: 0.9rem;
    background: rgba(255, 255, 255, 0.68);
    box-shadow: 0 7px 24px rgba(47, 78, 105, 0.07);
  }

  .inbox-page :global(.proposal-panel h2),
  .inbox-page :global(.proposal-panel h3) {
    margin: 0;
    font-family: var(--font-body);
    font-size: 1.08rem;
    font-weight: 700;
    color: #20394e;
  }

  .inbox-page :global(.proposal-meta) {
    display: flex;
    flex-wrap: wrap;
    gap: 0.4rem;
    margin: 0.55rem 0 0;
    align-items: center;
  }

  .inbox-page :global(.deck-chip) {
    padding: 0.18rem 0.6rem;
    border-radius: 999px;
    background: #4075a6;
    color: white;
    font-size: 0.8rem;
    font-weight: 700;
  }

  .inbox-page :global(.archived-chip) {
    padding: 0.16rem 0.55rem;
    border-radius: 999px;
    border: 1px solid rgba(180, 107, 57, 0.5);
    background: rgba(180, 107, 57, 0.12);
    color: #89502b;
    font-size: 0.78rem;
    font-weight: 700;
  }

  .inbox-page :global(.meta-chip) {
    display: inline-flex;
    align-items: center;
    gap: 0.3rem;
    padding: 0.15rem 0.55rem;
    border-radius: 999px;
    border: 1px solid rgba(64, 117, 166, 0.3);
    background: rgba(255, 255, 255, 0.7);
    color: #405c73;
    font-size: 0.8rem;
  }

  .inbox-page :global(.proposal-sub) {
    margin: 0.45rem 0 0;
    color: #60788c;
    font-size: 0.85rem;
  }

  .inbox-page :global(.proposal-rows) {
    list-style: none;
    margin: 0.4rem 0 0;
    padding: 0;
  }

  .inbox-page :global(.proposal-row) {
    border-bottom: 1px solid #4075a633;
    padding: 0.8rem 0;
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 0.6rem;
  }

  .inbox-page :global(.proposal-removed) {
    border-bottom: 1px solid #4075a633;
    padding: 0.75rem 0;
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: 0.6rem;
    color: #60788c;
  }

  .inbox-page :global(.proposal-row label) {
    flex: 1;
    min-width: 10rem;
    display: flex;
    gap: 0.6rem;
    align-items: start;
    cursor: pointer;
  }

  .inbox-page :global(.proposal-row input) {
    margin-top: 0.3rem;
    accent-color: #4075a6;
    width: 1.1rem;
    height: 1.1rem;
  }

  .inbox-page :global(.proposal-row strong) {
    color: #20394e;
    overflow-wrap: anywhere;
  }

  .inbox-page :global(.proposal-row.unchecked strong) {
    color: #60788c;
  }

  .inbox-page :global(.proposal-meaning) {
    display: block;
    color: #60788c;
    overflow-wrap: anywhere;
  }

  .inbox-page :global(.proposal-detail) {
    display: block;
    color: #60788c;
    font-size: 0.82rem;
    margin-top: 0.15rem;
    overflow-wrap: anywhere;
  }

  .inbox-page :global(.proposal-row-actions) {
    display: flex;
    gap: 0.5rem;
    flex-wrap: wrap;
  }

  .inbox-page :global(.assistant-proposal button),
  .inbox-page :global(.assistant-proposal a) {
    font: inherit;
  }

  .inbox-page :global(.assistant-proposal button) {
    min-height: 2.75rem;
    border: 1px solid #4075a655;
    border-radius: 0.65rem;
    padding: 0.5rem 0.8rem;
    background: #ffffffb8;
    color: #315f89;
    font-weight: 700;
    cursor: pointer;
  }

  .inbox-page :global(.assistant-proposal button:disabled) {
    opacity: 0.55;
    cursor: not-allowed;
  }

  .inbox-page :global(.assistant-proposal .proposal-confirm) {
    background: #ff3e00;
    border-color: #ff3e00;
    color: white;
  }

  .inbox-page :global(.assistant-proposal .proposal-danger) {
    color: #a34646;
  }

  .inbox-page :global(.proposal-warning) {
    display: inline-flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 0.35rem;
    color: #89502b;
    border: 1px solid #b46b3980;
    border-radius: 999px;
    padding: 0.1rem 0.5rem;
    font-size: 0.8rem;
  }

  .inbox-page :global(.proposal-warning .proposal-badge) {
    font-weight: 700;
  }

  .inbox-page :global(.assistant-proposal a) {
    color: #315f89;
    text-decoration: underline;
  }

  .inbox-page :global(.partial-note) {
    display: flex;
    gap: 0.45rem;
    align-items: flex-start;
    margin: 0.8rem 0 0;
    padding: 0.55rem 0.7rem;
    border-radius: 0.6rem;
    background: rgba(180, 107, 57, 0.08);
    color: #89502b;
    font-size: 0.85rem;
  }

  .inbox-page :global(.partial-note svg) {
    flex: none;
    margin-top: 0.2rem;
  }

  .inbox-page :global(.proposal-error) {
    margin-top: 0.8rem;
    padding: 0.7rem 0.8rem;
    border: 1px solid rgba(163, 70, 70, 0.35);
    border-radius: 0.6rem;
    color: #a34646;
    background: rgba(255, 247, 247, 0.8);
  }

  .inbox-page :global(.proposal-error h4) {
    margin: 0 0 0.25rem;
  }

  .inbox-page :global(.proposal-error p) {
    margin: 0;
  }

  .inbox-page :global(.proposal-actions) {
    display: flex;
    flex-wrap: wrap;
    gap: 0.5rem;
    margin-top: 0.9rem;
  }

  .inbox-page
    :global(.assistant-proposal :is(button, a, input):focus-visible) {
    outline: 3px solid #4075a680;
    outline-offset: 2px;
  }

  @media (max-width: 640px) {
    .inbox-page :global(.assistant-proposal .proposal-confirm) {
      width: 100%;
    }

    .inbox-page :global(.proposal-row-actions) {
      width: 100%;
      justify-content: flex-end;
    }
  }
</style>
