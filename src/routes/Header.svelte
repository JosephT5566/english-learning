<script lang="ts">
  import { page } from "$app/state";
  import { base, resolve } from "$app/paths";
  import { goto } from "$app/navigation";
  import { signOut, leaveGuestSession, getGuestTimeRemaining } from "$lib/auth";
  import { pendingReviewInfo } from "$lib/review/pending";
  import { onDestroy, onMount, untrack } from "svelte";
  import { on } from "svelte/events";
  import {
    authSession,
    authNotice,
    signInOpen,
    isSignedIn,
  } from "$lib/stores/auth";
  import {
    getPendingProposalsCountRevision,
    pendingProposalsCount,
    setPendingProposalsCount,
  } from "$lib/stores/cardProposals";
  import { pwaUpdate, reloadForUpdate } from "$lib/pwa/register";
  import AccountMenu from "$lib/components/AccountMenu.svelte";
  import GoogleAuthButton from "$lib/components/GoogleAuthButton.svelte";
  import * as Sheet from "$lib/components/ui/sheet";
  import { Dialog } from "bits-ui";
  import { browser } from "$app/environment";
  import MenuIcon from "@lucide/svelte/icons/menu";
  import HouseIcon from "@lucide/svelte/icons/house";
  import PlayingCardsFunIcon from "@lucide/svelte/icons/playing-cards-fan";
  import WalletCardsIcon from "@lucide/svelte/icons/wallet-cards";
  import MessageCircleIcon from "@lucide/svelte/icons/message-circle";
  import SearchIcon from "@lucide/svelte/icons/search";
  import InboxIcon from "@lucide/svelte/icons/inbox";

  let language = $derived(
    browser && page.url.searchParams.get("language") === "ja" ? "ja" : "en",
  );
  let homePath = $derived(resolve("/"));
  let reviewPath = $derived(
    $authSession.kind === "signed-out" ? homePath : resolve("/review"),
  );
  let warningOpen = $state(false);
  let drawerOpen = $state(false);
  let menuTrigger = $state<HTMLButtonElement | null>(null);
  let guestRemaining = $derived(
    $authSession.kind === "guest" ? getGuestTimeRemaining() : 0,
  );
  let showPrimaryNav = $derived(
    $authSession.kind === "guest" ||
      $authSession.kind === "authenticated" ||
      $authSession.kind === "expired",
  );
  let showPrivateNav = $derived(
    $authSession.kind === "authenticated" || $authSession.kind === "expired",
  );
  // bits-ui attaches its outside-dismiss listeners shortly after the drawer opens
  // (and later still on reopen), so a quick backdrop tap can be missed. Close the
  // drawer ourselves when the backdrop is tapped.
  onMount(() =>
    on(document, "pointerdown", (event) => {
      if (!drawerOpen) return;
      const target = event.target;
      if (
        target instanceof Element &&
        target.closest('[data-slot="sheet-overlay"]')
      )
        drawerOpen = false;
    }),
  );
  onMount(() => {
    const update = () => {
      guestRemaining = getGuestTimeRemaining();
    };
    update();
    const timer = window.setInterval(update, 1000);
    return () => window.clearInterval(timer);
  });
  $effect(() => {
    if ($isSignedIn) signInOpen.set(false);
  });
  function handleSignOut() {
    if ($pendingReviewInfo.count > 0) warningOpen = true;
    else void confirmSignOut();
  }
  async function confirmSignOut() {
    warningOpen = false;
    await signOut();
    await goto(resolve("/"));
  }
  async function leaveGuest() {
    leaveGuestSession();
    await goto(resolve("/"));
  }
  let decksPath = $derived(resolve("/decks"));
  let searchPath = $derived(resolve("/search"));
  let assistantPath = $derived(resolve("/assistant"));
  let cardProposalsPath = $derived(resolve("/card-proposals"));
  let oauthClientsPath = $derived(resolve("/oauth/clients"));
  let homeActive = $derived(
    page.url.pathname === homePath || (base !== "" && page.url.pathname === base),
  );
  let reviewActive = $derived(page.url.pathname === reviewPath);
  let decksActive = $derived(
    page.url.pathname.startsWith(decksPath) ||
      page.url.pathname.includes("/cards/"),
  );
  let searchActive = $derived(page.url.pathname === searchPath);
  let assistantActive = $derived(page.url.pathname === assistantPath);
  let proposalsActive = $derived(page.url.pathname === cardProposalsPath);
  let oauthClientsActive = $derived(page.url.pathname === oauthClientsPath);
  let pendingProposalLabel = $derived(
    $pendingProposalsCount > 0
      ? `Pending proposals (${$pendingProposalsCount})`
      : "Pending proposals",
  );
  let pendingProposalBadge = $derived(
    $pendingProposalsCount > 9
      ? "9+"
      : $pendingProposalsCount > 0
        ? String($pendingProposalsCount)
        : "",
  );

  let proposalCountOwnerId: number | null = null;
  let proposalCountRequest = 0;
  onDestroy(() => {
    proposalCountRequest++;
  });
  $effect(() => {
    const session = $authSession;
    untrack(() => {
      if (session.kind !== "authenticated") {
        proposalCountOwnerId = null;
        proposalCountRequest++;
        return;
      }
      const nextOwnerId = session.profile.id;
      if (nextOwnerId !== proposalCountOwnerId) {
        proposalCountOwnerId = nextOwnerId;
        const request = ++proposalCountRequest;
        const revision = getPendingProposalsCountRevision();
        void import("$lib/api/client")
          .then(({ listCardProposals }) => listCardProposals())
          .then((items) => {
            if (
              request === proposalCountRequest &&
              proposalCountOwnerId === nextOwnerId
            ) {
              setPendingProposalsCount(items.length, revision);
            }
          })
          .catch(() => {
            // Keep navigation usable if the badge count request fails.
          });
      }
    });
  });
