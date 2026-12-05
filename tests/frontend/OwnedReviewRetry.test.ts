import { fireEvent, render, screen, waitFor } from "@testing-library/svelte";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { get } from "svelte/store";
import OwnedReview from "$lib/components/OwnedReview.svelte";
import {
  enterGuestSession,
  exchangeCredential,
  leaveGuestSession,
  signOut,
} from "$lib/auth";
import { authNotice, authSession } from "$lib/stores/auth";
import {
  createPendingSubmission,
  savePendingSubmission,
  PENDING_REVIEW_STORAGE_KEY,
  PENDING_REVIEW_METADATA_KEY,
  setPendingGuestMode,
} from "$lib/review/pending";
import { card } from "./review-fixture";

vi.mock("$app/environment", () => ({ browser: true }));
vi.mock("$env/static/public", () => ({
  PUBLIC_GOOGLE_AUTH_CLIENT_ID: "test-client",
  PUBLIC_EMAIL_WHITE_LIST: "learner@example.test",
}));
vi.mock("$env/dynamic/public", () => ({
  env: { PUBLIC_API_BASE_URL: "https://api.example.test" },
}));

let finish: (response: Response) => void;
let fail: (error: Error) => void;
let writes: RequestInit[];
const json = (body: unknown) => new Response(JSON.stringify(body));
beforeEach(async () => {
  await signOut();
  localStorage.clear();
  sessionStorage.clear();
  setPendingGuestMode(false);
  authNotice.set(null);
  writes = [];
  const firstSubmission = new Promise<Response>((resolve, reject) => {
    finish = resolve;
    fail = reject;
  });
  vi.spyOn(Math, "random").mockReturnValue(0.5);
  let session = 0;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url, init: RequestInit = {}) => {
      const path = String(url);
      if (path.endsWith("/auth/logout"))
        return new Response(null, { status: 204 });
      if (path.endsWith("/auth/session") || path.endsWith("/auth/refresh")) {
        session++;
        return json({
          access_token: `ela_session_${session}`,
          access_expires_at: new Date(Date.now() + 900_000).toISOString(),
          refresh_token: `elr_session_${session}`,
          refresh_expires_at: new Date(Date.now() + 604800_000).toISOString(),
          user: { id: 1, email: "learner@example.test" },
          profile: { name: "Learner", picture: null },
        });
      }
      if (path.endsWith("/v1/reviews")) {
        writes.push(init);
        if (writes.length === 1) return firstSubmission;
        const state = card.review_state;
        return json({
          batch_id: "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee",
          reviewed_at: "2026-11-17T00:00:00Z",
          algorithm_version: "srs-v1",
          items: [
            {
              event_id: 1,
              card_id: card.id,
              decision: "yes",
              quality: 5,
              previous_state: state,
              resulting_state: { ...state, version: state.version + 1 },
            },
          ],
        });
      }
      return json({ items: [card], next_cursor: null });
    }),
  );
  await exchangeCredential("synthetic-google-credential");
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it.each(["mounted", "remount", "guest exit"])(
  "retries the exact in-session submission after an ambiguous failure (%s)",
  async (recovery) => {
    const { unmount } = render(OwnedReview, { ownerId: 1 });
    await screen.findByRole("group", { name: "Question card for resilient" });
    await fireEvent.click(
      screen.getByRole("button", { name: "Reveal meaning" }),
    );
    await fireEvent.click(screen.getByRole("button", { name: "Knew it" }));
    const original = localStorage.getItem(PENDING_REVIEW_STORAGE_KEY);
    expect(original).not.toBeNull();
    await fireEvent.click(
      await screen.findByRole("button", { name: "Submit Results" }),
    );
    await waitFor(() => expect(writes).toHaveLength(1));
    fail(new Error("Connection lost after sending"));
    await screen.findByRole("button", { name: "Retry submission" });
    expect(localStorage.getItem(PENDING_REVIEW_STORAGE_KEY)).toBe(original);
    if (recovery !== "mounted") {
      unmount();
      if (recovery === "guest exit") {
        const metadata = localStorage.getItem(PENDING_REVIEW_METADATA_KEY);
        expect(metadata).not.toBeNull();
        expect(enterGuestSession({ keepRefreshToken: true })).toEqual({
          ok: true,
        });
        leaveGuestSession();
        await waitFor(() =>
          expect(get(authSession).kind).toBe("authenticated"),
        );
        expect(localStorage.getItem(PENDING_REVIEW_STORAGE_KEY)).toBe(original);
        expect(localStorage.getItem(PENDING_REVIEW_METADATA_KEY)).toBe(
          metadata,
        );
      }
      render(OwnedReview, { ownerId: 1 });
    }
    const retry = await screen.findByRole("button", {
      name: "Retry submission",
    });
    expect(retry).toBeEnabled();
    expect(
      screen.queryByRole("button", { name: "Knew it" }),
    ).not.toBeInTheDocument();
    expect(writes).toHaveLength(1);
    await fireEvent.click(retry);
    await screen.findByText("Your review batch is saved!");
    expect(writes).toHaveLength(2);
    expect(writes[1].body).toBe(writes[0].body);
    const key = new Headers(writes[0].headers).get("Idempotency-Key");
    expect(key).toBeTruthy();
    expect(new Headers(writes[1].headers).get("Idempotency-Key")).toBe(key);
    expect(localStorage.getItem(PENDING_REVIEW_STORAGE_KEY)).toBeNull();
  },
);

