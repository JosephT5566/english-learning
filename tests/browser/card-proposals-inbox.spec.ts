import { expect, test, type Page } from "@playwright/test";
import { fixtureUserId, seedSignedIn, signInAs } from "./auth-fixture";

const deckAId = "10000000-0000-4000-8000-000000000158";
const deckBId = "10000000-0000-4000-8000-000000000159";
const existingCardId = "20000000-0000-4000-8000-000000000158";

const proposalA1Id = "30000000-0000-4000-8000-000000000151";
const proposalA2Id = "30000000-0000-4000-8000-000000000152";
const proposalB1Id = "30000000-0000-4000-8000-000000000153";

const keyA1_0 = "40000000-0000-4000-8000-000000000101";
const keyA1_1 = "40000000-0000-4000-8000-000000000102";
const keyA1_2 = "40000000-0000-4000-8000-000000000103";
const keyA2_0 = "40000000-0000-4000-8000-000000000104";
const keyB1_0 = "40000000-0000-4000-8000-000000000105";

const deckA = {
  id: deckAId,
  title: "Everyday English",
  target_language: "en",
  explanation_language: "zh-TW",
  archived_at: null,
  version: 1,
  created_at: "2026-12-01T00:00:00Z",
  updated_at: "2026-12-10T00:00:00Z",
};

const deckB = {
  id: deckBId,
  title: "Owner B Deck",
  target_language: "en",
  explanation_language: "zh-TW",
  archived_at: null,
  version: 1,
  created_at: "2026-12-01T00:00:00Z",
  updated_at: "2026-12-10T00:00:00Z",
};

type ProposalStub = {
  proposal_id: string;
  deck_id: string;
  created_at: string;
  expires_at: string;
  cards: {
    idempotency_key: string;
    fields: {
      term: string;
      meaning: string;
      synonyms: string[];
      antonyms: string[];
    };
  }[];
  warnings: {
    code: "duplicate_term";
    term: string;
    draft_index: number;
    existing_card_ids: string[];
  }[];
};

function makeCardResponse(
  deck: typeof deckA,
  fields: {
    term: string;
    meaning: string;
    synonyms: string[];
    antonyms: string[];
  },
  index: number,
) {
  return {
    ...fields,
    id: `20000000-0000-4000-8000-${String(index + 1).padStart(12, "0")}`,
    deck: {
      id: deck.id,
      title: deck.title,
      target_language: deck.target_language,
      explanation_language: deck.explanation_language,
      archived_at: deck.archived_at,
    },
    reading: null,
    pronunciation: null,
    romanization: null,
    target_language_definition: null,
    part_of_speech: null,
    part_of_speech_detail: null,
    example_sentence: null,
    example_translation: null,
    example_source: null,
    note: null,
    supplementary_note: null,
    learned_on: null,
    archived_at: null,
    version: 1,
    tags: [],
    review_state: null,
    created_at: "2026-12-16T00:00:00Z",
    updated_at: "2026-12-16T00:00:00Z",
  };
}

