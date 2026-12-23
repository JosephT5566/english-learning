<script lang="ts">
  import { onDestroy, untrack } from "svelte";
  import { beforeNavigate } from "$app/navigation";
  import { resolve } from "$app/paths";
  import { page } from "$app/state";
  import {
    ApiClientError,
    decideOAuthAuthorizeRequest,
    getOAuthAuthorizeRequest,
    type OAuthAuthorizeRequestDetails,
    type OAuthDecision,
  } from "$lib/api/client";
  import GoogleAuthButton from "$lib/components/GoogleAuthButton.svelte";
  import {
    clearSavedOAuthRequestId,
    isSafeOAuthRedirectUrl,
    isValidOAuthRequestId,
    readSavedOAuthRequestId,
    saveOAuthRequestId,
  } from "$lib/oauth/request";
  import { authOffline, authSession } from "$lib/stores/auth";

  type LoadError = {
    message: string;
    retryable: boolean;
  };

  const SCOPE_DESCRIPTIONS: Record<string, string> = {
    "mcp:read": "Read your decks, cards, and review data.",
    "mcp:propose":
      "Create card proposals that you must confirm in the app before they become cards.",
  };

  let initialized = $state(false);
  let requestId = $state<string | null>(null);
  let loading = $state(false);
  let details = $state<OAuthAuthorizeRequestDetails | null>(null);
  let loadError = $state<LoadError | null>(null);
  let decisionError = $state<string | null>(null);
  let submitting = $state(false);

  let loadedOwnerId = $state<number | null>(null);
  let loadedRequestId = $state<string | null>(null);
  let requestSequence = 0;

  let currentOwnerId = $derived(
    $authSession.kind === "authenticated" ? $authSession.profile.id : null,
  );
  let signedInEmail = $derived(
    $authSession.kind === "authenticated" ? $authSession.profile.email : "",
  );

  onDestroy(() => {
    requestSequence++;
  });

  beforeNavigate((navigation) => {
    if (navigation.willUnload) return;
    const targetPathname = navigation.to?.url.pathname;
    if (targetPathname !== resolve("/oauth/authorize")) {
      clearSavedOAuthRequestId();
    }
  });

  function scopeDescription(scope: string): string {
    return SCOPE_DESCRIPTIONS[scope] ?? "Access requested by this client.";
  }

  function resetDetailsState(): void {
    requestSequence++;
    loading = false;
    details = null;
    loadError = null;
    decisionError = null;
    submitting = false;
    loadedOwnerId = null;
    loadedRequestId = null;
  }

  async function loadAuthorizeRequest(
    id: string,
    ownerId: number,
  ): Promise<void> {
    const sequence = ++requestSequence;
    loading = true;
    details = null;
    loadError = null;
    decisionError = null;
    submitting = false;
    loadedOwnerId = ownerId;
    loadedRequestId = id;

    try {
      const result = await getOAuthAuthorizeRequest(id);
      if (sequence !== requestSequence || ownerId !== currentOwnerId) return;
      details = result;
      loading = false;
    } catch (cause) {
      if (sequence !== requestSequence || ownerId !== currentOwnerId) return;
      loading = false;
      if (cause instanceof ApiClientError && cause.status === 404) {
        clearSavedOAuthRequestId();
        loadError = {
          message:
            "This authorization request was not found, has expired, or has already been handled. Start sign-in again from your client.",
          retryable: false,
        };
        return;
      }
      if (cause instanceof ApiClientError) {
        loadError = {
          message: cause.retryable
            ? "Could not load the authorization request. Check your connection and try again."
            : cause.message,
          retryable: cause.retryable,
        };
        return;
      }
      loadError = {
        message: "Could not load the authorization request. Please try again.",
        retryable: true,
      };
    }
  }

  async function handleDecision(decision: OAuthDecision): Promise<void> {
    if (
      submitting ||
      !requestId ||
      !details ||
      $authSession.kind !== "authenticated"
    ) {
      return;
    }
    const ownerId = $authSession.profile.id;
    const sequence = requestSequence;
    submitting = true;
    decisionError = null;

    try {
      const result = await decideOAuthAuthorizeRequest(requestId, decision);
      if (sequence !== requestSequence || ownerId !== currentOwnerId) return;
      if (!isSafeOAuthRedirectUrl(result.redirect_url)) {
        submitting = false;
        decisionError =
          "The server returned an invalid redirect address. No redirect was performed.";
        return;
      }
      clearSavedOAuthRequestId();
      window.location.assign(result.redirect_url);
    } catch (cause) {
      if (sequence !== requestSequence || ownerId !== currentOwnerId) return;
      submitting = false;
      if (cause instanceof ApiClientError && cause.status === 404) {
        clearSavedOAuthRequestId();
        details = null;
        loadError = {
          message:
            "This authorization request was not found, has expired, or has already been handled. Start sign-in again from your client.",
          retryable: false,
        };
        return;
      }
      decisionError =
        cause instanceof ApiClientError
          ? cause.message
          : "Could not submit your decision. Please try again.";
    }
  }

  $effect(() => {
    const hasQueryRequestId = page.url.searchParams.has("request_id");
    const queryRequestId = page.url.searchParams.get("request_id");
    untrack(() => {
      if (hasQueryRequestId) {
        if (isValidOAuthRequestId(queryRequestId)) {
          saveOAuthRequestId(queryRequestId);
          requestId = queryRequestId;
        } else {
          clearSavedOAuthRequestId();
          requestId = null;
        }
      } else {
        requestId = readSavedOAuthRequestId();
      }
      initialized = true;
    });
  });

  $effect(() => {
    const session = $authSession;
    const activeRequestId = requestId;
    const ready = initialized;

    untrack(() => {
      if (!ready) return;
      if (session.kind === "initializing") {
        loading = true;
        return;
      }
      if (session.kind !== "authenticated") {
        resetDetailsState();
        return;
      }
      if (!activeRequestId) {
        resetDetailsState();
        return;
      }
      const ownerId = session.profile.id;
      if (loadedOwnerId !== ownerId || loadedRequestId !== activeRequestId) {
        void loadAuthorizeRequest(activeRequestId, ownerId);
      }
    });
  });
