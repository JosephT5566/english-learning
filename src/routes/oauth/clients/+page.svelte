<script lang="ts">
  import { onDestroy, untrack } from "svelte";
  import {
    ApiClientError,
    listOAuthGrants,
    revokeOAuthGrant,
    type OAuthGrant,
  } from "$lib/api/client";
  import { authOffline, authSession } from "$lib/stores/auth";

  const SCOPE_DESCRIPTIONS: Record<string, string> = {
    "mcp:read": "Read your decks, cards, and review data.",
    "mcp:propose":
      "Create card proposals that you must confirm in the app before they become cards.",
  };

  let loading = $state(false);
  let grants = $state<OAuthGrant[]>([]);
  let unavailable = $state(false);
  let loadError = $state<string | null>(null);
  let revokeError = $state<string | null>(null);
  let statusMessage = $state<string | null>(null);
  let revokingIds = $state<string[]>([]);

  let loadedOwnerId = $state<number | null>(null);
  let requestSequence = 0;

  let currentOwnerId = $derived(
    $authSession.kind === "authenticated" ? $authSession.profile.id : null,
  );

  onDestroy(() => {
    requestSequence++;
  });

  function scopeDescription(scope: string): string {
    return SCOPE_DESCRIPTIONS[scope] ?? "Access granted to this client.";
  }

  function displayClientName(name: string | null): string {
    return name?.trim() || "Unnamed client";
  }

  function formatTimestamp(iso: string): string {
    const parsed = new Date(iso);
    if (Number.isNaN(parsed.getTime())) return iso;
    return parsed.toLocaleString(undefined, {
      dateStyle: "medium",
      timeStyle: "short",
    });
  }

  function resetState(): void {
    requestSequence++;
    loading = false;
    grants = [];
    unavailable = false;
    loadError = null;
    revokeError = null;
    statusMessage = null;
    revokingIds = [];
    loadedOwnerId = null;
  }

  async function loadGrants(ownerId: number): Promise<void> {
    const sequence = ++requestSequence;
    loading = true;
    grants = [];
    unavailable = false;
    loadError = null;
    revokeError = null;
    statusMessage = null;
    revokingIds = [];
    loadedOwnerId = ownerId;

    try {
      const result = await listOAuthGrants();
      if (sequence !== requestSequence || ownerId !== currentOwnerId) return;
      grants = result;
      loading = false;
    } catch (cause) {
      if (sequence !== requestSequence || ownerId !== currentOwnerId) return;
      loading = false;
      grants = [];
      if (cause instanceof ApiClientError && cause.status === 404) {
        unavailable = true;
        return;
      }
      if (cause instanceof ApiClientError) {
        loadError = cause.retryable
          ? "Could not load connected MCP clients. Check your connection and try again."
          : cause.message;
        return;
      }
      loadError = "Could not load connected MCP clients. Please try again.";
    }
  }

  async function handleRevoke(grant: OAuthGrant): Promise<void> {
    if (
      revokingIds.includes(grant.id) ||
      $authSession.kind !== "authenticated"
    ) {
      return;
    }
    const ownerId = $authSession.profile.id;
    const sequence = requestSequence;
    revokingIds = [...revokingIds, grant.id];
    revokeError = null;
    statusMessage = null;

    try {
      await revokeOAuthGrant(grant.id);
      if (sequence !== requestSequence || ownerId !== currentOwnerId) return;
      grants = grants.filter((item) => item.id !== grant.id);
      revokingIds = revokingIds.filter((id) => id !== grant.id);
      statusMessage = "Revoked access for this client.";
    } catch (cause) {
      if (sequence !== requestSequence || ownerId !== currentOwnerId) return;
      revokingIds = revokingIds.filter((id) => id !== grant.id);
      revokeError =
        cause instanceof ApiClientError
          ? cause.message
          : "Could not revoke this client. Please try again.";
    }
  }

  $effect(() => {
    const session = $authSession;
    untrack(() => {
      if (session.kind === "initializing") {
        resetState();
        loading = true;
        return;
      }
      if (session.kind !== "authenticated") {
        resetState();
        return;
      }
      const ownerId = session.profile.id;
      if (loadedOwnerId !== ownerId) {
        void loadGrants(ownerId);
      }
    });
  });
