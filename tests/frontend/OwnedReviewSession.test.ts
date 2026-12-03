import { fireEvent, render, screen, waitFor } from "@testing-library/svelte";
import { beforeEach, expect, it, vi } from "vitest";
import { get } from "svelte/store";
import OwnedReview from "$lib/components/OwnedReview.svelte";
import { ApiClientError } from "$lib/api/client";
import { card, dialogueFor } from "./review-fixture";
import { authSession } from "$lib/stores/auth";
import {
  pendingReviewInfo,
  pendingReviewResult,
  setPendingGuestMode,
  PENDING_REVIEW_STORAGE_KEY,
} from "$lib/review/pending";
vi.mock("$env/dynamic/public", () => ({
  env: { PUBLIC_API_BASE_URL: "https://api.example.test" },
}));
const api = vi.hoisted(() => ({
  getDueReviews: vi.fn(),
  submitReviews: vi.fn(),
  generateReviewDialogues: vi.fn(),
  grantGenAIConsent: vi.fn(),
}));
vi.mock("$lib/api/client", async (original) => ({
  ...(await original<typeof import("$lib/api/client")>()),
  ...api,
}));
vi.mock("$lib/auth", () => ({
  getProfile: () => {
    const session = get(authSession);
    return session.kind === "authenticated" || session.kind === "expired"
      ? session.profile
      : null;
  },
}));
beforeEach(() => {
  localStorage.clear();
  setPendingGuestMode(false);
  pendingReviewResult.set(null);
  pendingReviewInfo.set({
    count: 0,
    ownerId: null,
    email: null,
    expiresAt: null,
  });
  authSession.set({
    kind: "authenticated",
    profile: { id: 1, email: "learner@example.test" },
  });
  localStorage.setItem(
    "el_auth_profile_v1",
    JSON.stringify({ id: 1, email: "learner@example.test" }),
  );
  api.getDueReviews
    .mockReset()
    .mockResolvedValue({ items: [card], next_cursor: null });
  api.submitReviews.mockReset();
  api.generateReviewDialogues.mockReset();
  api.grantGenAIConsent
    .mockReset()
    .mockResolvedValue({ genai_consent_at: "2026-12-03T00:00:00Z" });
});
it("retains answered cards as fixed-TTL pending and disables submission on expiry", async () => {
  const { container } = render(OwnedReview, { ownerId: 1 });
  await screen.findByRole("button", { name: "Question card for resilient" });
  await fireEvent.click(container.querySelector(".swipe--card")!);
  await fireEvent.click(screen.getByRole("button", { name: "Knew it" }));
  await waitFor(() => expect(get(pendingReviewInfo).count).toBe(1));
  const saved = localStorage.getItem(PENDING_REVIEW_STORAGE_KEY);
  authSession.set({
    kind: "expired",
    profile: { id: 1, email: "learner@example.test" },
  });
  expect(
    await screen.findByRole("button", { name: "Submit Results" }),
  ).toBeDisabled();
  expect(localStorage.getItem(PENDING_REVIEW_STORAGE_KEY)).toBe(saved);
  expect(api.submitReviews).not.toHaveBeenCalled();
  expect(api.getDueReviews).toHaveBeenCalledTimes(1);
});

it("starts a fresh review without consuming a historical replay result", async () => {
  pendingReviewResult.set({
    ownerId: 1,
    idempotencyKey: "dddddddd-dddd-4ddd-8ddd-dddddddddddd",
    result: {
      batch_id: "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee",
      reviewed_at: "2026-11-17T00:00:00Z",
      algorithm_version: "srs-v1",
      items: [],
    },
  });
  render(OwnedReview, { ownerId: 1 });
  await screen.findByRole("button", { name: "Question card for resilient" });
  expect(
    screen.queryByText("Your review batch is saved!"),
  ).not.toBeInTheDocument();
  expect(api.getDueReviews).toHaveBeenCalledTimes(1);
});

it("shows the owned card's saved example before the flip", async () => {
  const { container } = render(OwnedReview, { ownerId: 1 });
  await screen.findByText("Using the example already on this card.");
  expect(container.querySelector(".card-front strong")).toHaveTextContent(
    card.term,
  );
});

