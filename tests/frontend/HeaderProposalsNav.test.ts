import { render, screen, waitFor, within } from "@testing-library/svelte";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import Header from "../../src/routes/Header.svelte";
import { authSession, authNotice, signInOpen } from "$lib/stores/auth";
import { setPendingProposalsCount } from "$lib/stores/cardProposals";
import { pendingReviewInfo } from "$lib/review/pending";
import { pwaUpdate } from "$lib/pwa/register";
import type { components } from "$lib/api/generated";

type CardProposal = components["schemas"]["CardProposal"];

const routeState = vi.hoisted(() => ({
  page: { url: new URL("https://example.test/review") },
}));
const api = vi.hoisted(() => ({
  listCardProposals: vi.fn<() => Promise<CardProposal[]>>(),
}));

vi.mock("$app/state", () => routeState);
vi.mock("$app/navigation", () => ({ goto: vi.fn() }));
vi.mock("$env/dynamic/public", () => ({ env: {} }));
vi.mock("$lib/auth", () => ({
  enterGuestSession: vi.fn(() => ({ ok: true })),
  getGuestTimeRemaining: () => 10000,
  leaveGuestSession: vi.fn(),
  signOut: vi.fn(),
  beginGoogleSignIn: vi.fn(),
}));
vi.mock("$lib/api/client", async (original) => ({
  ...(await original<typeof import("$lib/api/client")>()),
  ...api,
}));