</script>

<svelte:head>
  <title>Authorize access — English Learning</title>
</svelte:head>

<section class="consent-page" aria-labelledby="consent-heading">
  <div class="consent-card">
    <p class="eyebrow">MCP OAuth</p>
    <h1 id="consent-heading">Authorize access</h1>

    {#if $authOffline}
      <div class="alert-box" role="alert">
        <p>
          You're offline. Reconnect to review and approve this authorization
          request.
        </p>
      </div>
    {:else if !initialized || $authSession.kind === "initializing"}
      <p class="status-copy">Preparing authorization request...</p>
    {:else if !requestId}
      <div class="alert-box" role="alert">
        <p>
          This authorization request is missing or invalid. Start sign-in again
          from your client.
        </p>
      </div>
    {:else if $authSession.kind !== "authenticated"}
      <p class="lead-copy">
        Sign in to continue reviewing this access request.
      </p>
      <div class="signin-wrap">
        <GoogleAuthButton />
      </div>
    {:else if loading}
      <p class="status-copy">Loading authorization request...</p>
    {:else if loadError}
      <div class="alert-box" role="alert">
        <p>{loadError.message}</p>
      </div>
      {#if loadError.retryable}
        <div class="actions">
          <button
            type="button"
            class="secondary-button"
            onclick={() => {
              if (requestId && currentOwnerId !== null) {
                void loadAuthorizeRequest(requestId, currentOwnerId);
              }
            }}
          >
            Try again
          </button>
        </div>
      {/if}
    {:else if details}
      <p class="account-line">
        Signed in as <span class="account-email">{signedInEmail}</span>
      </p>

      <dl class="detail-list">
        <div class="detail-item">
          <dt>Client</dt>
          <dd>
            <span class="client-name"
              >{details.client_name?.trim() || "Unnamed client"}</span
            >
            <span class="unverified-note">Unverified client name</span>
          </dd>
        </div>

        <div class="detail-item">
          <dt>Redirect host</dt>
          <dd class="mono-value">{details.redirect_host}</dd>
        </div>
      </dl>

      {#if details.redirect_is_loopback}
        <div class="warning-box" role="note">
          <p>
            This client redirects to a local loopback address on your device.
            Approve only if you started this sign-in here.
          </p>
        </div>
      {/if}

      <div class="scopes-block">
        <h2>Requested permissions</h2>
        <ul class="scope-list">
          {#each details.scopes as scope (scope)}
            <li>{scope}: {scopeDescription(scope)}</li>
          {/each}
        </ul>
      </div>

      {#if decisionError}
        <div class="alert-box" role="alert">
          <p>{decisionError}</p>
        </div>
      {/if}

      <div class="actions">
        <button
          type="button"
          class="primary-button"
          disabled={submitting}
          aria-busy={submitting}
          onclick={() => void handleDecision("approve")}
        >
          Approve
        </button>
        <button
          type="button"
          class="secondary-button"
          disabled={submitting}
          aria-busy={submitting}
          onclick={() => void handleDecision("deny")}
        >
          Deny
        </button>
      </div>
    {/if}
  </div>
</section>

<style>
  .consent-page {
    width: min(100%, 34rem);
    box-sizing: border-box;
    margin: 0 auto;
    padding: clamp(2rem, 6vh, 4rem) 1rem 3rem;
  }

  .consent-card {
    padding: clamp(1.25rem, 4vw, 2rem);
    border: 1px solid rgba(64, 117, 166, 0.22);
    border-radius: 0.9rem;
    background: rgba(255, 255, 255, 0.72);
    box-shadow: 0 7px 24px rgba(47, 78, 105, 0.07);
  }

  .eyebrow {
    margin: 0;
    color: #4075a6;
    font-family: var(--font-mono);
    font-size: 0.72rem;
    font-weight: 700;
    letter-spacing: 0.12em;
    text-transform: uppercase;
  }

  h1 {
    margin: 0.35rem 0 0;
    color: #20394e;
    font-family: "Bodoni Moda", Georgia, serif;
    font-size: clamp(1.9rem, 6vw, 2.5rem);
    font-weight: 600;
    line-height: 1.05;
    text-align: left;
  }

  h2 {
    margin: 0;
    color: #20394e;
    font-size: 0.95rem;
    font-weight: 700;
  }

  .lead-copy,
  .status-copy,
  .account-line {
    margin: 1rem 0 0;
    color: #526b7f;
    font-size: 0.95rem;
  }

  .account-email {
    color: #20394e;
    font-weight: 700;
    word-break: break-word;
  }

  .signin-wrap {
    margin-top: 1.25rem;
  }

  .signin-wrap :global(button) {
    width: 100%;
    min-height: 44px;
  }

  .detail-list {
    display: grid;
    gap: 0.85rem;
    margin: 1.25rem 0 0;
    padding: 1rem;
    border: 1px solid rgba(64, 117, 166, 0.18);
    border-radius: 0.75rem;
    background: rgba(255, 255, 255, 0.65);
  }

  .detail-item {
    display: grid;
    gap: 0.2rem;
  }

  dt {
    color: #60788c;
    font-family: var(--font-mono);
    font-size: 0.72rem;
    font-weight: 700;
    letter-spacing: 0.08em;
    text-transform: uppercase;
  }

  dd {
    margin: 0;
    color: #20394e;
    display: flex;
    flex-wrap: wrap;
    align-items: baseline;
    gap: 0.5rem;
    word-break: break-word;
  }

  .client-name {
    font-weight: 700;
    font-size: 1.05rem;
  }

  .unverified-note {
    display: inline-block;
    padding: 0.15rem 0.5rem;
    border-radius: 999px;
    background: rgba(180, 107, 57, 0.12);
    color: #8c4f24;
    font-size: 0.75rem;
    font-weight: 600;
  }

  .mono-value {
    font-family: var(--font-mono);
    font-size: 0.9rem;
  }

  .warning-box {
    margin-top: 1rem;
    padding: 0.85rem 1rem;
    border: 1px solid rgba(180, 107, 57, 0.35);
    border-radius: 0.75rem;
    background: rgba(180, 107, 57, 0.1);
    color: #6e3c19;
    font-size: 0.88rem;
  }

  .warning-box p,
  .alert-box p {
    margin: 0;
  }

  .alert-box {
    margin-top: 1.25rem;
    padding: 0.9rem 1rem;
    border: 1px solid rgba(163, 70, 70, 0.35);
    border-radius: 0.75rem;
    background: rgba(163, 70, 70, 0.08);
    color: #8b3030;
    font-size: 0.92rem;
  }

  .scopes-block {
    margin-top: 1.25rem;
  }

  .scope-list {
    display: grid;
    gap: 0.65rem;
    margin: 0.65rem 0 0;
    padding: 0;
    list-style: none;
  }

  .scope-list li {
    padding: 0.75rem 0.9rem;
    border: 1px solid rgba(64, 117, 166, 0.18);
    border-radius: 0.65rem;
    background: rgba(255, 255, 255, 0.6);
    color: #20394e;
    font-size: 0.92rem;
    line-height: 1.45;
  }

  .actions {
    display: flex;
    flex-wrap: wrap;
    gap: 0.75rem;
    margin-top: 1.5rem;
  }

  .primary-button,
  .secondary-button {
    flex: 1 1 8rem;
    min-height: 44px;
    padding: 0.7rem 1rem;
    border-radius: 0.65rem;
    font-size: 0.95rem;
    font-weight: 700;
    cursor: pointer;
    transition:
      background-color 160ms ease-out,
      border-color 160ms ease-out;
  }

  .primary-button {
    border: 0;
    background: #315f89;
    color: white;
  }

  .primary-button:hover:enabled {
    background: #264f73;
  }

  .secondary-button {
    border: 1px solid rgba(64, 117, 166, 0.35);
    background: rgba(255, 255, 255, 0.8);
    color: #315f89;
  }

  .secondary-button:hover:enabled {
    background: white;
    border-color: rgba(64, 117, 166, 0.55);
  }

  .primary-button:disabled,
  .secondary-button:disabled {
    opacity: 0.6;
    cursor: not-allowed;
  }

  .primary-button:focus-visible,
  .secondary-button:focus-visible {
    outline: 2px solid #315f89;
    outline-offset: 2px;
  }

  @media (prefers-reduced-motion: reduce) {
    .primary-button,
    .secondary-button {
      transition: none;
    }
  }
</style>
