import { render, waitFor } from "@testing-library/svelte";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { tick } from "svelte";
import HomePage from "../../src/routes/+page.svelte";
import { authSession, setSignIn } from "$lib/stores/auth";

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
  });

  afterEach(() => {
    vi.restoreAllMocks();
    sessionStorage.clear();
    authSession.set({ kind: "signed-out" });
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
});
