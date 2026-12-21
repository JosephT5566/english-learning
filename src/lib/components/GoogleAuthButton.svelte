<script lang="ts">
  import Icon from "@iconify/svelte";
  import { base } from "$app/paths";
  import { beginGoogleSignIn } from "$lib/auth";
  import { pendingReviewInfo } from "$lib/review/pending";
  import { authNotice } from "$lib/stores/auth";

  let signingIn = $derived($authNotice?.kind === "signing-in");
</script>

{#if $pendingReviewInfo.count > 0}
  <p class="text-sm">
    {$pendingReviewInfo.count}
    {$pendingReviewInfo.count === 1 ? "unsent answer" : "unsent answers"} on this
    device will be discarded when you sign in.
  </p>
{/if}

<button
  type="button"
  disabled={signingIn}
  aria-busy={signingIn}
  onclick={() => beginGoogleSignIn(base)}
>
  <Icon icon="logos:google-icon" width="18" height="18" aria-hidden="true" />
  <span>Sign in with Google</span>
</button>

<style>
  button {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: 0.6rem;
    min-height: 44px;
    padding: 0.7rem 1rem;
    border: 1px solid rgba(64, 117, 166, 0.35);
    border-radius: 0.65rem;
    background: rgba(255, 255, 255, 0.86);
    color: #20394e;
    font-weight: 650;
    cursor: pointer;
    transition:
      background-color 160ms ease-out,
      border-color 160ms ease-out;
  }
  button:hover:enabled {
    background: white;
    border-color: rgba(64, 117, 166, 0.5);
  }
  button:focus-visible {
    outline: 2px solid #315f89;
    outline-offset: 2px;
  }
  button:disabled {
    opacity: 0.65;
    cursor: not-allowed;
  }
  @media (prefers-reduced-motion: reduce) {
    button {
      transition: none;
    }
  }
</style>
