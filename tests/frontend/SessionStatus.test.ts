import { render, screen, fireEvent } from "@testing-library/svelte";
import { beforeEach, expect, it, vi } from "vitest";
import { get } from "svelte/store";
import SessionStatus from "$lib/components/SessionStatus.svelte";
import { authSession, authNotice, signInOpen } from "$lib/stores/auth";
import { pendingReviewInfo } from "$lib/review/pending";

vi.mock("$app/state", () => ({
  page: { url: new URL("https://app.example.test/review") },
}));
vi.mock("$app/navigation", () => ({ goto: vi.fn() }));
vi.mock("$lib/auth", () => ({ enterGuestSession: () => ({ ok: true }) }));
beforeEach(() => {
  authSession.set({
    kind: "authenticated",
    profile: { id: 1, email: "learner@example.test" },
  });
  authNotice.set(null);
  signInOpen.set(false);
  pendingReviewInfo.set({
    count: 0,
    ownerId: null,
    email: null,
    expiresAt: null,
  });
});
it("shows no strip during a healthy signed-in session", () => {
  render(SessionStatus);
  expect(screen.queryByTestId("session-status")).not.toBeInTheDocument();
});
it.each([
  [1, "1 unsent answer is saved here. Signing in with Google discards it."],
  [7, "7 unsent answers are saved here. Signing in with Google discards them."],
])(
  "warns about discarding %i unsent answers and opens the shared sign-in dialog",
  async (count, message) => {
    authSession.set({
      kind: "expired",
      profile: { id: 1, email: "learner@example.test" },
    });
    pendingReviewInfo.set({
      count,
      ownerId: 1,
      email: "learner@example.test",
      expiresAt: Date.now() + 1000,
    });
    render(SessionStatus);
    const strip = screen.getByTestId("session-status");
    expect(strip).toHaveAttribute("aria-live", "polite");
    expect(strip).toHaveClass("amber");
    expect.soft(strip).toHaveTextContent(message);
    expect(
      screen.getByRole("button", { name: "Continue as guest" }),
    ).toBeVisible();
    await fireEvent.click(
      screen.getByRole("button", { name: "Sign in again" }),
    );
    expect(get(signInOpen)).toBe(true);
  },
);
it("shows no session strip or sign-in-to-send action for guests with pending answers", () => {
  authSession.set({ kind: "guest" });
  pendingReviewInfo.set({
    count: 7,
    ownerId: 1,
    email: "learner@example.test",
    expiresAt: Date.now() + 1000,
  });
  render(SessionStatus);
  expect.soft(screen.queryByTestId("session-status")).not.toBeInTheDocument();
  expect(
    screen.queryByRole("button", { name: /sign in/i }),
  ).not.toBeInTheDocument();
});
it("allowlist rejection names the rejected account even after session expiry", () => {
  authSession.set({ kind: "expired", profile: null });
  authNotice.set({ kind: "error", email: "not-allowed@example.test" });
  render(SessionStatus);
  expect(screen.getByRole("alert")).toHaveTextContent(
    "not-allowed@example.test can't open private decks.",
  );
  expect(
    screen.getByRole("button", { name: "Continue as guest" }),
  ).toBeVisible();
});
it("expired saved answers notice remains visible until manually closed", async () => {
  authNotice.set({ kind: "pending-expired" });
  render(SessionStatus);
  expect(screen.getByTestId("session-status")).toHaveTextContent(
    "Saved answers expired and were not sent",
  );
  await fireEvent.click(
    screen.getByRole("button", { name: "Dismiss session notice" }),
  );
  expect(screen.queryByTestId("session-status")).not.toBeInTheDocument();
});