async function setupInboxRoutes(
  page: Page,
  initialByOwner: Map<number, ProposalStub[]>,
) {
  const tokenOwner = new Map<string, number>();
  const proposalsByOwner = new Map<number, ProposalStub[]>(
    [...initialByOwner.entries()].map(([id, list]) => [id, [...list]]),
  );
  const bulkWrites: {
    ownerId: number | undefined;
    deckId: string;
    body: {
      cards: {
        idempotency_key: string;
        fields: {
          term: string;
          meaning: string;
          synonyms: string[];
          antonyms: string[];
        };
      }[];
    };
  }[] = [];
  const singleWrites: string[] = [];
  const dismissals: { ownerId: number | undefined; proposalId: string }[] = [];

  page.on("request", (request) => {
    if (request.method() === "POST" && /\/v1\/cards$/.test(request.url())) {
      singleWrites.push(request.url());
    }
  });

  await page.route("**/v1/auth/refresh", async (route) => {
    const response = await route.fetch();
    if (response.ok()) {
      const body = await response.json();
      if (body?.access_token && typeof body?.user?.id === "number") {
        tokenOwner.set(body.access_token, body.user.id);
      }
      await route.fulfill({ response, json: body });
      return;
    }
    await route.fulfill({ response });
  });

  function ownerFromAuth(header: string | undefined): number | undefined {
    const token = header?.replace(/^Bearer\s+/, "") ?? "";
    return tokenOwner.get(token);
  }

  await page.route("**/v1/card-proposals", async (route) => {
    if (route.request().method() !== "GET") {
      await route.fallback();
      return;
    }
    const ownerId = ownerFromAuth(route.request().headers()["authorization"]);
    const items = ownerId ? (proposalsByOwner.get(ownerId) ?? []) : [];
    await route.fulfill({ status: 200, json: { items } });
  });

  await page.route("**/v1/card-proposals/*/dismiss", async (route) => {
    const ownerId = ownerFromAuth(route.request().headers()["authorization"]);
    const match = route
      .request()
      .url()
      .match(/\/v1\/card-proposals\/([^/]+)\/dismiss$/);
    const proposalId = match ? decodeURIComponent(match[1]) : "";
    dismissals.push({ ownerId, proposalId });
    if (ownerId) {
      const remaining = (proposalsByOwner.get(ownerId) ?? []).filter(
        (item) => item.proposal_id !== proposalId,
      );
      proposalsByOwner.set(ownerId, remaining);
    }
    await route.fulfill({ status: 204, body: "" });
  });

  await page.route("**/v1/decks/*/cards/bulk", async (route) => {
    const ownerId = ownerFromAuth(route.request().headers()["authorization"]);
    const match = route
      .request()
      .url()
      .match(/\/v1\/decks\/([^/]+)\/cards\/bulk$/);
    const deckId = match ? decodeURIComponent(match[1]) : "";
    const body = route.request().postDataJSON();
    bulkWrites.push({ ownerId, deckId, body });

    // Server derives handled state when any proposal key is committed.
    if (ownerId) {
      const committedKeys = new Set(
        body.cards.map(
          (entry: { idempotency_key: string }) => entry.idempotency_key,
        ),
      );
      const remaining = (proposalsByOwner.get(ownerId) ?? []).filter(
        (proposal) =>
          !proposal.cards.some((card) =>
            committedKeys.has(card.idempotency_key),
          ),
      );
      proposalsByOwner.set(ownerId, remaining);
    }

    const deck = deckId === deckBId ? deckB : deckA;
    await route.fulfill({
      status: 201,
      json: {
        cards: body.cards.map(
          (
            entry: {
              idempotency_key: string;
              fields: {
                term: string;
                meaning: string;
                synonyms: string[];
                antonyms: string[];
              };
            },
            index: number,
          ) => ({
            idempotency_key: entry.idempotency_key,
            card: makeCardResponse(deck, entry.fields, index),
          }),
        ),
      },
    });
  });

  await page.route("**/v1/decks/*", async (route) => {
    if (route.request().method() !== "GET") {
      await route.fallback();
      return;
    }
    const url = new URL(route.request().url());
    if (url.pathname === `/v1/decks/${deckAId}`) {
      await route.fulfill({ status: 200, json: deckA });
      return;
    }
    if (url.pathname === `/v1/decks/${deckBId}`) {
      await route.fulfill({ status: 200, json: deckB });
      return;
    }
    await route.fallback();
  });

  return { bulkWrites, singleWrites, dismissals };
}

