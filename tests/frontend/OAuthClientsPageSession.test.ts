import { render, screen, waitFor } from "@testing-library/svelte";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { authOffline, authSession } from "$lib/stores/auth";
import type { OAuthGrant } from "$lib/api/client";
import OAuthClientsPage from "../../src/routes/oauth/clients/+page.svelte";

const api = vi.hoisted(() => ({
  listOAuthGrants: vi.fn<() => Promise<OAuthGrant[]>>(),
  revokeOAuthGrant: vi.fn<(grantId: string) => Promise<void>>(),
}));

vi.mock("$app/paths", () => ({
  base: "",
  resolve: (path: string) => path,
}));
vi.mock("$env/dynamic/public", () => ({ env: {} }));
vi.mock("$lib/api/client", async (original) => ({
  ...(await original<typeof import("$lib/api/client")>()),
  ...api,
}));

function makeGrant(overrides: Partial<OAuthGrant> = {}): OAuthGrant {
  return {
    id: "11111111-1111-4111-8111-111111111111",
    client_id: "22222222-2222-4222-8222-222222222222",
    client_name: "Codex CLI",
    scopes: ["mcp:read", "mcp:propose"],
    created_at: "2026-12-20T10:00:00Z",
    last_refreshed_at: "2026-12-23T12:30:00Z",
    idle_expires_at: "2027-01-22T12:30:00Z",
    absolute_expires_at: "2027-03-20T10:00:00Z",
    status: "active",
    ...overrides,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  authOffline.set(false);
  authSession.set({
    kind: "authenticated",
    profile: { id: 1, email: "owner-a@example.test" },
  });
  api.listOAuthGrants.mockResolvedValue([makeGrant()]);
  api.revokeOAuthGrant.mockResolvedValue(undefined);
});

afterEach(() => {
  vi.restoreAllMocks();
  authOffline.set(false);
});

describe("Connected MCP clients page session transitions", () => {
  it("shows the session-ended message and not the empty state when the session is expired", async () => {
    authSession.set({
      kind: "expired",
      profile: { id: 1, email: "owner-a@example.test" },
    });

    render(OAuthClientsPage);

    expect(
      await screen.findByText(
        "Your session has ended. Sign in again to view and manage connected MCP clients.",
      ),
    ).toBeVisible();
    expect(
      screen.queryByText(/no connected mcp clients yet/i),
    ).not.toBeInTheDocument();
    expect(api.listOAuthGrants).not.toHaveBeenCalled();
  });

  it("reloads grants when transitioning authenticated -> initializing -> authenticated for the same owner", async () => {
    api.listOAuthGrants
      .mockResolvedValueOnce([makeGrant({ client_name: "Initial Client" })])
      .mockResolvedValueOnce([makeGrant({ client_name: "Refreshed Client" })]);

    render(OAuthClientsPage);

    expect(await screen.findByText("Initial Client")).toBeVisible();

    authSession.set({ kind: "initializing" });
    expect(
      await screen.findByText(/loading connected mcp clients/i),
    ).toBeVisible();

    authSession.set({
      kind: "authenticated",
      profile: { id: 1, email: "owner-a@example.test" },
    });

    expect(await screen.findByText("Refreshed Client")).toBeVisible();
    expect(
      screen.queryByText(/loading connected mcp clients/i),
    ).not.toBeInTheDocument();
    expect(api.listOAuthGrants).toHaveBeenCalledTimes(2);
  });

  it("clears owner A grants and ignores stale in-flight listOAuthGrants response after switching to owner B", async () => {
    let resolveOwnerA!: (grants: OAuthGrant[]) => void;
    let resolveOwnerB!: (grants: OAuthGrant[]) => void;

    api.listOAuthGrants
      .mockReturnValueOnce(
        new Promise<OAuthGrant[]>((resolve) => {
          resolveOwnerA = resolve;
        }),
      )
      .mockReturnValueOnce(
        new Promise<OAuthGrant[]>((resolve) => {
          resolveOwnerB = resolve;
        }),
      )
      .mockReturnValueOnce(new Promise<OAuthGrant[]>(() => {}));

    render(OAuthClientsPage);

    await waitFor(() => {
      expect(api.listOAuthGrants).toHaveBeenCalledTimes(1);
    });

    authSession.set({
      kind: "authenticated",
      profile: { id: 2, email: "owner-b@example.test" },
    });

    await waitFor(() => {
      expect(api.listOAuthGrants).toHaveBeenCalledTimes(2);
    });

    resolveOwnerB([
      makeGrant({
        id: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
        client_name: "Owner B Client",
      }),
    ]);

    expect(await screen.findByText("Owner B Client")).toBeVisible();

    resolveOwnerA([
      makeGrant({
        id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
        client_name: "Owner A Stale Client",
      }),
    ]);

    await waitFor(() => {
      expect(screen.getByText("Owner B Client")).toBeVisible();
    });
    expect(screen.queryByText("Owner A Stale Client")).not.toBeInTheDocument();

    authSession.set({
      kind: "authenticated",
      profile: { id: 3, email: "owner-c@example.test" },
    });

    await waitFor(() => {
      expect(screen.queryByText("Owner B Client")).not.toBeInTheDocument();
    });
    expect(screen.getByText(/loading connected mcp clients/i)).toBeVisible();
  });
});
