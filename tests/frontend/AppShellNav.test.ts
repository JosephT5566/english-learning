import { fireEvent, render, screen, within } from "@testing-library/svelte";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import Header from "../../src/routes/Header.svelte";
import { authNotice, authSession, signInOpen } from "$lib/stores/auth";
import { setPendingProposalsCount } from "$lib/stores/cardProposals";
import { pendingReviewInfo } from "$lib/review/pending";
import { pwaUpdate } from "$lib/pwa/register";
import type { components } from "$lib/api/generated";

type CardProposal = components["schemas"]["CardProposal"];

const routeState = vi.hoisted(() => ({
  page: { url: new URL("https://example.test/english-learning/review") },
}));
const api = vi.hoisted(() => ({
  listCardProposals: vi.fn<() => Promise<CardProposal[]>>(),
}));

vi.mock("$app/paths", () => ({
  base: "/english-learning",
  resolve: (path: string) => `/english-learning${path}`,
}));
vi.mock("$app/state", () => routeState);
vi.mock("$app/navigation", () => ({ goto: vi.fn() }));
vi.mock("$env/dynamic/public", () => ({ env: {} }));
vi.mock("$lib/auth", () => ({
  enterGuestSession: vi.fn(() => ({ ok: true })),
  getGuestTimeRemaining: () => 10_000,
  leaveGuestSession: vi.fn(),
  signOut: vi.fn(),
  beginGoogleSignIn: vi.fn(),
}));
vi.mock("$lib/api/client", async (original) => ({
  ...(await original<typeof import("$lib/api/client")>()),
  ...api,
}));

beforeEach(() => {
  vi.clearAllMocks();
  routeState.page.url = new URL("https://example.test/english-learning/review");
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
  setPendingProposalsCount(0);
  api.listCardProposals.mockResolvedValue([]);
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("App shell header and drawer navigation", () => {
  it("renders signed-in hamburger trigger, app-icon Home link, utilities, and left drawer items", async () => {
    authSession.set({
      kind: "authenticated",
      profile: {
        id: 1,
        name: "Alex Chen",
        email: "alex@example.test",
      },
    });

    render(Header);

    const openMenu = screen.getByRole("button", { name: "Open menu" });
    expect(openMenu).toHaveAttribute("aria-expanded", "false");
    const controlsId = openMenu.getAttribute("aria-controls");
    expect(controlsId).toBeTruthy();

    const header = screen.getByRole("banner");
    const homeLinks = within(header).getAllByRole("link", { name: "Home" });
    expect(homeLinks).toHaveLength(1);
    const homeIcon = homeLinks[0].querySelector("img");
    expect(homeIcon).not.toBeNull();
    expect(homeIcon).toHaveAttribute(
      "src",
      "/english-learning/icons/icon-192.png",
    );
    expect(homeLinks[0].querySelector("svg")).toBeNull();

    expect(
      within(header).getByRole("link", { name: "Search" }),
    ).toHaveAttribute("href", "/english-learning/search");
    expect(
      within(header).getByRole("link", { name: /^Pending proposals/ }),
    ).toHaveAttribute("href", "/english-learning/card-proposals");

    await fireEvent.click(openMenu);

    const dialog = await screen.findByRole("dialog");
    expect(dialog).toHaveAttribute("id", controlsId!);
    expect(openMenu).toHaveAttribute("aria-expanded", "true");

    for (const label of ["Home", "Review", "Decks", "Search", "Assistant"]) {
      expect(
        within(dialog).getByRole("link", { name: label }),
      ).toBeInTheDocument();
    }
    expect(
      within(dialog).getByRole("link", { name: /^Pending proposals/ }),
    ).toBeInTheDocument();
    expect(
      within(dialog).getByRole("link", { name: "Connected MCP clients" }),
    ).toHaveAttribute("href", "/english-learning/oauth/clients");
  });

  it("does not render private navigation links when signed out", () => {
    authSession.set({ kind: "signed-out" });

    render(Header);

    for (const label of ["Review", "Decks", "Search", "Assistant"]) {
      expect(
        screen.queryByRole("link", { name: label }),
      ).not.toBeInTheDocument();
    }
    expect(
      screen.queryByRole("link", { name: /^Pending proposals/ }),
    ).not.toBeInTheDocument();
  });

  it("includes the pending count in the Pending proposals link accessible name", async () => {
    authSession.set({
      kind: "authenticated",
      profile: {
        id: 1,
        name: "Alex Chen",
        email: "alex@example.test",
      },
    });

    render(Header);
    setPendingProposalsCount(4);

    const header = screen.getByRole("banner");
    const proposalsLink = await within(header).findByRole("link", {
      name: /Pending proposals.*4/i,
    });
    expect(proposalsLink).toHaveAttribute(
      "href",
      "/english-learning/card-proposals",
    );
  });
});
