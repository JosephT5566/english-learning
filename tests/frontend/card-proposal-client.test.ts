import { afterEach, describe, expect, it, vi } from "vitest";
import {
  ApiClientError,
  dismissCardProposal,
  listCardProposals,
} from "$lib/api/client";

vi.mock("$env/dynamic/public", () => ({
  env: { PUBLIC_API_BASE_URL: "https://api.example.test" },
}));
vi.mock("$lib/auth", () => ({
  getTokenIfValid: () => "test-token",
  ensureAccessToken: async () => "test-token",
  refreshSession: vi.fn(),
  expireSession: vi.fn(),
  isCurrentToken: () => true,
  getProfile: () => ({ id: 1, email: "owner@example.test" }),
  getSessionGeneration: () => 0,
}));

afterEach(() => vi.unstubAllGlobals());

const deckId = "10000000-0000-4000-8000-000000000001";
const proposalOlder = {
  proposal_id: "30000000-0000-4000-8000-000000000001",
  deck_id: deckId,
  created_at: "2026-12-10T08:00:00Z",
  expires_at: "2026-12-17T08:00:00Z",
  cards: [
    {
      idempotency_key: "40000000-0000-4000-8000-000000000001",
      fields: {
        term: "resilient",
        meaning: "able to recover quickly",
        synonyms: [],
        antonyms: [],
      },
    },
  ],
  warnings: [
    {
      code: "duplicate_term" as const,
      term: "resilient",
      draft_index: 0,
      existing_card_ids: ["20000000-0000-4000-8000-000000000001"],
    },
  ],
};
const proposalNewer = {
  proposal_id: "30000000-0000-4000-8000-000000000002",
  deck_id: deckId,
  created_at: "2026-12-12T08:00:00Z",
  expires_at: "2026-12-19T08:00:00Z",
  cards: [
    {
      idempotency_key: "40000000-0000-4000-8000-000000000002",
      fields: {
        term: "thrive",
        meaning: "grow or develop well",
        synonyms: ["flourish"],
        antonyms: [],
      },
    },
  ],
  warnings: [],
};

describe("card proposal API client", () => {
  it("lists pending card proposals and preserves server order", async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ items: [proposalOlder, proposalNewer] }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      }),
    );
    vi.stubGlobal("fetch", fetchMock);

    const items = await listCardProposals();

    expect(items).toEqual([proposalOlder, proposalNewer]);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledWith(
      "https://api.example.test/v1/card-proposals",
      expect.objectContaining({
        headers: expect.objectContaining({
          Authorization: "Bearer test-token",
        }),
      }),
    );
  });

  it("returns an empty array when there are no pending proposals", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        new Response(JSON.stringify({ items: [] }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        }),
      ),
    );

    expect(await listCardProposals()).toEqual([]);
  });

  it.each([
    {},
    { items: "not-an-array" },
    { items: [{ proposal_id: proposalOlder.proposal_id }] },
    {
      items: [
        {
          ...proposalOlder,
          cards: [{ fields: proposalOlder.cards[0].fields }],
        },
      ],
    },
    {
      items: [
        {
          ...proposalOlder,
          warnings: [{ code: "unknown_code", term: "x", draft_index: 0 }],
        },
      ],
    },
    {
      items: [
        proposalOlder,
        {
          ...proposalNewer,
          proposal_id: proposalOlder.proposal_id,
        },
      ],
    },
  ])(
    "rejects invalid listCardProposals payloads %j as ApiClientError",
    async (payload) => {
      vi.stubGlobal(
        "fetch",
        vi.fn().mockResolvedValue(
          new Response(JSON.stringify(payload), {
            status: 200,
            headers: { "Content-Type": "application/json" },
          }),
        ),
      );

      await expect(listCardProposals()).rejects.toMatchObject({
        name: "ApiClientError",
        kind: "invalid_response",
      });
    },
  );

  it("surfaces listCardProposals server and network failures as ApiClientError", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            error: {
              code: "internal_error",
              message: "An unexpected error occurred.",
              retryable: true,
              request_id: "req-500",
            },
          }),
          { status: 500, headers: { "Content-Type": "application/json" } },
        ),
      ),
    );

    await expect(listCardProposals()).rejects.toSatisfy(
      (cause: unknown) =>
        cause instanceof ApiClientError &&
        cause.kind === "api" &&
        cause.status === 500 &&
        cause.code === "internal_error" &&
        cause.retryable === true,
    );

    vi.stubGlobal(
      "fetch",
      vi.fn().mockRejectedValueOnce(new TypeError("Failed to fetch")),
    );

    await expect(listCardProposals()).rejects.toMatchObject({
      name: "ApiClientError",
      kind: "network",
      retryable: true,
    });
  });

  it("posts to /v1/card-proposals/{proposal_id}/dismiss and accepts 204", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValue(new Response(null, { status: 204 }));
    vi.stubGlobal("fetch", fetchMock);

    await expect(
      dismissCardProposal(proposalOlder.proposal_id),
    ).resolves.toBeUndefined();

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledWith(
      `https://api.example.test/v1/card-proposals/${proposalOlder.proposal_id}/dismiss`,
      expect.objectContaining({
        method: "POST",
        headers: expect.objectContaining({
          Authorization: "Bearer test-token",
        }),
      }),
    );
  });

  it("surfaces 404 card_proposal_not_found and network errors from dismissCardProposal", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            error: {
              code: "card_proposal_not_found",
              message: "The requested card proposal was not found.",
              retryable: false,
              request_id: "req-404",
            },
          }),
          { status: 404, headers: { "Content-Type": "application/json" } },
        ),
      ),
    );

    await expect(
      dismissCardProposal(proposalOlder.proposal_id),
    ).rejects.toSatisfy(
      (cause: unknown) =>
        cause instanceof ApiClientError &&
        cause.kind === "api" &&
        cause.status === 404 &&
        cause.code === "card_proposal_not_found" &&
        cause.retryable === false,
    );

    vi.stubGlobal(
      "fetch",
      vi.fn().mockRejectedValueOnce(new TypeError("offline")),
    );

    await expect(
      dismissCardProposal(proposalOlder.proposal_id),
    ).rejects.toMatchObject({
      name: "ApiClientError",
      kind: "network",
      retryable: true,
    });
  });

  it("rejects unexpected 200 OK from dismissCardProposal as invalid_response", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValueOnce(
        new Response(JSON.stringify({ ok: true }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        }),
      ),
    );

    await expect(
      dismissCardProposal(proposalOlder.proposal_id),
    ).rejects.toMatchObject({
      name: "ApiClientError",
      kind: "invalid_response",
    });
  });
});
