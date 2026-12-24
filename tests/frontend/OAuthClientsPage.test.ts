import { fireEvent, render, screen, waitFor } from "@testing-library/svelte";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { authOffline, authSession } from "$lib/stores/auth";
import { ApiClientError } from "$lib/api/client";
import OAuthClientsPage from "../../src/routes/oauth/clients/+page.svelte";

type OAuthGrant = {
  id: string;
  client_id: string;
  client_name: string | null;
  scopes: string[];
  created_at: string;
  last_refreshed_at: string;
  idle_expires_at: string;
  absolute_expires_at: string;
  status: "active" | "expired";
};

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

describe("Connected MCP clients page", () => {
  it("renders grant details, unverified note, plain-English scopes, timestamps, status, and Revoke button", async () => {
    const xssName = "<img src=x onerror=alert(1)>";
    api.listOAuthGrants.mockResolvedValueOnce([
      makeGrant({
        id: "11111111-1111-4111-8111-111111111111",
        client_name: xssName,
        scopes: ["mcp:read", "mcp:propose"],
        status: "active",
      }),
      makeGrant({
        id: "33333333-3333-4333-8333-333333333333",
        client_name: null,
        scopes: ["mcp:read"],
        status: "expired",
      }),
      makeGrant({
        id: "44444444-4444-4444-8444-444444444444",
        client_name: "   ",
        scopes: ["mcp:propose"],
        status: "active",
      }),
    ]);

    const { container } = render(OAuthClientsPage);

    expect(await screen.findByText(xssName)).toBeVisible();
    expect(container.querySelector("img")).toBeNull();
    expect(
      screen.getAllByText(/unverified client name/i).length,
    ).toBeGreaterThan(0);
    expect(screen.getAllByText("Unnamed client")).toHaveLength(2);
    expect(screen.getAllByText(/mcp:read/).length).toBeGreaterThan(0);
    expect(screen.getAllByText(/mcp:propose/).length).toBeGreaterThan(0);
    expect(
      screen.getAllByText(/read your decks, cards, and review data/i).length,
    ).toBeGreaterThan(0);
    expect(
      screen.getAllByText(/create card proposals/i).length,
    ).toBeGreaterThan(0);
    expect(screen.getAllByText(/created/i).length).toBeGreaterThan(0);
    expect(
      screen.getAllByText(/last refreshed|last used/i).length,
    ).toBeGreaterThan(0);
    expect(screen.getAllByText(/\bactive\b/i).length).toBeGreaterThan(0);
    expect(screen.getByText(/\bexpired\b/i)).toBeVisible();
    expect(screen.getAllByRole("button", { name: /^revoke$/i })).toHaveLength(
      3,
    );
  });

  it("shows empty state when no connected MCP clients exist", async () => {
    api.listOAuthGrants.mockResolvedValueOnce([]);

    render(OAuthClientsPage);

    expect(
      await screen.findByText(/no connected mcp clients yet/i),
    ).toBeVisible();
  });

  it("shows unavailable message when list returns 404 (OAuth disabled)", async () => {
    api.listOAuthGrants.mockRejectedValueOnce(
      new ApiClientError(
        "The requested endpoint was not found.",
        "api",
        false,
        404,
        "endpoint_not_found",
      ),
    );

    render(OAuthClientsPage);

    expect(await screen.findByText(/unavailable/i)).toBeVisible();
  });

  it("shows an error with Retry when list fails with a network error and reloads on retry", async () => {
    api.listOAuthGrants
      .mockRejectedValueOnce(
        new ApiClientError("Network failure", "network", true),
      )
      .mockResolvedValueOnce([makeGrant({ client_name: "Codex CLI" })]);

    render(OAuthClientsPage);

    expect(await screen.findByRole("alert")).toBeVisible();
    const retryButton = screen.getByRole("button", {
      name: /retry|try again/i,
    });
    await fireEvent.click(retryButton);

    expect(await screen.findByText("Codex CLI")).toBeVisible();
    expect(api.listOAuthGrants).toHaveBeenCalledTimes(2);
  });

  it("disables Revoke while in flight, removes grant on success, and shows a status message", async () => {
    let resolveRevoke!: () => void;
    api.revokeOAuthGrant.mockReturnValueOnce(
      new Promise<void>((resolve) => {
        resolveRevoke = resolve;
      }),
    );

    render(OAuthClientsPage);

    const revokeButton = await screen.findByRole("button", {
      name: /^revoke$/i,
    });
    await fireEvent.click(revokeButton);

    expect(api.revokeOAuthGrant).toHaveBeenCalledOnce();
    expect(api.revokeOAuthGrant).toHaveBeenCalledWith(
      "11111111-1111-4111-8111-111111111111",
    );
    expect(revokeButton).toBeDisabled();

    resolveRevoke();

    await waitFor(() => {
      expect(screen.queryByText("Codex CLI")).not.toBeInTheDocument();
    });
    expect(screen.getByRole("status")).toBeVisible();
  });

  it("keeps grant in the list and displays an error alert when Revoke fails", async () => {
    api.revokeOAuthGrant.mockRejectedValueOnce(
      new ApiClientError("Server error", "network", true),
    );

    render(OAuthClientsPage);

    const revokeButton = await screen.findByRole("button", {
      name: /^revoke$/i,
    });
    await fireEvent.click(revokeButton);

    expect(await screen.findByRole("alert")).toBeVisible();
    expect(screen.getByText("Codex CLI")).toBeVisible();
    expect(revokeButton).toBeEnabled();
  });
});
