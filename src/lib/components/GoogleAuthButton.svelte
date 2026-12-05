<script lang="ts">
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
  onclick={() => beginGoogleSignIn(base)}>Sign in with Google</button
>

<style>
  button {
    min-height: 44px;
    padding: 0.7rem 1rem;
    border: 1px solid rgba(64, 117, 166, 0.35);
    border-radius: 0.65rem;
    background: rgba(255, 255, 255, 0.72);
    color: #315f89;
    font-weight: 650;
  }
  button:hover:enabled {
    background: white;
  }
  button:focus-visible {
    outline: 2px solid #315f89;
    outline-offset: 2px;
  }
  button:disabled {
    opacity: 0.65;
  }
</style>
