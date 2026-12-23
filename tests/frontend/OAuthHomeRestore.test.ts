import { render, waitFor } from "@testing-library/svelte";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { tick } from "svelte";
import HomePage from "../../src/routes/+page.svelte";
import { authNotice, authSession, setSignIn } from "$lib/stores/auth";

const OAUTH_REQUEST_STORAGE_KEY = "el_oauth_request_v1";

const navigation = vi.hoisted(() => ({
  goto: vi.fn(),
}));

vi.mock("$app/navigation", () => navigation);
vi.mock("$lib/auth", () => ({
  enterGuestSession: vi.fn(),
  beginGoogleSignIn: vi.fn(),
}));

describe("home page OAuth consent restore hook", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
    sessionStorage.clear();
    authSession.set({ kind: "signed-out" });
    authNotice.set(null);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    sessionStorage.clear();
    authSession.set({ kind: "signed-out" });
    authNotice.set(null);
  });

  it("navigates to /oauth/authorize once when signed in and el_oauth_request_v1 is saved", async () => {
    sessionStorage.setItem(OAUTH_REQUEST_STORAGE_KEY, "opaque-req-abc");
    setSignIn({ id: 1, email: "learner@example.test" });

    render(HomePage);

    await waitFor(() => {
      expect(navigation.goto).toHaveBeenCalledWith("/oauth/authorize");
    });
    expect(navigation.goto).toHaveBeenCalledTimes(1);
    expect(sessionStorage.getItem(OAUTH_REQUEST_STORAGE_KEY)).toBe(
      "opaque-req-abc",
    );
  });

  it("does not navigate automatically when signed out and keeps the saved request id", async () => {
    sessionStorage.setItem(OAUTH_REQUEST_STORAGE_KEY, "opaque-req-cancelled");
    authSession.set({ kind: "signed-out" });

    render(HomePage);
    await tick();

    expect(navigation.goto).not.toHaveBeenCalled();
    expect(sessionStorage.getItem(OAUTH_REQUEST_STORAGE_KEY)).toBe(
      "opaque-req-cancelled",
    );
  });

  it("does not navigate when signed in without a saved OAuth request id", async () => {
    setSignIn({ id: 1, email: "learner@example.test" });

    render(HomePage);
    await tick();

    expect(navigation.goto).not.toHaveBeenCalled();
  });

  it("navigates once when auth transitions from initializing to authenticated with a saved request id", async () => {
    sessionStorage.setItem(OAUTH_REQUEST_STORAGE_KEY, "opaque-req-after-login");
    authSession.set({ kind: "initializing" });

    render(HomePage);
    await tick();
    expect(navigation.goto).not.toHaveBeenCalled();

    setSignIn({ id: 1, email: "learner@example.test" });

    await waitFor(() => {
      expect(navigation.goto).toHaveBeenCalledWith("/oauth/authorize");
    });
    expect(navigation.goto).toHaveBeenCalledTimes(1);
  });

  it("navigates once to /oauth/authorize and keeps saved id when Google sign-in is cancelled", async () => {
    sessionStorage.setItem(OAUTH_REQUEST_STORAGE_KEY, "opaque-req-cancelled-1");
    authSession.set({ kind: "signed-out" });
    authNotice.set({ kind: "cancelled" });

    render(HomePage);

    await waitFor(() => {
      expect(navigation.goto).toHaveBeenCalledWith("/oauth/authorize");
    });
    expect(navigation.goto).toHaveBeenCalledTimes(1);
    expect(sessionStorage.getItem(OAUTH_REQUEST_STORAGE_KEY)).toBe(
      "opaque-req-cancelled-1",
    );
  });

  it("navigates once to /oauth/authorize and keeps saved id when Google sign-in fails", async () => {
    sessionStorage.setItem(OAUTH_REQUEST_STORAGE_KEY, "opaque-req-error-1");
    authSession.set({ kind: "signed-out" });
    authNotice.set({ kind: "error", email: "denied@example.test" });

    render(HomePage);

    await waitFor(() => {
      expect(navigation.goto).toHaveBeenCalledWith("/oauth/authorize");
    });
    expect(navigation.goto).toHaveBeenCalledTimes(1);
    expect(sessionStorage.getItem(OAUTH_REQUEST_STORAGE_KEY)).toBe(
      "opaque-req-error-1",
    );
  });

  it("waits until session leaves initializing before restoring on cancelled Google sign-in", async () => {
    sessionStorage.setItem(OAUTH_REQUEST_STORAGE_KEY, "opaque-req-init-cancel");
    authSession.set({ kind: "initializing" });
    authNotice.set({ kind: "cancelled" });

    render(HomePage);
    await tick();
    expect(navigation.goto).not.toHaveBeenCalled();

    authSession.set({ kind: "signed-out" });

    await waitFor(() => {
      expect(navigation.goto).toHaveBeenCalledWith("/oauth/authorize");
    });
    expect(navigation.goto).toHaveBeenCalledTimes(1);
  });

  it("does not navigate on cancelled Google sign-in when no request id is saved", async () => {
    authSession.set({ kind: "signed-out" });
    authNotice.set({ kind: "cancelled" });

    render(HomePage);
    await tick();

    expect(navigation.goto).not.toHaveBeenCalled();
  });
});
