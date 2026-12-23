import { beforeEach, describe, expect, it, vi } from "vitest";
import { authOffline, authSession } from "$lib/stores/auth";

const { initializeSession, handleGoogleCallback } = vi.hoisted(() => ({
  initializeSession: vi.fn(),
  handleGoogleCallback: vi.fn(),
}));

vi.mock("$app/environment", () => ({ browser: true }));
vi.mock("$app/paths", () => ({ base: "" }));
vi.mock("$lib/auth", () => ({
  initializeSession,
  handleGoogleCallback,
  getIsSignedIn: () => false,
  hasRefreshToken: () => false,
  expirePendingGoogleCallback: vi.fn(),
}));

import { load } from "../../src/routes/+layout";

function makeLoadEvent<RouteId extends "/oauth/authorize" | "/decks">(
  urlString: string,
  routeId: RouteId,
) {
  return {
    url: new URL(urlString),
    params: {},
    route: { id: routeId },
    data: null,
    get tracing(): never {
      throw new Error("Client layout must not access server tracing");
    },
    fetch,
    setHeaders: () => {},
    depends: () => {},
    parent: async () => ({}),
    untrack: <T>(fn: () => T) => fn(),
  };
}

describe("OAuth consent route layout guard", () => {
  beforeEach(() => {
    initializeSession.mockReset();
    handleGoogleCallback.mockReset();
    authOffline.set(false);
    authSession.set({ kind: "signed-out" });
  });

  it("allows a signed-out visitor to open /oauth/authorize without redirecting", async () => {
    await expect(
      load(
        makeLoadEvent(
          "https://example.test/oauth/authorize?request_id=opaque-req-123",
          "/oauth/authorize",
        ),
      ),
    ).resolves.toEqual({});
  });

  it("allows a signed-out visitor to open /oauth/authorize without query parameters", async () => {
    await expect(
      load(
        makeLoadEvent(
          "https://example.test/oauth/authorize",
          "/oauth/authorize",
        ),
      ),
    ).resolves.toEqual({});
  });

  it("still redirects a signed-out visitor away from private routes like /decks", async () => {
    await expect(
      load(makeLoadEvent("https://example.test/decks", "/decks")),
    ).rejects.toMatchObject({
      status: 307,
      location: "/",
    });
  });
});