function makeProposal(index: number): CardProposal {
  return {
    proposal_id: `30000000-0000-4000-8000-${String(index + 1).padStart(12, "0")}`,
    deck_id: "10000000-0000-4000-8000-000000000001",
    created_at: "2026-12-10T00:00:00Z",
    expires_at: "2026-12-17T00:00:00Z",
    cards: [
      {
        idempotency_key: `40000000-0000-4000-8000-${String(index + 1).padStart(12, "0")}`,
        fields: {
          term: `word-${index}`,
          meaning: `meaning-${index}`,
          synonyms: [],
          antonyms: [],
        },
      },
    ],
    warnings: [],
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  routeState.page.url = new URL("https://example.test/review");
  authSession.set({ kind: "signed-out" });
  authNotice.set(null);
  signInOpen.set(false);
  pwaUpdate.set(false);
  pendingReviewInfo.set({
    count: 0,
    ownerId: null,
    email: null,
    expiresAt: null,
  });
  api.listCardProposals.mockResolvedValue([]);
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("Header pending proposals nav item and badge", () => {
  it("renders Pending proposals utility link after Search with resolve path, aria-current, and accessible count badge", async () => {
    routeState.page.url = new URL("https://example.test/card-proposals");
    api.listCardProposals.mockResolvedValue([
      makeProposal(0),
      makeProposal(1),
      makeProposal(2),
    ]);
    authSession.set({
      kind: "authenticated",
      profile: { id: 1, email: "owner-a@example.test" },
    });

    render(Header);

    const inboxLink = await screen.findByRole("link", {
      name: /^Pending proposals/i,
    });
    expect(inboxLink).toHaveAttribute("href", "/card-proposals");
    expect(inboxLink).toHaveAttribute("aria-current", "page");

    const header = screen.getByRole("banner");
    const headerLinks = within(header).getAllByRole("link");
    expect(headerLinks).toHaveLength(6);
    expect(headerLinks[4]).toHaveAccessibleName("Search");
    expect(headerLinks[5]).toBe(inboxLink);

    await waitFor(() =>
      expect(inboxLink).toHaveAccessibleName(/Pending proposals.*3/i),
    );
    expect(inboxLink).toHaveTextContent("3");
    expect(api.listCardProposals).toHaveBeenCalledTimes(1);
  });

  it("hides the badge when count is 0 and displays 9+ when count exceeds 9", async () => {
    api.listCardProposals.mockResolvedValueOnce([]);
    authSession.set({
      kind: "authenticated",
      profile: { id: 1, email: "owner-a@example.test" },
    });

    const { unmount } = render(Header);
    const emptyLink = await screen.findByRole("link", {
      name: "Pending proposals",
    });
    await waitFor(() => expect(api.listCardProposals).toHaveBeenCalledTimes(1));
    expect(emptyLink).toHaveTextContent("");
    expect(emptyLink).not.toHaveAttribute("aria-current");
    unmount();

    api.listCardProposals.mockResolvedValueOnce(
      Array.from({ length: 12 }, (_, i) => makeProposal(i)),
    );
    authSession.set({
      kind: "authenticated",
      profile: { id: 2, email: "owner-b@example.test" },
    });

    render(Header);
    const busyLink = await screen.findByRole("link", {
      name: /^Pending proposals/i,
    });
    await waitFor(() => expect(busyLink).toHaveTextContent("9+"));
    expect(busyLink).toHaveAccessibleName(/Pending proposals.*(12|9\+)/i);
  });

  it.each([
    { kind: "signed-out" as const },
    { kind: "guest" as const },
    { kind: "initializing" as const },
  ])(
    "does not show inbox nav or fetch proposals when $kind",
    async (session) => {
      authSession.set(session);
      render(Header);

      expect(
        screen.queryByRole("link", { name: /^Pending proposals/i }),
      ).not.toBeInTheDocument();
      expect(api.listCardProposals).not.toHaveBeenCalled();
    },
  );

  it("keeps the nav link visible when expired but does not call listCardProposals", async () => {
    authSession.set({
      kind: "expired",
      profile: { id: 1, email: "owner-a@example.test" },
    });

    render(Header);

    const inboxLink = screen.getByRole("link", {
      name: /^Pending proposals/i,
    });
    expect(inboxLink).toHaveAttribute("href", "/card-proposals");
    expect(api.listCardProposals).not.toHaveBeenCalled();
  });

  it("refetches the count when switching accounts", async () => {
    api.listCardProposals
      .mockResolvedValueOnce([makeProposal(0), makeProposal(1)])
      .mockResolvedValueOnce([makeProposal(2)]);
    authSession.set({
      kind: "authenticated",
      profile: { id: 1, email: "owner-a@example.test" },
    });

    render(Header);
    const inboxLink = await screen.findByRole("link", {
      name: /^Pending proposals/i,
    });
    await waitFor(() => expect(inboxLink).toHaveTextContent("2"));

    authSession.set({
      kind: "authenticated",
      profile: { id: 2, email: "owner-b@example.test" },
    });

    await waitFor(() => expect(inboxLink).toHaveTextContent("1"));
    expect(api.listCardProposals).toHaveBeenCalledTimes(2);
  });

  it("does not overwrite a newer inbox badge count when an in-flight header count fetch resolves late", async () => {
    let resolveHeaderFetch!: (items: CardProposal[]) => void;
    api.listCardProposals.mockReturnValueOnce(
      new Promise<CardProposal[]>((resolve) => {
        resolveHeaderFetch = resolve;
      }),
    );
    authSession.set({
      kind: "authenticated",
      profile: { id: 1, email: "owner-a@example.test" },
    });

    render(Header);
    const inboxLink = await screen.findByRole("link", {
      name: /^Pending proposals/i,
    });
    await waitFor(() => expect(api.listCardProposals).toHaveBeenCalledTimes(1));

    // Simulate the inbox page finishing a mutation and updating the shared count store first.
    setPendingProposalsCount(1);
    await waitFor(() => expect(inboxLink).toHaveTextContent("1"));

    // The slower background Header fetch resolves with stale pre-mutation data.
    resolveHeaderFetch([makeProposal(0), makeProposal(1), makeProposal(2)]);
    await Promise.resolve();
    await Promise.resolve();

    expect(inboxLink).toHaveTextContent("1");
    expect(inboxLink).toHaveAccessibleName("Pending proposals (1)");
  });
});
