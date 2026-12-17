import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/svelte";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { authSession } from "$lib/stores/auth";
import type { CardDetail, Deck } from "$lib/api/contracts";
import type { components } from "$lib/api/generated";
import { ApiClientError, createCards } from "$lib/api/client";
import CardProposalsPage from "../../src/routes/card-proposals/+page.svelte";

type CardProposal = components["schemas"]["CardProposal"];

const api = vi.hoisted(() => ({
  listCardProposals: vi.fn<() => Promise<CardProposal[]>>(),
  dismissCardProposal: vi.fn<(proposalId: string) => Promise<void>>(),
  getDeck: vi.fn<(deckId: string) => Promise<Deck>>(),
  createCard: vi.fn(),
  createCards: vi.fn<typeof createCards>(),
}));

vi.mock("$env/dynamic/public", () => ({ env: {} }));
vi.mock("$lib/auth", async () => {
  const { get } = await import("svelte/store");
  const { authSession } = await import("$lib/stores/auth");
  return {
    getProfile: () => {
      const session = get(authSession);
      return session.kind === "authenticated" || session.kind === "expired"
        ? session.profile
        : null;
    },
    getTokenIfValid: vi.fn(),
    signOut: vi.fn(),
    beginGoogleSignIn: vi.fn(),
    enterGuestSession: vi.fn(),
  };
});
vi.mock("$lib/api/client", async (original) => ({
  ...(await original<typeof import("$lib/api/client")>()),
  ...api,
}));

const englishDeckId = "10000000-0000-4000-8000-000000000001";
const japaneseDeckId = "10000000-0000-4000-8000-000000000002";
const archivedDeckId = "10000000-0000-4000-8000-000000000003";
const existingCardId = "20000000-0000-4000-8000-000000000099";

const key0 = "40000000-0000-4000-8000-000000000000";
const key1 = "40000000-0000-4000-8000-000000000001";
const key2 = "40000000-0000-4000-8000-000000000002";
const key3 = "40000000-0000-4000-8000-000000000003";

const englishDeck: Deck = {
  id: englishDeckId,
  title: "Everyday English",
  target_language: "en",
  explanation_language: "zh-TW",
  archived_at: null,
  version: 1,
  created_at: "2026-12-01T00:00:00Z",
  updated_at: "2026-12-10T00:00:00Z",
};

const japaneseDeck: Deck = {
  id: japaneseDeckId,
  title: "日本語 N3",
  target_language: "ja",
  explanation_language: "zh-TW",
  archived_at: null,
  version: 1,
  created_at: "2026-12-01T00:00:00Z",
  updated_at: "2026-12-10T00:00:00Z",
};

const archivedDeck: Deck = {
  id: archivedDeckId,
  title: "Old Travel Phrases",
  target_language: "en",
  explanation_language: "zh-TW",
  archived_at: "2026-12-05T00:00:00Z",
  version: 2,
  created_at: "2026-11-01T00:00:00Z",
  updated_at: "2026-12-05T00:00:00Z",
};