const second = {
  ...card,
  id: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
  term: "second",
};
function due(code: string | null, deferred: string[], items: unknown[] = []) {
  api.getDueReviews.mockResolvedValue({
    items: [card, second],
    next_cursor: null,
    dialogues: {
      prompt_version: "dialogue-v1",
      code,
      items,
      deferred_card_ids: deferred,
    },
  });
}
function pendingPost() {
  let resolve!: (result: unknown) => void;
  let reject!: (reason: unknown) => void;
  api.generateReviewDialogues.mockImplementationOnce(
    () =>
      new Promise((ok, fail) => {
        resolve = ok;
        reject = fail;
      }),
  );
  return {
    resolve: (items: unknown[]) =>
      resolve({ items, code: null, prompt_version: "dialogue-v1" }),
    reject: (e: unknown) => reject(e),
  };
}
it("opts in, renders accepted AI first and generates only deferred IDs", async () => {
  due(null, [card.id], [dialogueFor(second.id)]);
  const post = pendingPost();
  const { container } = render(OwnedReview, { ownerId: 1 });
  await screen.findByRole("button", { name: "Question card for second" });
  expect(api.getDueReviews).toHaveBeenCalledWith("en", 10, {
    includeDialogues: true,
  });
  expect(api.generateReviewDialogues).toHaveBeenCalledExactlyOnceWith([
    card.id,
  ]);
  expect(container.querySelector(".card-front")).toHaveTextContent(
    "AI-generated",
  );
  expect(screen.getByText(/Preparing a new scene/)).toBeInTheDocument();
  post.resolve([dialogueFor(card.id)]);
  await waitFor(() =>
    expect(screen.getAllByText(/AI-generated/)).toHaveLength(2),
  );
});
it.each([
  null,
  "genai_consent_required",
  "unsupported_language",
  "generation_not_configured",
])("skips generation for %s or empty deferred list", async (code) => {
  due(code, code ? [card.id] : []);
  render(OwnedReview, { ownerId: 1 });
  await screen.findAllByText("Using the example already on this card.");
  expect(api.getDueReviews).toHaveBeenCalledWith("en", 10, {
    includeDialogues: true,
  });
  expect(api.generateReviewDialogues).not.toHaveBeenCalled();
});
it.each(["resolve", "retry"])(
  "keeps a flipped card frozen across %s",
  async (mode) => {
    due(null, [card.id, second.id]);
    const post = pendingPost();
    const { container } = render(OwnedReview, { ownerId: 1 });
    await screen.findAllByText(/Preparing a new scene/);
    const surfaces = container.querySelectorAll(".swipe--card");
    const remaining = surfaces[0]
      .getAttribute("aria-label")
      ?.includes(second.term)
      ? card
      : second;
    await fireEvent.click(surfaces[0]);
    if (mode === "retry") {
      api.generateReviewDialogues.mockRejectedValue(
        new ApiClientError("down", "api", true, 502),
      );
      post.reject(new ApiClientError("offline", "network", true));
      await waitFor(() =>
        expect(api.generateReviewDialogues).toHaveBeenCalledTimes(2),
      );
      expect(api.generateReviewDialogues).toHaveBeenLastCalledWith([
        remaining.id,
      ]);
      await waitFor(() =>
        expect(surfaces[1]).toHaveTextContent(
          "Using the example already on this card.",
        ),
      );
    } else {
      post.resolve([dialogueFor(card.id), dialogueFor(second.id)]);
      await waitFor(() =>
        expect(surfaces[1]).toHaveTextContent("AI-generated"),
      );
    }
    await fireEvent.click(surfaces[0]);
    expect(surfaces[0]).toHaveTextContent("Preparing a new scene");
    expect(surfaces[0]).not.toHaveTextContent("AI-generated");
  },
);
it.each(["generation_failed", null, "generation_not_configured"])(
  "finishes without a retry for %s",
  async (code) => {
    due(null, [card.id, second.id]);
    if (code === "generation_not_configured")
      api.generateReviewDialogues.mockRejectedValue(
        new ApiClientError("off", "api", true, 503, code),
      );
    else
      api.generateReviewDialogues.mockResolvedValue({
        code,
        items: [
          {
            ...dialogueFor(card.id),
            source: "fallback_term",
            content: null,
            kind: null,
          },
        ],
      });
    render(OwnedReview, { ownerId: 1 });
    await screen.findAllByText("Using the example already on this card.");
    expect(api.generateReviewDialogues).toHaveBeenCalledTimes(1);
  },
);
it.each(["GET", "POST"])(
  "handles %s consent and grants only for the remaining unseen card",
  async (origin) => {
    due(origin === "GET" ? "genai_consent_required" : null, [
      card.id,
      second.id,
    ]);
    if (origin === "POST")
      api.generateReviewDialogues.mockRejectedValueOnce(
        new ApiClientError(
          "consent",
          "api",
          false,
          403,
          "genai_consent_required",
        ),
      );
    const { container } = render(OwnedReview, { ownerId: 1 });
    const grant = await screen.findByRole("button", { name: "Grant consent" });
    const top = container.querySelector(".swipe--card")!;
    const remaining = top.getAttribute("aria-label")?.includes(second.term)
      ? card
      : second;
    await fireEvent.click(top);
    await fireEvent.click(screen.getByRole("button", { name: "Knew it" }));
    api.generateReviewDialogues.mockResolvedValue({
      items: [dialogueFor(remaining.id)],
      code: null,
    });
    await fireEvent.click(grant);
    await screen.findByText(/AI-generated/);
    expect(api.grantGenAIConsent).toHaveBeenCalledTimes(1);
    expect(api.generateReviewDialogues).toHaveBeenLastCalledWith([
      remaining.id,
    ]);
    expect(api.generateReviewDialogues).toHaveBeenCalledTimes(
      origin === "GET" ? 1 : 2,
    );
  },
);
it("ignores the old POST after conflict and reload of the same card", async () => {
  due(null, [card.id]);
  api.getDueReviews.mockResolvedValueOnce({
    items: [card],
    next_cursor: null,
    dialogues: { code: null, items: [], deferred_card_ids: [card.id] },
  });
  const old = pendingPost();
  api.submitReviews.mockRejectedValue(
    new ApiClientError("conflict", "api", false, 409),
  );
  const { container } = render(OwnedReview, { ownerId: 1 });
  await screen.findByText(/Preparing a new scene/);
  await fireEvent.click(container.querySelector(".swipe--card")!);
  await fireEvent.click(screen.getByRole("button", { name: "Knew it" }));
  await fireEvent.click(
    await screen.findByRole("button", { name: "Submit Results" }),
  );
  due(null, []);
  await fireEvent.click(
    await screen.findByRole("button", { name: "Reload current reviews" }),
  );
  await screen.findAllByText("Using the example already on this card.");
  old.reject(
    new ApiClientError("consent", "api", false, 403, "genai_consent_required"),
  );
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(screen.queryByRole("button", { name: "Grant consent" })).toBeNull();
});
