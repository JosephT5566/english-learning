import type { LayoutLoad } from "./$types";
import { browser } from "$app/environment";
import { redirect } from "@sveltejs/kit";
import {
  expirePendingGoogleCallback,
  getIsSignedIn,
  handleGoogleCallback,
  hasRefreshToken,
  initializeSession,
} from "$lib/auth";
import { get } from "svelte/store";
import {
  authNotice,
  authSession,
  authOffline,
  setSignOut,
} from "$lib/stores/auth";
import { base } from "$app/paths";

const STARTUP_TIMEOUT_MS = 10_000;
let startup: Promise<void> | undefined;

async function restoreSession(pathname: string) {
  if (
    (pathname === base || pathname === `${base}/`) &&
    (await handleGoogleCallback()) === false
  )
    return;
  // Navigation while offline must not start another refresh retry.
  if (!get(authOffline)) await initializeSession();
}

async function restoreStartup(pathname: string, launch: HTMLElement) {
  const status = launch.querySelector("[aria-live]");
  const unsubscribe = authNotice.subscribe((notice) => {
    if (status && launch.querySelector(".startup-indicator"))
      status.textContent =
        notice?.kind === "signing-in" ? "Signing you in…" : "Preparing…";
  });
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const cap = new Promise<void>((resolve) => {
      timer = setTimeout(() => {
        expirePendingGoogleCallback();
        resolve();
      }, STARTUP_TIMEOUT_MS);
    });
    await Promise.race([restoreSession(pathname), cap]);
    if (get(authSession).kind === "initializing") {
      if (hasRefreshToken()) authOffline.set(true);
      else setSignOut();
    }
  } finally {
    clearTimeout(timer);
    unsubscribe();
  }
}

export const load: LayoutLoad = async ({ url }) => {
  if (browser) {
    const launch = document.getElementById("startup-launch");
    if (launch) await (startup ??= restoreStartup(url.pathname, launch));
    else await restoreSession(url.pathname);
    const publicRoute = [
      `${base}/`,
      `${base}/review`,
      `${base}/review/guest`,
      `${base}/oauth/authorize`,
    ].includes(url.pathname);
    if (
      !publicRoute &&
      !get(authOffline) &&
      !getIsSignedIn() &&
      get(authSession).kind !== "expired"
    )
      redirect(307, `${base}/`);
  }
  return {};
};