function makeProposal(overrides: Partial<CardProposal> = {}): CardProposal {
  return {
    proposal_id: "30000000-0000-4000-8000-000000000001",
    deck_id: englishDeckId,
    created_at: "2026-12-10T09:00:00Z",
    expires_at: "2026-12-17T09:00:00Z",
    cards: [
      {
        idempotency_key: key0,
        fields: {
          term: "wander",
          meaning: "walk slowly without a fixed destination",
          synonyms: [],
          antonyms: [],
        },
      },
      {
        idempotency_key: key1,
        fields: {
          term: "itinerary",
          meaning: "a planned travel route",
          synonyms: [],
          antonyms: [],
        },
      },
      {
        idempotency_key: key2,
        fields: {
          term: "souvenir",
          meaning: "a thing kept as a reminder",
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
    ...overrides,
  };
}

function makeCreatedCard(term: string, deck: Deck, index: number): CardDetail {
  return {
    id: `20000000-0000-4000-8000-${String(index + 1).padStart(12, "0")}`,
    term,
    meaning: `${term} meaning`,
    deck: {
      id: deck.id,
      title: deck.title,
      target_language: deck.target_language,
      explanation_language: deck.explanation_language,
      archived_at: deck.archived_at,
    },
    synonyms: [],
    antonyms: [],
    reading: null,
    pronunciation: null,
    romanization: null,
    part_of_speech: null,
    part_of_speech_detail: null,
    target_language_definition: null,
    example_sentence: null,
    example_translation: null,
    example_source: null,
    note: null,
    supplementary_note: null,
    learned_on: null,
    archived_at: null,
    version: 1,
    updated_at: "2026-12-16T00:00:00Z",
    created_at: "2026-12-16T00:00:00Z",
    tags: [],
    review_state: null,
  };
}

const decksById: Record<string, Deck> = {
  [englishDeckId]: englishDeck,
  [japaneseDeckId]: japaneseDeck,
  [archivedDeckId]: archivedDeck,
};

beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
  authSession.set({
    kind: "authenticated",
    profile: { id: 1, email: "owner-a@example.test" },
  });
  api.listCardProposals.mockResolvedValue([makeProposal()]);
  api.dismissCardProposal.mockResolvedValue(undefined);
  api.getDeck.mockImplementation(async (deckId) => {
    const found = decksById[deckId];
    if (!found)
      throw new ApiClientError(
        "Not found",
        "api",
        false,
        404,
        "deck_not_found",
      );
    return found;
  });
  api.createCards.mockImplementation(async (deckId, body) => {
    const deck = decksById[deckId] ?? englishDeck;
    return body.cards.map((entry, index) =>
      makeCreatedCard(entry.fields.term, deck, index),
    );
  });
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("Pending card proposals inbox page", () => {
  it("lists all proposals expanded in server order with deduplicated deck lookups, expiry, and warnings without writing", async () => {
    const first = makeProposal({
      proposal_id: "30000000-0000-4000-8000-000000000010",
      deck_id: englishDeckId,
      created_at: "2026-12-10T09:00:00Z",
      expires_at: "2026-12-17T09:00:00Z",
    });
    const second = makeProposal({
      proposal_id: "30000000-0000-4000-8000-000000000011",
      deck_id: japaneseDeckId,
      created_at: "2026-12-11T09:00:00Z",
      expires_at: "2026-12-18T09:00:00Z",
      cards: [
        {
          idempotency_key: key3,
          fields: {
            term: "懐かしい",
            meaning: "nostalgic",
            reading: "なつかしい",
            synonyms: [],
            antonyms: [],
          },
        },
      ],
      warnings: [],
    });
    const third = makeProposal({
      proposal_id: "30000000-0000-4000-8000-000000000012",
      deck_id: englishDeckId,
      created_at: "2026-12-12T09:00:00Z",
      expires_at: "2026-12-19T09:00:00Z",
      cards: [
        {
          idempotency_key: "40000000-0000-4000-8000-000000000009",
          fields: {
            term: "thrive",
            meaning: "grow well",
            synonyms: [],
            antonyms: [],
          },
        },
      ],
      warnings: [],
    });
    api.listCardProposals.mockResolvedValue([first, second, third]);

    const { container } = render(CardProposalsPage);

    expect(
      screen.getByRole("heading", { level: 1, name: "Pending proposals" }),
    ).toBeVisible();
    expect(
      screen.getByText(
        "Drafts suggested by external assistants. Review, edit, then add the ones you want. Proposals expire after 7 days.",
      ),
    ).toBeVisible();

    await screen.findByText("wander", { selector: "strong" });
    expect(screen.getByText("懐かしい", { selector: "strong" })).toBeVisible();
    expect(screen.getByText("thrive", { selector: "strong" })).toBeVisible();
    expect(screen.getByText(/3 pending proposals/i)).toBeVisible();
    expect(screen.getByText(/oldest first/i)).toBeVisible();
    expect(screen.getAllByText(/Everyday English/).length).toBeGreaterThan(0);
    const japaneseDeckMatches = screen.getAllByText(/日本語 N3/);
    expect(japaneseDeckMatches.length).toBeGreaterThanOrEqual(2);
    for (const node of japaneseDeckMatches) expect(node).toBeVisible();
    expect(screen.getAllByText(/Expires/i).length).toBeGreaterThanOrEqual(3);
    expect(screen.getByText("duplicate term")).toBeVisible();
    expect(
      screen.getByRole("link", { name: "Existing card: itinerary" }),
    ).toHaveAttribute("href", `/cards/${existingCardId}`);

    // Preserves server order (oldest first, not re-sorted).
    const terms = [...container.querySelectorAll(".proposal-row strong")].map(
      (node) => node.textContent,
    );
    expect(terms).toEqual([
      "wander",
      "itinerary",
      "souvenir",
      "懐かしい",
      "thrive",
    ]);

    // Fetches each distinct deck only once.
    expect(api.getDeck).toHaveBeenCalledTimes(2);
    expect(api.getDeck).toHaveBeenCalledWith(englishDeckId);
    expect(api.getDeck).toHaveBeenCalledWith(japaneseDeckId);

    // Nothing is created or written before Confirm.
    expect(api.createCard).not.toHaveBeenCalled();
    expect(api.createCards).not.toHaveBeenCalled();
    expect(api.dismissCardProposal).not.toHaveBeenCalled();
    expect(localStorage.length).toBe(0);
  });

  it("confirms a single-draft inbox proposal via bulk createCards with the server key, never createCard or randomUUID", async () => {
    const single = makeProposal({
      cards: [
        {
          idempotency_key: key0,
          fields: {
            term: "boarding pass",
            meaning: "document allowing entry to a plane",
            synonyms: [],
            antonyms: [],
          },
        },
      ],
      warnings: [],
    });
    api.listCardProposals.mockResolvedValue([single]);
    const uuidSpy = vi.spyOn(crypto, "randomUUID");

    render(CardProposalsPage);

    const confirmButton = await screen.findByRole("button", {
      name: "Add to Everyday English · 1 card",
    });
    await fireEvent.click(confirmButton);

    await waitFor(() => expect(api.createCards).toHaveBeenCalledTimes(1));
    expect(api.createCards).toHaveBeenCalledWith(englishDeckId, {
      cards: [
        {
          idempotency_key: key0,
          fields: expect.objectContaining({
            term: "boarding pass",
            meaning: "document allowing entry to a plane",
          }),
        },
      ],
    });
    expect(api.createCard).not.toHaveBeenCalled();
    expect(uuidSpy).not.toHaveBeenCalled();
    expect(api.dismissCardProposal).not.toHaveBeenCalled();

    await waitFor(() =>
      expect(
        screen.queryByRole("button", {
          name: "Add to Everyday English · 1 card",
        }),
      ).not.toBeInTheDocument(),
    );
    expect(screen.getByText("No pending proposals")).toBeVisible();
  });

  it("preserves server idempotency key pairing across Remove, deselect, and Edit on partial confirm, removes the whole proposal, and does not call dismiss", async () => {
    const uuidSpy = vi.spyOn(crypto, "randomUUID");

    render(CardProposalsPage);
    await screen.findByRole("button", {
      name: "Add to Everyday English · 3 cards",
    });

    // Remove index 0 ("wander"), uncheck index 2 ("souvenir"), edit index 1 ("itinerary").
    await fireEvent.click(
      screen.getByRole("button", { name: "Remove wander" }),
    );
    const itineraryRow = screen
      .getByText("itinerary", { selector: "strong" })
      .closest("li")!;
    expect(within(itineraryRow).getByText("duplicate term")).toBeVisible();

    await fireEvent.click(
      screen.getByRole("checkbox", { name: "Select souvenir" }),
    );
    await fireEvent.click(
      screen.getByRole("button", { name: "Edit itinerary" }),
    );
    await fireEvent.input(screen.getByLabelText("Term"), {
      target: { value: "schedule" },
    });
    await fireEvent.input(screen.getByLabelText("Meaning"), {
      target: { value: "a planned timetable" },
    });
    await fireEvent.click(
      screen.getByRole("button", { name: "Apply draft edits" }),
    );

    expect(api.createCards).not.toHaveBeenCalled();
    expect(api.createCard).not.toHaveBeenCalled();

    await fireEvent.click(
      screen.getByRole("button", { name: "Add to Everyday English · 1 card" }),
    );

    await waitFor(() => expect(api.createCards).toHaveBeenCalledTimes(1));
    expect(api.createCards).toHaveBeenCalledWith(englishDeckId, {
      cards: [
        {
          idempotency_key: key1,
          fields: expect.objectContaining({
            term: "schedule",
            meaning: "a planned timetable",
          }),
        },
      ],
    });
    expect(api.createCard).not.toHaveBeenCalled();
    expect(uuidSpy).not.toHaveBeenCalled();
    expect(api.dismissCardProposal).not.toHaveBeenCalled();

    // Whole proposal is removed; unselected drafts do not stay in the inbox.
    await waitFor(() =>
      expect(
        screen.queryByRole("button", { name: /^Add to Everyday English/ }),
      ).not.toBeInTheDocument(),
    );
    expect(
      screen.queryByText("souvenir", { selector: "strong" }),
    ).not.toBeInTheDocument();
  });

  it("locks edits after a network error and retries with the identical server keys", async () => {
    api.createCards.mockRejectedValueOnce(
      new ApiClientError("network error", "network", true),
    );

    render(CardProposalsPage);
    await fireEvent.click(
      await screen.findByRole("button", {
        name: "Add to Everyday English · 3 cards",
      }),
    );

    expect(await screen.findByText("Result not confirmed")).toBeVisible();
    expect(screen.getByRole("button", { name: "Edit wander" })).toBeDisabled();
    expect(
      screen.getByRole("checkbox", { name: "Select wander" }),
    ).toBeDisabled();
    expect(screen.getByRole("button", { name: /^Dismiss/ })).toBeDisabled();

    await fireEvent.click(screen.getByRole("button", { name: "Retry" }));

    await waitFor(() => expect(api.createCards).toHaveBeenCalledTimes(2));
    expect(api.createCards.mock.calls[1]).toEqual(
      api.createCards.mock.calls[0],
    );
    expect(
      api.createCards.mock.calls[0][1].cards.map((c) => c.idempotency_key),
    ).toEqual([key0, key1, key2]);

    await waitFor(() =>
      expect(screen.getByText("No pending proposals")).toBeVisible(),
    );
  });

  it("dismisses a proposal via dismissCardProposal and removes it without writing cards", async () => {
    const proposal = makeProposal();
    api.listCardProposals.mockResolvedValue([proposal]);

    render(CardProposalsPage);
    const dismissButton = await screen.findByRole("button", {
      name: /^Dismiss/,
    });
    await fireEvent.click(dismissButton);

    await waitFor(() =>
      expect(api.dismissCardProposal).toHaveBeenCalledWith(
        proposal.proposal_id,
      ),
    );
    expect(api.createCard).not.toHaveBeenCalled();
    expect(api.createCards).not.toHaveBeenCalled();
    await waitFor(() =>
      expect(screen.getByText("No pending proposals")).toBeVisible(),
    );
  });

  it("removes the proposal with a neutral notice when dismiss returns 404 card_proposal_not_found", async () => {
    api.dismissCardProposal.mockRejectedValueOnce(
      new ApiClientError(
        "The requested card proposal was not found.",
        "api",
        false,
        404,
        "card_proposal_not_found",
      ),
    );

    render(CardProposalsPage);
    await fireEvent.click(
      await screen.findByRole("button", { name: /^Dismiss/ }),
    );

    await waitFor(() =>
      expect(
        screen.queryByRole("button", {
          name: "Add to Everyday English · 3 cards",
        }),
      ).not.toBeInTheDocument(),
    );
    expect(screen.getByRole("status")).toBeVisible();
  });

  it("keeps the proposal and shows an alert when dismiss fails with a non-404 error", async () => {
    api.dismissCardProposal.mockRejectedValueOnce(
      new ApiClientError(
        "Service temporarily unavailable.",
        "api",
        true,
        503,
        "database_unavailable",
      ),
    );

    render(CardProposalsPage);
    await fireEvent.click(
      await screen.findByRole("button", { name: /^Dismiss/ }),
    );

    expect(await screen.findByRole("alert")).toBeVisible();
    expect(screen.getByText("wander", { selector: "strong" })).toBeVisible();
  });

  it("shows an Archived badge, handles deck_archived on Confirm with deck management link, and keeps Dismiss enabled", async () => {
    const archivedProposal = makeProposal({
      proposal_id: "30000000-0000-4000-8000-000000000055",
      deck_id: archivedDeckId,
      warnings: [],
    });
    api.listCardProposals.mockResolvedValue([archivedProposal]);
    api.createCards.mockRejectedValueOnce(
      new ApiClientError(
        "This deck is archived.",
        "api",
        false,
        409,
        "deck_archived",
      ),
    );

    render(CardProposalsPage);
    const archivedDeckMatches = await screen.findAllByText(
      "Old Travel Phrases",
      { exact: false },
    );
    expect(archivedDeckMatches.length).toBeGreaterThanOrEqual(2);
    for (const node of archivedDeckMatches) expect(node).toBeVisible();
    expect(screen.getByText(/^Archived$/i)).toBeVisible();

    await fireEvent.click(
      screen.getByRole("button", {
        name: "Add to Old Travel Phrases · 3 cards",
      }),
    );

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "This deck is archived. Cards cannot be added. Your drafts are still here.",
    );
    expect(
      screen.getByRole("link", { name: "Open deck management" }),
    ).toHaveAttribute("href", "/decks?language=en&status=archived");
    expect(screen.getByText("wander", { selector: "strong" })).toBeVisible();

    const dismissButton = screen.getByRole("button", { name: /^Dismiss/ });
    expect(dismissButton).toBeEnabled();
    await fireEvent.click(dismissButton);
    await waitFor(() =>
      expect(api.dismissCardProposal).toHaveBeenCalledWith(
        archivedProposal.proposal_id,
      ),
    );
  });

  it("falls back to a neutral deck title when getDeck fails and still displays the proposal", async () => {
    api.getDeck.mockRejectedValueOnce(
      new ApiClientError("network error", "network", true),
    );

    render(CardProposalsPage);

    await screen.findByText("wander", { selector: "strong" });
    const fallbackDeckMatches = screen.getAllByText(/Unknown deck/i);
    expect(fallbackDeckMatches.length).toBeGreaterThanOrEqual(2);
    for (const node of fallbackDeckMatches) expect(node).toBeVisible();
    expect(
      screen.getByRole("button", { name: /Add to Unknown deck · 3 cards/ }),
    ).toBeEnabled();
  });

  it("renders script and HTML strings in draft fields and deck title as plain text", async () => {
    const xssTerm = "<script>window.__xss=1</script>";
    const xssMeaning = '<img src=x onerror="window.__xss=1">';
    const xssDeckTitle = "<b>Bold deck</b>";

    api.getDeck.mockResolvedValueOnce({
      ...englishDeck,
      title: xssDeckTitle,
    });
    api.listCardProposals.mockResolvedValue([
      makeProposal({
        cards: [
          {
            idempotency_key: key0,
            fields: {
              term: xssTerm,
              meaning: xssMeaning,
              note: '<svg onload="window.__xss=1">',
              synonyms: [],
              antonyms: [],
            },
          },
        ],
        warnings: [],
      }),
    ]);

    const { container } = render(CardProposalsPage);

    await screen.findByText(xssTerm, { selector: "strong" });
    expect(screen.getByText(xssMeaning)).toBeVisible();
    expect(container.querySelector("script")).toBeNull();
    expect(container.querySelector("img")).toBeNull();
    expect(container.querySelector("b")).toBeNull();
    expect(container.querySelector("svg[onload]")).toBeNull();
    expect(container.textContent).toContain(xssTerm);
    expect(container.textContent).toContain(xssMeaning);
    expect(container.textContent).toContain(xssDeckTitle);
    expect(container.textContent).toContain('<svg onload="window.__xss=1">');
  });

  it("renders loading state, empty state, and load error with Retry", async () => {
    let resolvePending!: (items: CardProposal[]) => void;
    api.listCardProposals.mockReturnValueOnce(
      new Promise<CardProposal[]>((resolve) => {
        resolvePending = resolve;
      }),
    );

    render(CardProposalsPage);
    expect(screen.getByText(/Loading pending proposals/i)).toBeVisible();

    resolvePending([]);
    expect(await screen.findByText("No pending proposals")).toBeVisible();
  });

  it("recovers from a load error when the user clicks Retry", async () => {
    api.listCardProposals
      .mockRejectedValueOnce(new ApiClientError("offline", "network", true))
      .mockResolvedValueOnce([makeProposal()]);

    render(CardProposalsPage);

    const retry = await screen.findByRole("button", {
      name: /retry|try again/i,
    });
    await fireEvent.click(retry);

    await screen.findByText("wander", { selector: "strong" });
    expect(api.listCardProposals).toHaveBeenCalledTimes(2);
  });

  it("clears proposals and refetches when the signed-in account changes", async () => {
    const ownerAProposal = makeProposal({
      proposal_id: "30000000-0000-4000-8000-0000000000a1",
      cards: [
        {
          idempotency_key: key0,
          fields: {
            term: "owner-a-only",
            meaning: "belongs to A",
            synonyms: [],
            antonyms: [],
          },
        },
      ],
      warnings: [],
    });
    const ownerBProposal = makeProposal({
      proposal_id: "30000000-0000-4000-8000-0000000000b1",
      cards: [
        {
          idempotency_key: key1,
          fields: {
            term: "owner-b-only",
            meaning: "belongs to B",
            synonyms: [],
            antonyms: [],
          },
        },
      ],
      warnings: [],
    });

    api.listCardProposals
      .mockResolvedValueOnce([ownerAProposal])
      .mockResolvedValueOnce([ownerBProposal]);

    render(CardProposalsPage);
    await screen.findByText("owner-a-only", { selector: "strong" });

    authSession.set({
      kind: "authenticated",
      profile: { id: 2, email: "owner-b@example.test" },
    });

    await screen.findByText("owner-b-only", { selector: "strong" });
    expect(
      screen.queryByText("owner-a-only", { selector: "strong" }),
    ).not.toBeInTheDocument();
    expect(api.listCardProposals).toHaveBeenCalledTimes(2);
  });

  it.each(["signed-out", "guest"] as const)(
    "shows a sign-in prompt and makes no API calls when %s",
    async (kind) => {
      authSession.set({ kind });

      render(CardProposalsPage);

      await waitFor(() => {
        expect(screen.getByText(/sign in/i)).toBeVisible();
      });
      expect(api.listCardProposals).not.toHaveBeenCalled();
      expect(api.getDeck).not.toHaveBeenCalled();
    },
  );

  it("shows a session-ended prompt when expired with a cached profile and fetches after re-auth as the same owner", async () => {
    authSession.set({
      kind: "expired",
      profile: { id: 1, email: "owner-a@example.test" },
    });

    render(CardProposalsPage);

    expect(
      await screen.findByRole("heading", { name: "Session ended" }),
    ).toBeVisible();
    expect(screen.getByRole("button", { name: "Sign in again" })).toBeVisible();
    expect(screen.queryByText("No pending proposals")).not.toBeInTheDocument();
    expect(
      screen.queryByText(/Loading pending proposals/i),
    ).not.toBeInTheDocument();
    expect(api.listCardProposals).not.toHaveBeenCalled();

    authSession.set({
      kind: "authenticated",
      profile: { id: 1, email: "owner-a@example.test" },
    });

    await screen.findByText("wander", { selector: "strong" });
    expect(api.listCardProposals).toHaveBeenCalledTimes(1);
  });

  it("shows a session-ended prompt without hanging on loading when expired with profile null", async () => {
    authSession.set({ kind: "expired", profile: null });

    render(CardProposalsPage);

    expect(
      await screen.findByRole("heading", { name: "Session ended" }),
    ).toBeVisible();
    expect(
      screen.queryByText(/Loading pending proposals/i),
    ).not.toBeInTheDocument();
    expect(screen.queryByText("No pending proposals")).not.toBeInTheDocument();
    expect(api.listCardProposals).not.toHaveBeenCalled();
  });

  it("keeps loaded proposals visible with disabled actions when the session expires after load", async () => {
    render(CardProposalsPage);
    await screen.findByText("wander", { selector: "strong" });
    expect(api.listCardProposals).toHaveBeenCalledTimes(1);

    authSession.set({
      kind: "expired",
      profile: { id: 1, email: "owner-a@example.test" },
    });

    await waitFor(() =>
      expect(
        screen.getByRole("button", {
          name: "Add to Everyday English · 3 cards",
        }),
      ).toBeDisabled(),
    );
    expect(screen.getByRole("button", { name: /^Dismiss/ })).toBeDisabled();
    expect(screen.getByText("wander", { selector: "strong" })).toBeVisible();
    expect(api.listCardProposals).toHaveBeenCalledTimes(1);
  });

  it("recovers cleanly across authenticated -> initializing -> authenticated for the same owner", async () => {
    render(CardProposalsPage);
    await screen.findByText("wander", { selector: "strong" });
    expect(api.listCardProposals).toHaveBeenCalledTimes(1);

    authSession.set({ kind: "initializing" });
    expect(await screen.findByText(/Loading pending proposals/i)).toBeVisible();

    authSession.set({
      kind: "authenticated",
      profile: { id: 1, email: "owner-a@example.test" },
    });

    await screen.findByText("wander", { selector: "strong" });
    expect(api.listCardProposals).toHaveBeenCalledTimes(2);
  });

  it("renders every populated optional CardDraft field inline as plain text before confirmation", async () => {
    api.listCardProposals.mockResolvedValue([
      makeProposal({
        cards: [
          {
            idempotency_key: key0,
            fields: {
              term: "resilient",
              meaning: "able to recover quickly",
              reading: "れじりえんと",
              pronunciation: "/rɪˈzɪljənt/",
              romanization: "rejiriento",
              part_of_speech: "other",
              part_of_speech_detail: "evaluative adjective",
              target_language_definition:
                "<i>able to withstand or recover quickly</i>",
              example_sentence: "Teams stay resilient during outages.",
              example_translation: "團隊在停機時仍具韌性。",
              example_source: "Engineering Handbook 2026",
              synonyms: ["adaptable", "hardy"],
              antonyms: ["fragile", "brittle"],
              note: "Common in incident reviews",
              supplementary_note: "Pairs with bounce back",
              learned_on: "2026-12-10",
            },
          },
        ],
        warnings: [],
      }),
    ]);

    const { container } = render(CardProposalsPage);
    await screen.findByText("resilient", { selector: "strong" });

    expect(container.querySelector("i")).toBeNull();
    const detail =
      container.querySelector(".proposal-detail")?.textContent ?? "";
    expect(detail).toContain("れじりえんと");
    expect(detail).toContain("/rɪˈzɪljənt/");
    expect(detail).toContain("rejiriento");
    expect(detail).toContain("other");
    expect(detail).toContain("evaluative adjective");
    expect(detail).toContain("<i>able to withstand or recover quickly</i>");
    expect(detail).toContain("Teams stay resilient during outages.");
    expect(detail).toContain("團隊在停機時仍具韌性。");
    expect(detail).toContain("Engineering Handbook 2026");
    expect(detail).toContain("adaptable, hardy");
    expect(detail).toContain("fragile, brittle");
    expect(detail).toContain("Common in incident reviews");
    expect(detail).toContain("Pairs with bounce back");
    expect(detail).toContain("2026-12-10");
  });

  it("hides fake language in the Edit drawer and preserves Japanese reading and romanization when getDeck fails", async () => {
    api.getDeck.mockRejectedValueOnce(
      new ApiClientError("network error", "network", true),
    );
    api.listCardProposals.mockResolvedValue([
      makeProposal({
        deck_id: japaneseDeckId,
        cards: [
          {
            idempotency_key: key0,
            fields: {
              term: "懐かしい",
              meaning: "nostalgic",
              reading: "なつかしい",
              romanization: "natsukashii",
              synonyms: [],
              antonyms: [],
            },
          },
        ],
        warnings: [],
      }),
    ]);

    render(CardProposalsPage);
    await screen.findByText("懐かしい", { selector: "strong" });

    await fireEvent.click(
      screen.getByRole("button", { name: "Edit 懐かしい" }),
    );
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByText("Unknown deck")).toBeVisible();
    expect(
      within(dialog).queryByText(/Unknown deck\s*·/i),
    ).not.toBeInTheDocument();

    await fireEvent.input(within(dialog).getByLabelText("Meaning"), {
      target: { value: "fondly nostalgic" },
    });
    await fireEvent.click(
      within(dialog).getByRole("button", { name: "Apply draft edits" }),
    );
    await fireEvent.click(
      screen.getByRole("button", { name: "Add to Unknown deck · 1 card" }),
    );

    await waitFor(() => expect(api.createCards).toHaveBeenCalledTimes(1));
    expect(api.createCards).toHaveBeenCalledWith(japaneseDeckId, {
      cards: [
        {
          idempotency_key: key0,
          fields: expect.objectContaining({
            term: "懐かしい",
            meaning: "fondly nostalgic",
            reading: "なつかしい",
            romanization: "natsukashii",
          }),
        },
      ],
    });
  });

  it("maps a 1-card inbox bulk 422 validation_failed error to the offending field", async () => {
    api.listCardProposals.mockResolvedValue([
      makeProposal({
        cards: [
          {
            idempotency_key: key0,
            fields: {
              term: "boarding pass",
              meaning: "short",
              synonyms: [],
              antonyms: [],
            },
          },
        ],
        warnings: [],
      }),
    ]);
    api.createCards.mockRejectedValueOnce(
      new ApiClientError(
        "Check the highlighted field.",
        "api",
        false,
        422,
        "validation_failed",
        undefined,
        {
          fields: [
            {
              path: ["body", "cards", 0, "fields", "meaning"],
              message: "Meaning must be more descriptive.",
            },
          ],
        },
      ),
    );

    render(CardProposalsPage);
    await fireEvent.click(
      await screen.findByRole("button", {
        name: "Add to Everyday English · 1 card",
      }),
    );

    const meaningInput = await screen.findByLabelText("Meaning");
    expect(meaningInput).toHaveAttribute("aria-invalid", "true");
    expect(meaningInput).toHaveFocus();
    expect(screen.getByText("Meaning must be more descriptive.")).toBeVisible();
  });

  it("sends only one request on double-click Confirm and moves focus to the page notice", async () => {
    let resolveBulk!: (cards: CardDetail[]) => void;
    api.createCards.mockReturnValueOnce(
      new Promise<CardDetail[]>((resolve) => {
        resolveBulk = resolve;
      }),
    );

    render(CardProposalsPage);
    const confirmButton = await screen.findByRole("button", {
      name: "Add to Everyday English · 3 cards",
    });

    await fireEvent.click(confirmButton);
    await fireEvent.click(confirmButton);
    expect(api.createCards).toHaveBeenCalledTimes(1);

    resolveBulk([makeCreatedCard("wander", englishDeck, 0)]);

    const status = await screen.findByRole("status");
    await waitFor(() => expect(status).toHaveFocus());
    expect(api.createCards).toHaveBeenCalledTimes(1);
  });

  it("sends only one request on double-click Dismiss and moves focus to the page notice", async () => {
    let resolveDismiss!: () => void;
    api.dismissCardProposal.mockReturnValueOnce(
      new Promise<void>((resolve) => {
        resolveDismiss = resolve;
      }),
    );

    render(CardProposalsPage);
    const dismissButton = await screen.findByRole("button", {
      name: /^Dismiss/,
    });

    await fireEvent.click(dismissButton);
    await fireEvent.click(dismissButton);
    expect(api.dismissCardProposal).toHaveBeenCalledTimes(1);

    resolveDismiss();

    const status = await screen.findByRole("status");
    await waitFor(() => expect(status).toHaveFocus());
    expect(api.dismissCardProposal).toHaveBeenCalledTimes(1);
  });
});
