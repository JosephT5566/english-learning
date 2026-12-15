import { fireEvent, render, screen, waitFor } from "@testing-library/svelte";
import { beforeEach, expect, it, vi } from "vitest";
import { get } from "svelte/store";
import OwnedReview from "$lib/components/OwnedReview.svelte";
import { ApiClientError } from "$lib/api/client";
import { card, dialogueFor } from "./review-fixture";
import { authSession } from "$lib/stores/auth";
import {
  pendingReviewInfo,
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
  render(OwnedReview, { ownerId: 1 });
  await screen.findByRole("group", { name: "Question card for resilient" });
  await fireEvent.click(screen.getByRole("button", { name: "Reveal meaning" }));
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

it("warns that signing in again discards unconfirmed answers after an authentication failure", async () => {
  api.getDueReviews.mockImplementation(async () => {
    authSession.set({
      kind: "expired",
      profile: { id: 1, email: "learner@example.test" },
    });
    throw new ApiClientError("session expired", "authentication", false, 401);
  });
  render(OwnedReview, { ownerId: 1 });
  await screen.findByRole("heading", { name: "Sign in required" });
  expect(screen.getByRole("alert")).toHaveTextContent(
    "Your answers are not confirmed. Signing in again will discard them.",
  );
  expect(api.submitReviews).not.toHaveBeenCalled();
});

it("shows the owned card's saved example before the flip", async () => {
  const { container } = render(OwnedReview, { ownerId: 1 });
  await waitFor(() =>
    expect(container.querySelector(".card-front")).toHaveTextContent(
      card.example_sentence!,
    ),
  );
  expect(container.querySelector(".card-front strong")).toHaveTextContent(
    card.term,
  );
});

const second = {
  ...card,
  id: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
  term: "second",
};
const third = { ...card, id: "third", term: "third" };
const fourth = { ...card, id: "fourth", term: "fourth" };
function due(
  code: string | null,
  deferred: string[],
  items: unknown[] = [],
  cards = [card, second],
) {
  api.getDueReviews.mockResolvedValue({
    items: cards,
    next_cursor: null,
    dialogues: {
      prompt_version: "dialogue-v3",
      code,
      items,
      deferred_card_ids: deferred,
    },
  });
}
it.each([
  {
    name: "with credit",
    credit: { work_title: "Friends", kind: "tv", season: 2, episode: 14 },
    expected: "— Friends (S2E14)",
  },
  { name: "without credit", credit: undefined, expected: null },
] satisfies {
  name: string;
  credit: Parameters<typeof dialogueFor>[1];
  expected: string | null;
}[])(
  "renders the signed-in active scene $name",
  async ({ credit, expected }) => {
    due(null, [], [dialogueFor(card.id, credit)], [card]);
    render(OwnedReview, { ownerId: 1 });
    const active = await screen.findByRole("group", {
      name: "Question card for resilient",
    });
    const front = active.querySelector(".card-front");
    expect(front).toHaveTextContent("A new scene.");
    expect(front).toHaveTextContent("AI-generated · 2026/12/3");
    if (expected === null) {
      expect(front).not.toHaveTextContent("—");
    } else {
      expect(front).toHaveTextContent(expected);
    }
  },
);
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
    resolve: (items: unknown[], code: string | null = null) =>
      resolve({ items, code, prompt_version: "dialogue-v3" }),
    reject: (e: unknown) => reject(e),
  };
}
it("opts in, renders accepted AI first and generates only deferred IDs", async () => {
  const malformed = dialogueFor(third.id);
  due(
    null,
    [card.id],
    [
      dialogueFor(second.id),
      { ...dialogueFor(fourth.id), source: "generated" },
      { ...malformed, content: { ...malformed.content, sentences: ["  "] } },
    ],
    [card, second, third, fourth],
  );
  const post = pendingPost();
  const draws = vi.spyOn(Math, "random");
  for (const draw of [0.9, 0.8, 0.2, 0.1]) draws.mockReturnValueOnce(draw);
  const { container } = render(OwnedReview, { ownerId: 1 });
  try {
    await screen.findByRole("group", { name: "Question card for fourth" });
  } finally {
    draws.mockRestore();
  }
  const surfaces = [...container.querySelectorAll(".swipe--card")];
  expect(surfaces.map((el) => el.getAttribute("aria-label"))).toEqual(
    [fourth, second, third, card].map((c) => `Question card for ${c.term}`),
  );
  expect(surfaces[2].querySelector(".card-front")).toHaveTextContent(
    card.example_sentence!,
  );
  expect(surfaces[2]).not.toHaveTextContent("AI-generated");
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
  expect(container.querySelector(warningSelector)).toBeNull();
  post.resolve([dialogueFor(card.id)]);
  await waitFor(() =>
    expect(screen.getAllByText(/AI-generated/)).toHaveLength(3),
  );
  expect(container.querySelector(warningSelector)).toBeNull();
});
it.each([
  null,
  "genai_consent_required",
  "unsupported_language",
  "dialogue_unavailable",
  "generation_not_configured",
])("skips generation for %s or empty deferred list", async (code) => {
  due(code, code && code !== "dialogue_unavailable" ? [card.id] : []);
  const { container } = render(OwnedReview, { ownerId: 1 });
  await waitFor(() =>
    expect(container.querySelector(".card-front")).toHaveTextContent(
      card.example_sentence!,
    ),
  );
  expect(api.getDueReviews).toHaveBeenCalledWith("en", 10, {
    includeDialogues: true,
  });
  expect(api.generateReviewDialogues).not.toHaveBeenCalled();
  expect(container.querySelector(warningSelector)).toBeNull();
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
    await fireEvent.click(
      screen.getByRole("button", { name: "Reveal meaning" }),
    );
    if (mode === "retry") {
      api.generateReviewDialogues.mockRejectedValue(
        new ApiClientError("down", "api", true, 502),
      );
      post.reject(
        new ApiClientError(
          "refresh superseded",
          "api",
          true,
          undefined,
          "refresh_superseded",
        ),
      );
      await waitFor(() =>
        expect(api.generateReviewDialogues).toHaveBeenCalledTimes(2),
      );
      expect(api.generateReviewDialogues).toHaveBeenLastCalledWith([
        remaining.id,
      ]);
      await waitFor(() =>
        expect(surfaces[1]).not.toHaveTextContent("Preparing a new scene"),
      );
      expect(surfaces[1].querySelector(".card-front")).toHaveTextContent(
        remaining.example_sentence!,
      );
      expect(surfaces[1]).not.toHaveTextContent("AI-generated");
    } else {
      post.resolve([dialogueFor(card.id), dialogueFor(second.id)]);
      await waitFor(() =>
        expect(surfaces[1]).toHaveTextContent("AI-generated"),
      );
    }
    expect(surfaces[0].querySelector(".card-front")).toHaveTextContent(
      card.example_sentence!,
    );
    expect(surfaces[0]).not.toHaveTextContent("Preparing a new scene");
    expect(surfaces[0]).not.toHaveTextContent("AI-generated");
  },
);
it.each([
  "generation_failed",
  "dialogue_quota_exceeded",
  null,
  "generation_not_configured",
  "timeout",
])("finishes without a retry for %s", async (code) => {
  due(null, [card.id, second.id]);
  if (code === "generation_not_configured")
    api.generateReviewDialogues.mockRejectedValue(
      new ApiClientError("off", "api", true, 503, code),
    );
  else if (code === "timeout")
    api.generateReviewDialogues.mockRejectedValue(
      new ApiClientError("timeout", "api", false, 408),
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
  const { container } = render(OwnedReview, { ownerId: 1 });
  await waitFor(() =>
    expect(container.querySelector(".card-front")).toHaveTextContent(
      card.example_sentence!,
    ),
  );
  expect(api.generateReviewDialogues).toHaveBeenCalledTimes(1);
  if (code === "generation_not_configured")
    expect(container.querySelector(warningSelector)).toBeNull();
});
it.each(["GET", "POST"])(
  "handles %s consent and grants only for the remaining unseen card",
  async (origin) => {
    due(
      origin === "GET" ? "genai_consent_required" : null,
      origin === "GET" ? [] : [card.id, second.id],
      origin === "GET"
        ? []
        : [
            {
              ...dialogueFor(third.id),
              source: "fallback_term",
              content: null,
              kind: null,
            },
          ],
      origin === "GET" ? [card, second] : [card, second, third],
    );
    const random = vi.spyOn(Math, "random").mockReturnValue(0.5);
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
    random.mockRestore();
    expect(top).toHaveAccessibleName("Question card for resilient");
    expect(top.querySelector(warningSelector)).toBeNull();
    const remaining = second;
    await fireEvent.click(
      screen.getByRole("button", { name: "Reveal meaning" }),
    );
    await fireEvent.click(screen.getByRole("button", { name: "Knew it" }));
    api.generateReviewDialogues.mockResolvedValue({
      items: [dialogueFor(remaining.id)],
      code: null,
    });
    if (origin === "GET")
      api.generateReviewDialogues.mockRejectedValueOnce(
        new ApiClientError("busy", "api", true),
      );
    await fireEvent.click(grant);
    await screen.findByText(/AI-generated/);
    expect(api.grantGenAIConsent).toHaveBeenCalledTimes(1);
    expect(api.generateReviewDialogues).toHaveBeenLastCalledWith([
      remaining.id,
    ]);
    expect(api.generateReviewDialogues.mock.calls.map(([ids]) => ids)).toEqual(
      origin === "GET"
        ? [[second.id], [second.id]]
        : [[card.id, second.id], [second.id]],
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
  render(OwnedReview, { ownerId: 1 });
  await screen.findByText(/Preparing a new scene/);
  await fireEvent.click(screen.getByRole("button", { name: "Reveal meaning" }));
  await fireEvent.click(screen.getByRole("button", { name: "Knew it" }));
  await fireEvent.click(
    await screen.findByRole("button", { name: "Submit Results" }),
  );
  due(null, [], [dialogueFor(card.id)]);
  await fireEvent.click(
    await screen.findByRole("button", { name: "Reload current reviews" }),
  );
  await screen.findByText("A new scene.");
  const stale = dialogueFor(card.id);
  old.resolve([
    { ...stale, content: { ...stale.content, sentences: ["Old scene."] } },
  ]);
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(screen.getByText("A new scene.")).toBeInTheDocument();
  expect(screen.queryByText("Old scene.")).not.toBeInTheDocument();
});

it.each(["unmount", "account switch"])(
  "ignores a retryable rejection after %s",
  async (change) => {
    due(null, [card.id]);
    const post = pendingPost();
    const { unmount } = render(OwnedReview, { ownerId: 1 });
    await screen.findByText(/Preparing a new scene/);
    if (change === "unmount") unmount();
    else
      authSession.set({
        kind: "authenticated",
        profile: { id: 2, email: "other@example.test" },
      });
    post.reject(new ApiClientError("offline", "network", true));
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(api.generateReviewDialogues).toHaveBeenCalledTimes(1);
  },
);

it.each([
  [403, undefined],
  [403, "unrecognized"],
  [401, undefined],
] as const)(
  "keeps review usable on a dialogue %i with code %s",
  async (status, code) => {
    due(null, [card.id], [], [card]);
    const post = pendingPost();
    const { container } = render(OwnedReview, { ownerId: 1 });
    await screen.findByText(/Preparing a new scene/);
    await fireEvent.click(
      screen.getByRole("button", { name: "Reveal meaning" }),
    );
    post.reject(
      new ApiClientError(
        "denied",
        status === 401 ? "authentication" : "api",
        true,
        status,
        code,
      ),
    );
    await waitFor(() =>
      expect(container.querySelector(".card-front")).not.toHaveTextContent(
        "Preparing a new scene",
      ),
    );
    expect(container.querySelector(".card-front")).toHaveTextContent(
      card.example_sentence!,
    );
    expect(api.generateReviewDialogues).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("button", { name: "Grant consent" })).toBeNull();
    expect(screen.getByRole("button", { name: "Knew it" })).toBeEnabled();
    await fireEvent.click(
      screen.getByRole("button", { name: "Show question" }),
    );
    await screen.findByRole("group", { name: "Question card for resilient" });
    expect(container.querySelector(warningSelector)).toBeNull();
  },
);

it("allows consent in an empty review", async () => {
  due("genai_consent_required", [], [], []);
  render(OwnedReview, { ownerId: 1 });
  await screen.findByText("We don't have any cards for you today.");
  await fireEvent.click(screen.getByRole("button", { name: "Grant consent" }));
  await waitFor(() =>
    expect(screen.queryByRole("button", { name: "Grant consent" })).toBeNull(),
  );
  expect(api.grantGenAIConsent).toHaveBeenCalledTimes(1);
  expect(api.generateReviewDialogues).not.toHaveBeenCalled();
});

const warningSelector = 'button[aria-label="AI example warning"]';
const failure = "Couldn't create an AI example for this card.";
const quota = "Today's AI example limit has been reached.";
const saved = "Showing your saved example instead.";
const term = "Showing the term instead.";

function fallback(item: typeof card) {
  return {
    card_id: item.id,
    source: item.example_sentence ? "fallback_example" : "fallback_term",
    content: null,
    kind: null,
    generated_on: null,
    fallback: item.example_sentence
      ? { example_sentence: item.example_sentence, example_translation: null }
      : null,
  };
}

async function expectWarning(message: string) {
  const button = screen.getByRole("button", { name: "AI example warning" });
  expect(screen.queryByText(message)).toBeNull();
  await fireEvent.click(button);
  const dialog = await screen.findByRole("dialog");
  expect(dialog.textContent?.trim().replace(/\s+/g, " ")).toBe(message);
}

for (const [code, reason] of [
  ["generation_failed", failure],
  ["dialogue_quota_exceeded", quota],
  [null, failure],
] as const) {
  // The API also reports a synchronous generation timeout as generation_failed.
  it.each([
    {
      source: "fallback_example",
      example_sentence: card.example_sentence,
      suffix: saved,
    },
    { source: "fallback_term", example_sentence: null, suffix: term },
  ])(
    `explains GET ${code} for $source`,
    async ({ example_sentence, suffix }) => {
      const item = { ...card, example_sentence };
      due(code, [], [fallback(item)], [item]);
      render(OwnedReview, { ownerId: 1 });
      const group = await screen.findByRole("group", {
        name: "Question card for resilient",
      });
      expect(group.querySelector(".card-front")).toHaveTextContent(
        example_sentence ?? card.term,
      );
      await expectWarning(`${reason} ${suffix}`);
    },
  );
}

it("marks only the missing card when GET quota clears deferred IDs beside a cached scene", async () => {
  due("dialogue_quota_exceeded", [], [dialogueFor(second.id)]);
  render(OwnedReview, { ownerId: 1 });
  const ready = await screen.findByRole("group", {
    name: "Question card for second",
  });
  expect(ready).toHaveTextContent("AI-generated");
  expect(ready.querySelector(warningSelector)).toBeNull();
  await fireEvent.click(screen.getByRole("button", { name: "Reveal meaning" }));
  await fireEvent.click(screen.getByRole("button", { name: "Knew it" }));
  await screen.findByRole("group", { name: "Question card for resilient" });
  expect(api.generateReviewDialogues).not.toHaveBeenCalled();
  await expectWarning(`${quota} ${saved}`);
});

it.each(["generation_failed", "dialogue_quota_exceeded", null])(
  "explains a deferred POST fallback with code %s after early reveal",
  async (code) => {
    due(null, [card.id], [], [card]);
    const post = pendingPost();
    const { container } = render(OwnedReview, { ownerId: 1 });
    await screen.findByText(/Preparing a new scene/);
    expect(container.querySelector(warningSelector)).toBeNull();
    await fireEvent.click(
      screen.getByRole("button", { name: "Reveal meaning" }),
    );
    post.resolve([fallback(card)], code);
    await waitFor(() =>
      expect(screen.queryByText(/Preparing a new scene/)).toBeNull(),
    );
    await fireEvent.click(
      screen.getByRole("button", { name: "Show question" }),
    );
    await expectWarning(
      `${code === "dialogue_quota_exceeded" ? quota : failure} ${saved}`,
    );
  },
);

it.each([true, false])(
  "explains a failed POST after retryable=%s timeout",
  async (retryable) => {
    due(null, [card.id], [], [card]);
    api.generateReviewDialogues.mockRejectedValue(
      new ApiClientError("timeout", "api", retryable, 408),
    );
    render(OwnedReview, { ownerId: 1 });
    await screen.findByRole("group", { name: "Question card for resilient" });
    await waitFor(() =>
      expect(screen.queryByText(/Preparing a new scene/)).toBeNull(),
    );
    expect(api.generateReviewDialogues).toHaveBeenCalledTimes(
      retryable ? 2 : 1,
    );
    await expectWarning(`${failure} ${saved}`);
  },
);

it.each(["generation_failed", "dialogue_quota_exceeded", null])(
  "separates generated and fallback cards in a mixed POST with code %s",
  async (code) => {
    due(null, [card.id, second.id]);
    const post = pendingPost();
    const random = vi.spyOn(Math, "random").mockReturnValue(0.5);
    const { container } = render(OwnedReview, { ownerId: 1 });
    try {
      await screen.findByRole("group", { name: "Question card for resilient" });
    } finally {
      random.mockRestore();
    }
    expect(container.querySelector(warningSelector)).toBeNull();
    post.resolve(
      [fallback(card), { ...dialogueFor(second.id), source: "generated" }],
      code,
    );
    await screen.findByText(/AI-generated/);
    expect(
      container.querySelector('[aria-label="Question card for second"]'),
    ).toHaveTextContent("AI-generated");
    expect(
      container.querySelector(
        '[aria-label="Question card for second"] button[aria-label="AI example warning"]',
      ),
    ).toBeNull();
    await expectWarning(
      `${code === "dialogue_quota_exceeded" ? quota : failure} ${saved}`,
    );
    await fireEvent.click(
      screen.getByRole("button", { name: "AI example warning" }),
    );
    await fireEvent.click(
      screen.getByRole("button", { name: "Reveal meaning" }),
    );
    await fireEvent.click(screen.getByRole("button", { name: "Knew it" }));
    const active = await screen.findByRole("group", {
      name: "Question card for second",
    });
    expect(active).toHaveTextContent("A new scene.");
    expect(active).toHaveTextContent("AI-generated");
    expect(active.querySelector(warningSelector)).toBeNull();
  },
);
