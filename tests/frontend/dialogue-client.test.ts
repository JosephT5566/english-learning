import { afterEach, expect, it, vi } from "vitest";
import { getDueReviews, generateReviewDialogues } from "$lib/api/client";

vi.mock("$env/dynamic/public", () => ({
  env: { PUBLIC_API_BASE_URL: "https://api.example.test" },
}));
vi.mock("$lib/auth", () => ({
  getTokenIfValid: () => "test-token",
  ensureAccessToken: async () => "test-token",
  refreshSession: vi.fn(),
  expireSession: vi.fn(),
  isCurrentToken: () => true,
  getProfile: () => null,
  getSessionGeneration: () => 0,
}));
import { card, dialogueFor } from "./review-fixture";

afterEach(() => vi.unstubAllGlobals());
const scene = dialogueFor(card.id);
const batch = { prompt_version: "dialogue-v2", code: null, items: [scene] };
const envelope = { ...batch, deferred_card_ids: [] };
const page = { items: [card], next_cursor: null };
function respond(data: unknown) {
  const fetch = vi.fn().mockResolvedValue(Response.json(data));
  vi.stubGlobal("fetch", fetch);
  return fetch;
}

it.each([envelope, undefined, null])(
  "opts into dialogues and accepts optional context",
  async (dialogues) => {
    const fetch = respond({ ...page, dialogues });
    expect(
      await getDueReviews("en", 10, { includeDialogues: true }),
    ).toMatchObject(dialogues ? { ...page, dialogues } : page);
    expect(fetch.mock.calls[0][0]).toContain("include_dialogues=true");
  },
);
it.each(["LEGACY-TRANSLATION-CANARY", null])(
  "accepts an extra translation key with value %j",
  async (translation) => {
    const legacy = {
      ...scene,
      content: { ...scene.content, translation },
    };
    respond({ ...batch, items: [legacy] });
    expect(await generateReviewDialogues([card.id])).toMatchObject(batch);
  },
);
it.each([
  { prompt_version: 1 },
  { code: "unknown" },
  { items: [{ ...scene, card_id: "foreign" }] },
  { items: [{ ...scene, content: { ...scene.content, target_spans: [{}] } }] },
  { items: [{ ...scene, fallback: {} }] },
  { items: [{ ...scene, source: "unknown" }] },
  { deferred_card_ids: [45] },
  { deferred_card_ids: ["foreign"] },
])(
  "discards malformed optional context %j while preserving the due page",
  async (invalid) => {
    respond({ ...page, dialogues: { ...envelope, ...invalid } });
    expect(await getDueReviews("en", 10, { includeDialogues: true })).toEqual(
      page,
    );
  },
);
it("posts authenticated IDs and accepts a batch without translation", async () => {
  const fetch = respond(batch);
  expect(await generateReviewDialogues([card.id])).toEqual(batch);
  expect(fetch).toHaveBeenCalledWith(
    "https://api.example.test/v1/reviews/dialogues",
    expect.objectContaining({
      method: "POST",
      body: JSON.stringify({ card_ids: [card.id] }),
      headers: expect.objectContaining({ Authorization: "Bearer test-token" }),
    }),
  );
});
it.each([
  { code: "unsupported_language" },
  { items: [{ ...scene, generated_on: 42 }] },
  { items: [{ ...scene, card_id: "foreign" }] },
])("rejects an invalid POST response %j", async (invalid) => {
  respond({ ...batch, ...invalid });
  await expect(generateReviewDialogues([card.id])).rejects.toMatchObject({
    kind: "invalid_response",
  });
});