</script>

<header>
  <div class="header-left">
    <button
      type="button"
      class="icon-trigger"
      bind:this={menuTrigger}
      aria-label="Open menu"
      title="Open menu"
      aria-expanded={drawerOpen}
      aria-controls="app-nav-drawer"
      onclick={() => (drawerOpen = !drawerOpen)}
    >
      <MenuIcon size={20} aria-hidden="true" />
    </button>

    <nav
      class="desktop-nav"
      aria-label="Primary navigation"
      hidden={!showPrimaryNav}
    >
      <ul>
        <li>
          <a
            href={reviewPath}
            aria-current={reviewActive ? "page" : undefined}
          >
            <PlayingCardsFunIcon size={18} aria-hidden="true" />
            <span>{showPrivateNav ? "Review" : "Guest review"}</span>
          </a>
        </li>
        {#if showPrivateNav}
          <li>
            <a
              href={`${decksPath}?language=${language}`}
              aria-current={decksActive ? "page" : undefined}
            >
              <WalletCardsIcon size={18} aria-hidden="true" />
              <span>Decks</span>
            </a>
          </li>
          <li>
            <a
              href={assistantPath}
              aria-current={assistantActive ? "page" : undefined}
            >
              <MessageCircleIcon size={18} aria-hidden="true" />
              <span>Assistant</span>
            </a>
          </li>
        {/if}
      </ul>
    </nav>
  </div>

  <div class="header-center">
    <a
      class="brand-link"
      href={homePath}
      aria-label="Home"
      title="Home"
      aria-current={homeActive ? "page" : undefined}
    >
      <img
        src={`${base}/icons/icon-192.png`}
        alt=""
        width="36"
        height="36"
        class="brand-icon"
      />
    </a>
  </div>

  <div class="header-right">
    {#if showPrivateNav}
      <a
        class="utility-link"
        href={searchPath}
        aria-label="Search"
        title="Search"
        aria-current={searchActive ? "page" : undefined}
      >
        <SearchIcon size={20} aria-hidden="true" />
      </a>
      <a
        class="utility-link"
        href={cardProposalsPath}
        aria-label={pendingProposalLabel}
        title={pendingProposalLabel}
        aria-current={proposalsActive ? "page" : undefined}
      >
        <InboxIcon size={20} aria-hidden="true" />{#if pendingProposalBadge}<span
            class="nav-badge"
            aria-hidden="true">{pendingProposalBadge}</span
          >{/if}
      </a>
    {/if}
    {#if $authSession.kind === "guest"}
      <button
        type="button"
        class="sign-in-pill"
        onclick={() => signInOpen.set(true)}>Sign in</button
      >
    {/if}
    <AccountMenu
      profile={$authSession.kind === "authenticated" ||
      $authSession.kind === "expired"
        ? $authSession.profile
        : null}
      onSignIn={() => {
        signInOpen.set(true);
      }}
      onSignOut={handleSignOut}
      signedIn={$isSignedIn}
      guest={$authSession.kind === "guest"}
      timeRemaining={guestRemaining}
      expired={$authSession.kind === "expired"}
      updateReady={$pwaUpdate}
      signingIn={$authNotice?.kind === "signing-in"}
      onLeaveGuest={() => void leaveGuest()}
    />
  </div>
</header>

<nav
  class="mobile-bottom-nav"
  aria-label="Primary navigation"
  hidden={!showPrimaryNav}
>
  <ul>
    <li>
      <a href={reviewPath} aria-current={reviewActive ? "page" : undefined}>
        <PlayingCardsFunIcon size={20} aria-hidden="true" />
        <span>{showPrivateNav ? "Review" : "Guest review"}</span>
      </a>
    </li>
    {#if showPrivateNav}
      <li>
        <a
          href={`${decksPath}?language=${language}`}
          aria-current={decksActive ? "page" : undefined}
        >
          <WalletCardsIcon size={20} aria-hidden="true" />
          <span>Decks</span>
        </a>
      </li>
      <li>
        <a
          href={assistantPath}
          aria-current={assistantActive ? "page" : undefined}
        >
          <MessageCircleIcon size={20} aria-hidden="true" />
          <span>Assistant</span>
        </a>
      </li>
    {/if}
  </ul>
</nav>

<Sheet.Root bind:open={drawerOpen}>
  <Sheet.Content
    id="app-nav-drawer"
    side="left"
    class="gap-0 border-r border-[#4075a6]/20 bg-[#f4f8fc] p-0 text-[#20394e] shadow-xl"
    onCloseAutoFocus={(event) => {
      event.preventDefault();
      if (!warningOpen && !$signInOpen) {
        menuTrigger?.focus();
      }
    }}
    onkeydown={(event) => {
      if (event.key !== "Escape") event.stopPropagation();
    }}
  >
    <Sheet.Header
      class="flex-row items-center gap-3 border-b border-[#4075a6]/15 px-4 py-3.5 pr-14"
    >
      <img
        src={`${base}/icons/icon-192.png`}
        alt=""
        width="28"
        height="28"
        class="drawer-brand-icon"
      />
      <Sheet.Title class="text-base font-bold text-[#20394e]">Menu</Sheet.Title>
      <Sheet.Description class="sr-only">
        Navigation links and account actions.
      </Sheet.Description>
    </Sheet.Header>

    <div class="drawer-scroll">
      <nav class="drawer-nav" aria-label="Drawer navigation">
        <ul>
          <li>
            <a
              href={homePath}
              aria-current={homeActive ? "page" : undefined}
              onclick={() => (drawerOpen = false)}
            >
              <HouseIcon size={18} aria-hidden="true" />
              <span>Home</span>
            </a>
          </li>
          {#if showPrimaryNav}
            <li>
              <a
                href={reviewPath}
                aria-current={reviewActive ? "page" : undefined}
                onclick={() => (drawerOpen = false)}
              >
                <PlayingCardsFunIcon size={18} aria-hidden="true" />
                <span>{showPrivateNav ? "Review" : "Guest review"}</span>
              </a>
            </li>
          {/if}
          {#if showPrivateNav}
            <li>
              <a
                href={`${decksPath}?language=${language}`}
                aria-current={decksActive ? "page" : undefined}
                onclick={() => (drawerOpen = false)}
              >
                <WalletCardsIcon size={18} aria-hidden="true" />
                <span>Decks</span>
              </a>
            </li>
            <li>
              <a
                href={searchPath}
                aria-current={searchActive ? "page" : undefined}
                onclick={() => (drawerOpen = false)}
              >
                <SearchIcon size={18} aria-hidden="true" />
                <span>Search</span>
              </a>
            </li>
            <li>
              <a
                href={assistantPath}
                aria-current={assistantActive ? "page" : undefined}
                onclick={() => (drawerOpen = false)}
              >
                <MessageCircleIcon size={18} aria-hidden="true" />
                <span>Assistant</span>
              </a>
            </li>
            <li>
              <a
                href={cardProposalsPath}
                aria-label={pendingProposalLabel}
                aria-current={proposalsActive ? "page" : undefined}
                onclick={() => (drawerOpen = false)}
              >
                <InboxIcon size={18} aria-hidden="true" />
                <span class="drawer-link-label">Pending proposals</span>
                {#if $pendingProposalsCount > 0}
                  <span class="drawer-count" aria-hidden="true"
                    >{$pendingProposalsCount}</span
                  >
                {/if}
              </a>
            </li>
          {/if}
        </ul>
      </nav>

      <div class="drawer-divider" role="separator"></div>

      <div class="drawer-actions">
        {#if $isSignedIn}
          <a
            class="drawer-action-link"
            href={oauthClientsPath}
            aria-current={oauthClientsActive ? "page" : undefined}
            onclick={() => (drawerOpen = false)}
          >
            Connected MCP clients
          </a>
        {/if}
        {#if $pwaUpdate}
          <button
            type="button"
            class="drawer-action-button"
            onclick={() => {
              drawerOpen = false;
              reloadForUpdate();
            }}
          >
            Reload to update
          </button>
        {/if}
        {#if $isSignedIn}
          <button
            type="button"
            class="drawer-action-button"
            onclick={() => {
              drawerOpen = false;
              handleSignOut();
            }}
          >
            Sign out
          </button>
        {:else}
          <button
            type="button"
            class="drawer-action-button"
            onclick={() => {
              drawerOpen = false;
              signInOpen.set(true);
            }}
          >
            Sign in
          </button>
        {/if}
        {#if $authSession.kind === "guest"}
          <button
            type="button"
            class="drawer-action-button"
            onclick={() => {
              drawerOpen = false;
              void leaveGuest();
            }}
          >
            Leave guest practice
          </button>
        {/if}
      </div>
    </div>
  </Sheet.Content>
</Sheet.Root>

<Dialog.Root bind:open={$signInOpen}>
  <Dialog.Portal>
    <Dialog.Overlay class="account-dialog-overlay" />
    <Dialog.Content
      class="account-dialog"
      onkeydown={(event) => {
        event.stopPropagation();
        if (event.key === "Escape") {
          event.preventDefault();
          signInOpen.set(false);
        }
      }}
    >
      <Dialog.Title>Sign in</Dialog.Title>
      <Dialog.Description
        >Use Google to open your private decks and review history.</Dialog.Description
      >
      <GoogleAuthButton />
      <Dialog.Close class="account-dialog-close">Close</Dialog.Close>
    </Dialog.Content>
  </Dialog.Portal>
</Dialog.Root>

<Dialog.Root bind:open={warningOpen}>
  <Dialog.Portal>
    <Dialog.Overlay class="account-dialog-overlay" />
    <Dialog.Content class="account-dialog">
      <Dialog.Title>Sign out?</Dialog.Title>
      <Dialog.Description
        >{$pendingReviewInfo.count}
        {$pendingReviewInfo.count === 1
          ? "unsent answer will"
          : "unsent answers will"}
        stay on this device. Signing in with Google again will discard
        {$pendingReviewInfo.count === 1 ? "it" : "them"} without sending.</Dialog.Description
      >
      <button class="account-dialog-close" onclick={() => void confirmSignOut()}
        >Sign out</button
      >
      <Dialog.Close class="account-dialog-close">Keep practising</Dialog.Close>
    </Dialog.Content>
  </Dialog.Portal>
</Dialog.Root>

<style>
  header {
    position: relative;
    z-index: 20;
    flex-shrink: 0;
    display: grid;
    grid-template-columns: 1fr auto 1fr;
    align-items: center;
    gap: 0.5rem;
    padding: 0.5rem 0.75rem;
    background: rgba(235, 243, 250, 0.72);
    border-bottom: 1px solid rgba(64, 117, 166, 0.14);
    -webkit-backdrop-filter: blur(12px);
    backdrop-filter: blur(12px);
  }

  .header-left {
    display: flex;
    align-items: center;
    gap: 0.5rem;
    justify-self: start;
  }

  .header-center {
    display: flex;
    align-items: center;
    justify-self: center;
  }

  .header-right {
    display: flex;
    align-items: center;
    gap: 0.35rem;
    justify-self: end;
  }

  .icon-trigger,
  .utility-link {
    position: relative;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 2.75rem;
    height: 2.75rem;
    min-width: 44px;
    min-height: 44px;
    flex-shrink: 0;
    border: 1px solid rgba(64, 117, 166, 0.18);
    border-radius: 999px;
    background: rgba(255, 255, 255, 0.76);
    color: #405c73;
    text-decoration: none;
    cursor: pointer;
    box-shadow: 0 2px 8px rgba(47, 78, 105, 0.06);
    transition:
      color 160ms ease-out,
      background-color 160ms ease-out;
  }

  .icon-trigger:hover,
  .utility-link:hover {
    color: #264f73;
    background: rgba(64, 117, 166, 0.12);
    text-decoration: none;
  }

  .utility-link[aria-current="page"] {
    color: white;
    background: #4075a6;
    border-color: #4075a6;
  }

  .icon-trigger:focus-visible,
  .utility-link:focus-visible,
  .brand-link:focus-visible {
    outline: 3px solid rgba(64, 117, 166, 0.4);
    outline-offset: 2px;
  }

  .brand-link {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 2.75rem;
    height: 2.75rem;
    border-radius: 0.85rem;
    text-decoration: none;
    transition: transform 160ms ease-out;
  }

  .brand-link:hover {
    transform: translateY(-1px);
  }

  .brand-icon {
    display: block;
    width: 2.25rem;
    height: 2.25rem;
    border-radius: 0.65rem;
    object-fit: cover;
    box-shadow: 0 2px 10px rgba(31, 57, 79, 0.14);
  }

  .desktop-nav {
    display: none;
    border: 1px solid rgba(64, 117, 166, 0.16);
    border-radius: 999px;
    background: rgba(255, 255, 255, 0.72);
    box-shadow: 0 4px 14px rgba(47, 78, 105, 0.06);
  }

  .desktop-nav[hidden] {
    display: none;
  }

  .desktop-nav ul {
    display: flex;
    align-items: center;
    gap: 0.15rem;
    padding: 0.2rem;
    margin: 0;
    list-style: none;
  }

  .desktop-nav li {
    display: flex;
  }

  .desktop-nav a {
    display: inline-flex;
    align-items: center;
    gap: 0.4rem;
    min-height: 2.35rem;
    padding: 0 0.85rem;
    border-radius: 999px;
    color: #405c73;
    font-size: 0.88rem;
    font-weight: 700;
    text-decoration: none;
    white-space: nowrap;
    transition:
      color 160ms ease-out,
      background-color 160ms ease-out;
  }

  .desktop-nav a:hover {
    color: #264f73;
    background: rgba(64, 117, 166, 0.1);
    text-decoration: none;
  }

  .desktop-nav a[aria-current="page"] {
    color: white;
    background: #4075a6;
  }

  .desktop-nav a:focus-visible {
    outline: 3px solid rgba(64, 117, 166, 0.35);
    outline-offset: 2px;
  }

  .sign-in-pill {
    min-height: 44px;
    padding: 0 0.85rem;
    border-radius: 999px;
    border: 1px solid rgba(64, 117, 166, 0.3);
    background: rgba(255, 255, 255, 0.8);
    color: #315f89;
    font-size: 0.88rem;
    font-weight: 700;
    cursor: pointer;
    white-space: nowrap;
  }

  .sign-in-pill:focus-visible {
    outline: 3px solid rgba(64, 117, 166, 0.45);
    outline-offset: 2px;
  }

  .nav-badge {
    position: absolute;
    top: -3px;
    right: -2px;
    min-width: 17px;
    height: 17px;
    padding: 0 4px;
    border-radius: 999px;
    background: #b46b39;
    color: white;
    font-size: 0.68rem;
    font-weight: 700;
    line-height: 13px;
    text-align: center;
    box-sizing: border-box;
    border: 2px solid white;
  }

  .mobile-bottom-nav {
    position: fixed;
    z-index: 30;
    left: 50%;
    bottom: calc(0.75rem + env(safe-area-inset-bottom));
    transform: translateX(-50%);
    max-width: calc(100vw - 1.5rem);
    border: 1px solid rgba(64, 117, 166, 0.2);
    border-radius: 999px;
    background: rgba(255, 255, 255, 0.88);
    -webkit-backdrop-filter: blur(14px);
    backdrop-filter: blur(14px);
    box-shadow: 0 10px 28px rgba(31, 57, 79, 0.14);
  }

  .mobile-bottom-nav[hidden] {
    display: none;
  }

  .mobile-bottom-nav ul {
    display: flex;
    align-items: center;
    gap: 0.25rem;
    padding: 0.25rem;
    margin: 0;
    list-style: none;
  }

  .mobile-bottom-nav li {
    display: flex;
  }

  .mobile-bottom-nav a {
    display: inline-flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: 0.12rem;
    min-width: 4.5rem;
    min-height: 44px;
    padding: 0.3rem 0.9rem;
    border-radius: 999px;
    color: #405c73;
    font-size: 0.72rem;
    font-weight: 700;
    line-height: 1.1;
    text-decoration: none;
    white-space: nowrap;
    transition:
      color 160ms ease-out,
      background-color 160ms ease-out;
  }

  .mobile-bottom-nav a:hover {
    color: #264f73;
    background: rgba(64, 117, 166, 0.1);
    text-decoration: none;
  }

  .mobile-bottom-nav a[aria-current="page"] {
    color: white;
    background: #4075a6;
  }

  .mobile-bottom-nav a:focus-visible {
    outline: 3px solid rgba(64, 117, 166, 0.35);
    outline-offset: 2px;
  }

  .drawer-brand-icon {
    display: block;
    width: 1.75rem;
    height: 1.75rem;
    border-radius: 0.45rem;
    object-fit: cover;
  }

  .drawer-scroll {
    flex: 1;
    min-height: 0;
    overflow-y: auto;
    padding: 0.75rem;
    display: flex;
    flex-direction: column;
    gap: 0.5rem;
  }

  .drawer-nav ul {
    display: flex;
    flex-direction: column;
    gap: 0.25rem;
    margin: 0;
    padding: 0;
    list-style: none;
  }

  .drawer-nav a,
  .drawer-action-link,
  .drawer-action-button {
    display: flex;
    align-items: center;
    gap: 0.75rem;
    width: 100%;
    box-sizing: border-box;
    min-height: 44px;
    padding: 0.55rem 0.85rem;
    border: 0;
    border-radius: 0.75rem;
    background: transparent;
    color: #20394e;
    font: inherit;
    font-size: 0.94rem;
    font-weight: 600;
    text-align: left;
    text-decoration: none;
    cursor: pointer;
    transition:
      color 160ms ease-out,
      background-color 160ms ease-out;
  }

  .drawer-nav a:hover,
  .drawer-action-link:hover,
  .drawer-action-button:hover {
    background: rgba(64, 117, 166, 0.1);
    color: #20394e;
    text-decoration: none;
  }

  .drawer-nav a[aria-current="page"],
  .drawer-action-link[aria-current="page"] {
    background: #4075a6;
    color: white;
  }

  .drawer-link-label {
    flex: 1;
  }

  .drawer-count {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    min-width: 1.35rem;
    height: 1.35rem;
    padding: 0 0.4rem;
    border-radius: 999px;
    background: #b46b39;
    color: white;
    font-size: 0.72rem;
    font-weight: 700;
  }

  .drawer-divider {
    height: 1px;
    margin: 0.35rem 0.25rem;
    background: rgba(64, 117, 166, 0.16);
  }

  .drawer-actions {
    display: flex;
    flex-direction: column;
    gap: 0.25rem;
  }

  :global(#app-nav-drawer) {
    width: min(19rem, 80vw);
    max-width: min(19rem, 80vw);
  }

  :global(#app-nav-drawer [data-slot="sheet-close"]) {
    top: 0.5rem;
    right: 0.5rem;
    width: 2.75rem;
    height: 2.75rem;
    min-width: 44px;
    min-height: 44px;
  }

  :global(.account-dialog-overlay) {
    position: fixed;
    inset: 0;
    z-index: 60;
    background: rgba(22, 42, 60, 0.35);
  }
  :global(.account-dialog) {
    position: fixed;
    z-index: 61;
    left: 50%;
    top: 50%;
    transform: translate(-50%, -50%);
    width: min(26rem, calc(100vw - 2rem));
    box-sizing: border-box;
    padding: 1.5rem;
    border-radius: 1rem;
    background: white;
    box-shadow: 0 16px 64px #20394e33;
  }
  :global(.account-dialog h2) {
    margin-top: 0;
  }
  :global(.account-dialog p) {
    color: #526b7f;
  }
  :global(.account-dialog-close) {
    margin-top: 1rem;
    min-height: 44px;
    padding: 0.5rem 1rem;
    border: 1px solid #4075a644;
    border-radius: 0.6rem;
  }

  @media (min-width: 48rem) {
    header {
      padding: 0.6rem 1.25rem;
    }

    .desktop-nav:not([hidden]) {
      display: flex;
    }

    .mobile-bottom-nav {
      display: none;
    }
  }

  @media (min-width: 48rem) and (max-width: 56rem) {
    .desktop-nav a {
      gap: 0.25rem;
      min-height: 2.75rem;
      padding: 0 0.65rem;
      font-size: 0.84rem;
    }

    .desktop-nav a :global(svg) {
      display: none;
    }
  }

  @media (prefers-reduced-motion: reduce) {
    .icon-trigger,
    .utility-link,
    .brand-link,
    .desktop-nav a,
    .mobile-bottom-nav a,
    .drawer-nav a,
    .drawer-action-link,
    .drawer-action-button {
      transition: none;
    }
  }
</style>