</script>

<svelte:head>
  <title>Connected MCP clients - English Learning</title>
</svelte:head>

<section class="clients-page" aria-labelledby="clients-heading">
  <div class="clients-card">
    <p class="eyebrow">MCP OAuth</p>
    <h1 id="clients-heading">Connected MCP clients</h1>

    {#if $authOffline}
      <div class="alert-box" role="alert">
        <p>You're offline. Reconnect to manage connected MCP clients.</p>
      </div>
    {:else if $authSession.kind === "initializing" || loading || ($authSession.kind === "authenticated" && loadedOwnerId !== currentOwnerId)}
      <p class="status-copy">Loading connected MCP clients...</p>
    {:else if $authSession.kind === "expired"}
      <div class="info-box">
        <p>
          Your session has ended. Sign in again to view and manage connected MCP
          clients.
        </p>
      </div>
    {:else if $authSession.kind !== "authenticated"}
      <div class="info-box">
        <p>Sign in to view and manage connected MCP clients.</p>
      </div>
    {:else if unavailable}
      <div class="info-box">
        <p>Connected MCP clients management is currently unavailable.</p>
      </div>
    {:else if loadError}
      <div class="alert-box" role="alert">
        <p>{loadError}</p>
      </div>
      <div class="actions">
        <button
          type="button"
          class="secondary-button"
          onclick={() => {
            if (currentOwnerId !== null) {
              void loadGrants(currentOwnerId);
            }
          }}
        >
          Try again
        </button>
      </div>
    {:else}
      {#if statusMessage}
        <div class="status-box" role="status">
          <p>{statusMessage}</p>
        </div>
      {/if}

      {#if revokeError}
        <div class="alert-box" role="alert">
          <p>{revokeError}</p>
        </div>
      {/if}

      {#if grants.length === 0}
        <p class="empty-copy">No connected MCP clients yet.</p>
      {:else}
        <ul class="grant-list">
          {#each grants as grant (grant.id)}
            {@const isRevoking = revokingIds.includes(grant.id)}
            <li class="grant-item">
              <div class="grant-header">
                <div class="grant-title-group">
                  <h2 class="client-name" id={`grant-name-${grant.id}`}>
                    {displayClientName(grant.client_name)}
                  </h2>
                  <span class="unverified-note">Unverified client name</span>
                </div>
                <span
                  class="status-badge {grant.status === 'active'
                    ? 'status-active'
                    : 'status-expired'}"
                >
                  {grant.status === "active" ? "Active" : "Expired"}
                </span>
              </div>

              <dl class="meta-list">
                <div class="meta-item">
                  <dt>Created</dt>
                  <dd>{formatTimestamp(grant.created_at)}</dd>
                </div>
                <div class="meta-item">
                  <dt>Last refreshed</dt>
                  <dd>{formatTimestamp(grant.last_refreshed_at)}</dd>
                </div>
              </dl>

              <div class="scopes-block">
                <p class="scopes-label">Permissions</p>
                <ul class="scope-list">
                  {#each grant.scopes as scope (scope)}
                    <li>{scope}: {scopeDescription(scope)}</li>
                  {/each}
                </ul>
              </div>

              <div class="grant-actions">
                <button
                  type="button"
                  class="secondary-button"
                  disabled={isRevoking}
                  aria-busy={isRevoking}
                  aria-describedby={`grant-name-${grant.id}`}
                  onclick={() => void handleRevoke(grant)}
                >
                  Revoke
                </button>
              </div>
            </li>
          {/each}
        </ul>
      {/if}
    {/if}
  </div>
</section>

<style>
  .clients-page {
    width: min(100%, 40rem);
    box-sizing: border-box;
    margin: 0 auto;
    padding: clamp(2rem, 6vh, 4rem) 1rem 3rem;
  }

  .clients-card {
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

  .status-copy,
  .empty-copy {
    margin: 1.25rem 0 0;
    color: #526b7f;
    font-size: 0.95rem;
  }

  .info-box {
    margin-top: 1.25rem;
    padding: 0.9rem 1rem;
    border: 1px solid rgba(64, 117, 166, 0.22);
    border-radius: 0.75rem;
    background: rgba(255, 255, 255, 0.65);
    color: #405c73;
    font-size: 0.92rem;
  }

  .status-box {
    margin-top: 1.25rem;
    padding: 0.9rem 1rem;
    border: 1px solid rgba(49, 115, 79, 0.3);
    border-radius: 0.75rem;
    background: rgba(49, 115, 79, 0.08);
    color: #255a3c;
    font-size: 0.92rem;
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

  .info-box p,
  .status-box p,
  .alert-box p {
    margin: 0;
  }

  .grant-list {
    display: grid;
    gap: 1rem;
    margin: 1.25rem 0 0;
    padding: 0;
    list-style: none;
  }

  .grant-item {
    padding: 1rem;
    border: 1px solid rgba(64, 117, 166, 0.2);
    border-radius: 0.75rem;
    background: rgba(255, 255, 255, 0.68);
  }

  .grant-header {
    display: flex;
    flex-wrap: wrap;
    align-items: flex-start;
    justify-content: space-between;
    gap: 0.5rem;
  }

  .grant-title-group {
    display: flex;
    flex-wrap: wrap;
    align-items: baseline;
    gap: 0.5rem;
  }

  .client-name {
    margin: 0;
    color: #20394e;
    font-size: 1.05rem;
    font-weight: 700;
    word-break: break-word;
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

  .status-badge {
    display: inline-block;
    padding: 0.15rem 0.55rem;
    border-radius: 999px;
    font-family: var(--font-mono);
    font-size: 0.72rem;
    font-weight: 700;
    letter-spacing: 0.04em;
    text-transform: uppercase;
  }

  .status-active {
    background: rgba(49, 115, 79, 0.12);
    color: #255a3c;
  }

  .status-expired {
    background: rgba(96, 120, 140, 0.14);
    color: #4f6475;
  }

  .meta-list {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(11rem, 1fr));
    gap: 0.75rem;
    margin: 0.9rem 0 0;
  }

  .meta-item {
    display: grid;
    gap: 0.15rem;
  }

  dt,
  .scopes-label {
    margin: 0;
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
    font-size: 0.9rem;
  }

  .scopes-block {
    margin-top: 0.9rem;
  }

  .scope-list {
    display: grid;
    gap: 0.45rem;
    margin: 0.45rem 0 0;
    padding: 0;
    list-style: none;
  }

  .scope-list li {
    padding: 0.55rem 0.75rem;
    border: 1px solid rgba(64, 117, 166, 0.16);
    border-radius: 0.55rem;
    background: rgba(255, 255, 255, 0.6);
    color: #20394e;
    font-size: 0.88rem;
    line-height: 1.4;
  }

  .actions,
  .grant-actions {
    display: flex;
    flex-wrap: wrap;
    gap: 0.75rem;
    margin-top: 1rem;
  }

  .secondary-button {
    min-height: 44px;
    padding: 0.6rem 1rem;
    border: 1px solid rgba(64, 117, 166, 0.35);
    border-radius: 0.65rem;
    background: rgba(255, 255, 255, 0.8);
    color: #315f89;
    font-size: 0.92rem;
    font-weight: 700;
    cursor: pointer;
    transition:
      background-color 160ms ease-out,
      border-color 160ms ease-out;
  }

  .secondary-button:hover:enabled {
    background: white;
    border-color: rgba(64, 117, 166, 0.55);
  }

  .secondary-button:disabled {
    opacity: 0.6;
    cursor: not-allowed;
  }

  .secondary-button:focus-visible {
    outline: 2px solid #315f89;
    outline-offset: 2px;
  }

  @media (prefers-reduced-motion: reduce) {
    .secondary-button {
      transition: none;
    }
  }
</style>
