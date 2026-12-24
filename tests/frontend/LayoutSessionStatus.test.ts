import { render, screen } from "@testing-library/svelte";
import { createRawSnippet } from "svelte";
import { beforeEach, expect, it, vi } from "vitest";
import Layout from "../../src/routes/+layout.svelte";
import { authNotice, authOffline, authSession } from "$lib/stores/auth";

const pageState = { url: new URL("https://app.example.test/") };

vi.mock("$app/state", () => ({
  get page() {
    return pageState;
  },
  navigating: { to: null },
}));
vi.mock("$app/navigation", () => ({
  afterNavigate: vi.fn(),
  goto: vi.fn(),
}));
vi.mock("$lib/auth", () => ({
  watchSession: () => () => {},
  signOut: vi.fn(),
  leaveGuestSession: vi.fn(),
  getGuestTimeRemaining: () => 0,
  enterGuestSession: () => ({ ok: true }),
}));
vi.mock("$lib/pwa/register", async (original) => ({
  ...(await original<typeof import("$lib/pwa/register")>()),
  registerPwa: () => () => {},
}));

const emptyChildren = createRawSnippet(() => ({
  render: () => "<div></div>",
}));

beforeEach(() => {
  pageState.url = new URL("https://app.example.test/");
  authOffline.set(false);
  authSession.set({
    kind: "expired",
    profile: { id: 1, email: "learner@example.test" },
  });
  authNotice.set({ kind: "expired" });
});

it("does not render SessionStatus on the homepage", () => {
  render(Layout, { props: { children: emptyChildren } });
  expect(screen.queryByTestId("session-status")).not.toBeInTheDocument();
});

it("renders SessionStatus on non-homepage routes", () => {
  pageState.url = new URL("https://app.example.test/review");
  render(Layout, { props: { children: emptyChildren } });
  expect(screen.getByTestId("session-status")).toHaveTextContent(
    "Session ended.",
  );
});