test("opens inbox from nav badge, partially confirms 1 draft with server bulk key, and dismisses another", async ({
  page,
}) => {
  const ownerAId = fixtureUserId("inbox-owner-a");
  await seedSignedIn(page, "inbox-owner-a");

  const { bulkWrites, singleWrites, dismissals } = await setupInboxRoutes(
    page,
    new Map([
      [
        ownerAId,
        [
          {
            proposal_id: proposalA1Id,
            deck_id: deckAId,
            created_at: "2026-12-10T09:00:00Z",
            expires_at: "2026-12-17T09:00:00Z",
            cards: [
              {
                idempotency_key: keyA1_0,
                fields: {
                  term: "wander",
                  meaning: "walk slowly",
                  synonyms: [],
                  antonyms: [],
                },
              },
              {
                idempotency_key: keyA1_1,
                fields: {
                  term: "itinerary",
                  meaning: "travel plan",
                  synonyms: [],
                  antonyms: [],
                },
              },
              {
                idempotency_key: keyA1_2,
                fields: {
                  term: "souvenir",
                  meaning: "keepsake",
                  synonyms: [],
                  antonyms: [],
                },
              },
            ],
            warnings: [
              {
                code: "duplicate_term",
                term: "itinerary",
                draft_index: 1,
                existing_card_ids: [existingCardId],
              },
            ],
          },
          {
            proposal_id: proposalA2Id,
            deck_id: deckAId,
            created_at: "2026-12-11T09:00:00Z",
            expires_at: "2026-12-18T09:00:00Z",
            cards: [
              {
                idempotency_key: keyA2_0,
                fields: {
                  term: "boarding pass",
                  meaning: "flight entry document",
                  synonyms: [],
                  antonyms: [],
                },
              },
            ],
            warnings: [],
          },
        ],
      ],
    ]),
  );

  await page.goto("./");

  const inboxLink = page.getByRole("link", { name: /Pending proposals.*2/i });
  await expect(inboxLink).toBeVisible();
  await expect(inboxLink).toHaveAttribute("href", /\/card-proposals$/);
  await inboxLink.click();

  await expect(
    page.getByRole("heading", { level: 1, name: "Pending proposals" }),
  ).toBeVisible();
  await expect(page.getByText("duplicate term")).toBeVisible();
  await expect(
    page.getByRole("link", { name: "Existing card: itinerary" }),
  ).toHaveAttribute("href", new RegExp(`/cards/${existingCardId}$`));
  expect(bulkWrites).toHaveLength(0);
  expect(singleWrites).toHaveLength(0);

  // Uncheck two of three drafts and confirm the remaining one (partial + single-draft bulk).
  await page.getByRole("checkbox", { name: "Select wander" }).uncheck();
  await page.getByRole("checkbox", { name: "Select souvenir" }).uncheck();
  await page
    .getByRole("button", { name: "Add to Everyday English · 1 card" })
    .first()
    .click();

  await expect.poll(() => bulkWrites.length).toBe(1);
  expect(bulkWrites[0].deckId).toBe(deckAId);
  expect(bulkWrites[0].body.cards).toEqual([
    {
      idempotency_key: keyA1_1,
      fields: expect.objectContaining({
        term: "itinerary",
        meaning: "travel plan",
      }),
    },
  ]);
  expect(singleWrites).toEqual([]);
  expect(dismissals).toEqual([]);

  // Whole first proposal disappears; second proposal remains and nav badge updates to 1.
  await expect(page.getByText("souvenir", { exact: true })).toHaveCount(0);
  await expect(page.getByText("boarding pass", { exact: true })).toBeVisible();
  await expect(
    page.getByRole("link", { name: /Pending proposals.*1/i }),
  ).toBeVisible();

  // Dismiss the remaining proposal.
  await page.getByRole("button", { name: /^Dismiss/ }).click();
  await expect.poll(() => dismissals.length).toBe(1);
  expect(dismissals[0].proposalId).toBe(proposalA2Id);
  expect(bulkWrites).toHaveLength(1);
  expect(singleWrites).toEqual([]);
  await expect(page.getByText("No pending proposals")).toBeVisible();
  await expect(
    page.getByRole("link", { name: "Pending proposals", exact: true }),
  ).toBeVisible();
});

test("second account sees only its own pending proposals", async ({ page }) => {
  const ownerAId = fixtureUserId("inbox-owner-a");
  const ownerBId = fixtureUserId("inbox-owner-b");
  await seedSignedIn(page, "inbox-owner-a");

  await setupInboxRoutes(
    page,
    new Map([
      [
        ownerAId,
        [
          {
            proposal_id: proposalA1Id,
            deck_id: deckAId,
            created_at: "2026-12-10T09:00:00Z",
            expires_at: "2026-12-17T09:00:00Z",
            cards: [
              {
                idempotency_key: keyA1_0,
                fields: {
                  term: "owner-a-draft",
                  meaning: "only visible to owner A",
                  synonyms: [],
                  antonyms: [],
                },
              },
            ],
            warnings: [],
          },
        ],
      ],
      [
        ownerBId,
        [
          {
            proposal_id: proposalB1Id,
            deck_id: deckBId,
            created_at: "2026-12-12T09:00:00Z",
            expires_at: "2026-12-19T09:00:00Z",
            cards: [
              {
                idempotency_key: keyB1_0,
                fields: {
                  term: "owner-b-draft",
                  meaning: "only visible to owner B",
                  synonyms: [],
                  antonyms: [],
                },
              },
            ],
            warnings: [],
          },
        ],
      ],
    ]),
  );

  await page.goto("./card-proposals");
  await expect(page.getByText("owner-a-draft", { exact: true })).toBeVisible();
  await expect(page.getByText("owner-b-draft", { exact: true })).toHaveCount(0);

  await signInAs(page, "inbox-owner-b");

  await expect(page.getByText("owner-b-draft", { exact: true })).toBeVisible();
  await expect(page.getByText("owner-a-draft", { exact: true })).toHaveCount(0);
  await expect(
    page.getByText("Owner B Deck", { exact: false }).first(),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Add to Owner B Deck · 1 card" }),
  ).toBeVisible();
});
