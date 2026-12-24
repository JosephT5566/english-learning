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

function makeLoadEvent(urlString: string, routeId: string) {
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
  } as Parameters<typeof load>[0];
}

describe("OAuth clients route layout guard", () => {
  beforeEach(() => {
    initializeSession.mockReset();
    handleGoogleCallback.mockReset();
    authOffline.set(false);
    authSession.set({ kind: "signed-out" });
  });

  it("redirects a signed-out visitor away from /oauth/clients to base root", async () => {
    await expect(
      load(
        makeLoadEvent("https://example.test/oauth/clients", "/oauth/clients"),
      ),
    ).rejects.toMatchObject({
      status: 307,
      location: "/",
    });
  });

  it("still allows a signed-out visitor on /oauth/authorize", async () => {
    await expect(
      load(
        makeLoadEvent(
          "https://example.test/oauth/authorize",
          "/oauth/authorize",
        ),
      ),
    ).resolves.toEqual({});
  });
});