it("reloads due cards when another tab discards the pending submission", async () => {
  render(OwnedReview, { ownerId: 1 });
  await screen.findByRole("group", { name: "Question card for resilient" });
  await fireEvent.click(screen.getByRole("button", { name: "Reveal meaning" }));
  await fireEvent.click(screen.getByRole("button", { name: "Knew it" }));
  await fireEvent.click(
    await screen.findByRole("button", { name: "Submit Results" }),
  );
  await waitFor(() => expect(writes).toHaveLength(1));
  fail(new Error("Connection lost after sending"));
  const retry = await screen.findByRole("button", { name: "Retry submission" });
  expect(localStorage.getItem(PENDING_REVIEW_STORAGE_KEY)).not.toBeNull();
  expect(localStorage.getItem(PENDING_REVIEW_METADATA_KEY)).not.toBeNull();
  localStorage.removeItem(PENDING_REVIEW_STORAGE_KEY);
  localStorage.removeItem(PENDING_REVIEW_METADATA_KEY);
  vi.mocked(fetch).mockClear();

  await fireEvent.click(retry);

  expect(writes).toHaveLength(1);
  await screen.findByRole("group", { name: "Question card for resilient" });
  expect(fetch).toHaveBeenCalledWith(
    expect.stringContaining("/v1/reviews/due?"),
    expect.anything(),
  );
});

it("allowlist removal during submission retains exact pending bytes and disables retry", async () => {
  const command = createPendingSubmission(1, {
    items: [
      {
        card_id: card.id,
        decision: "yes",
        expected_version: card.review_state.version,
      },
    ],
  });
  savePendingSubmission(command);
  const raw = localStorage.getItem(PENDING_REVIEW_STORAGE_KEY);
  render(OwnedReview, { ownerId: 1 });
  await fireEvent.click(
    await screen.findByRole("button", { name: "Retry submission" }),
  );
  await waitFor(() => expect(writes).toHaveLength(1));
  finish(
    new Response(
      JSON.stringify({
        error: {
          code: "account_not_allowed",
          message: "Account is not allowed.",
          retryable: false,
          request_id: "test",
        },
      }),
      { status: 403 },
    ),
  );
  await screen.findByRole("heading", {
    name: /Review not confirmed|Review unavailable/,
  });
  expect(localStorage.getItem(PENDING_REVIEW_STORAGE_KEY)).toBe(raw);
  expect(get(authNotice)).toEqual({
    kind: "error",
    email: "learner@example.test",
  });
  expect(
    await screen.findByRole("button", { name: "Retry submission" }),
  ).toBeDisabled();
  expect(writes).toHaveLength(1);
});
