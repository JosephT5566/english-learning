<script lang="ts">
  import Header from "./Header.svelte";
  import SessionStatus from "$lib/components/SessionStatus.svelte";
  import { onMount, tick } from "svelte";
  import { watchSession } from "$lib/auth";
  import "../app.css";
  import { dev } from "$app/environment";
  import { base, resolve } from "$app/paths";
  import { page, navigating } from "$app/state";
  import { afterNavigate, goto } from "$app/navigation";
  import { authOffline, authSession } from "$lib/stores/auth";
  import { registerPwa } from "$lib/pwa/register";

  let { children } = $props();
  let mainEl = $state<HTMLElement | null>(null);
  let isHome = $derived(
    page.url.pathname === resolve("/") ||
      (base !== "" && page.url.pathname === base),
  );
  let hasBottomNav = $derived(
    $authSession.kind === "guest" ||
      $authSession.kind === "authenticated" ||
      $authSession.kind === "expired",
  );
  afterNavigate(({ to }) => {
    if (!to?.url.hash && mainEl) {
      mainEl.scrollTop = 0;
    }
  });
  onMount(() => {
    const launch = document.getElementById("startup-launch");
    // Reveal the hydrated app after Svelte flushes the restored session state.
    if (launch)
      void tick().then(() => {
        launch.remove();
        document.getElementById("main-content")?.focus({ preventScroll: true });
      });
  });
  onMount(watchSession);
  onMount(() => registerPwa(base, dev));
  let offlineRedirected = false;
  $effect(() => {
    if (!$authOffline) {
      offlineRedirected = false;
      return;
    }
    if (
      !offlineRedirected &&
      !navigating.to &&
      ![
        resolve("/"),
        resolve("/review"),
        resolve("/review/guest"),
        resolve("/oauth/authorize"),
      ].includes(page.url.pathname)
    ) {
      offlineRedirected = true;
      void goto(resolve("/"), { replaceState: true });
    }
  });
</script>

<div class="app">
  <div class="app-bg" aria-hidden="true"></div>
  <a class="skip-link" href="#main-content">Skip to content</a>

  <Header />
  {#if !isHome}
    <SessionStatus />
  {/if}

  <main
    id="main-content"
    bind:this={mainEl}
    class:has-bottom-nav={hasBottomNav}
    tabindex="-1"
  >
    {@render children()}
  </main>
</div>

<style>
  .app {
    position: relative;
    isolation: isolate;
    display: flex;
    flex-direction: column;
    height: 100dvh;
    overflow: hidden;
  }

  @supports not (height: 100dvh) {
    .app {
      height: 100vh;
    }
  }

  .app-bg {
    position: fixed;
    inset: 0;
    z-index: -1;
    pointer-events: none;
    background-color: var(--color-bg-1);
    background-image:
      radial-gradient(
        50% 50% at 50% 50%,
        rgba(255, 255, 255, 0.75) 0%,
        rgba(255, 255, 255, 0) 100%
      ),
      linear-gradient(
        180deg,
        var(--color-bg-0) 0%,
        var(--color-bg-1) 15%,
        var(--color-bg-2) 50%
      );
  }

  .skip-link {
    position: fixed;
    z-index: 100;
    top: 0.75rem;
    left: 0.75rem;
    padding: 0.65rem 0.9rem;
    border: 1px solid rgba(64, 117, 166, 0.35);
    border-radius: 0.65rem;
    color: white;
    background: #315f89;
    font-size: 0.875rem;
    font-weight: 750;
    text-decoration: none;
    box-shadow: 0 8px 24px rgba(31, 57, 79, 0.18);
    transform: translateY(calc(-100% - 1rem));
    transition: transform 160ms ease-out;
  }

  .skip-link:focus {
    transform: translateY(0);
  }

  main {
    flex: 1;
    min-height: 0;
    display: flex;
    flex-direction: column;
    width: 100%;
    padding-inline: max(0px, calc((100% - 64rem) / 2));
    overflow-y: auto;
    -webkit-overflow-scrolling: touch;
    box-sizing: border-box;
  }

  main.has-bottom-nav {
    padding-bottom: calc(5rem + env(safe-area-inset-bottom));
  }

  @media (min-width: 48rem) {
    main.has-bottom-nav {
      padding-bottom: 0;
    }
  }

  main:focus {
    outline: none;
  }

  @media (prefers-reduced-motion: reduce) {
    .skip-link {
      transition: none;
    }
  }
</style>
