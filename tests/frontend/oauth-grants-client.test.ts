import { afterEach, describe, expect, it, vi } from "vitest";
import {
  ApiClientError,
  listOAuthGrants,
  revokeOAuthGrant,
} from "$lib/api/client";

vi.mock("$env/dynamic/public", () => ({
  env: { PUBLIC_API_BASE_URL: "https://api.example.test" },
}));
vi.mock("$lib/auth", () => ({
  getTokenIfValid: () => "ela_test_token",
  ensureAccessToken: async () => "ela_test_token",
  refreshSession: vi.fn(),
  expireSession: vi.fn(),
  isCurrentToken: () => true,
  getProfile: () => ({ id: 1, email: "owner@example.test" }),
  getSessionGeneration: () => 0,
}));

afterEach(() => vi.unstubAllGlobals());

describe("OAuth grants API client", () => {
  it("calls GET /v1/oauth/grants with ela_ Bearer header and validates response shape", async () => {
    const grant = {
      id: "11111111-1111-4111-8111-111111111111",
      client_id: "22222222-2222-4222-8222-222222222222",
      client_name: "Codex CLI",
      scopes: ["mcp:read", "mcp:propose"],
      created_at: "2026-12-20T10:00:00Z",
      last_refreshed_at: "2026-12-23T12:30:00Z",
      idle_expires_at: "2027-01-22T12:30:00Z",
      absolute_expires_at: "2027-03-20T10:00:00Z",
      status: "active",
    };
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ grants: [grant] }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      }),
    );
    vi.stubGlobal("fetch", fetchMock);

    const grants = await listOAuthGrants();

    expect(grants).toEqual([grant]);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledWith(
      "https://api.example.test/v1/oauth/grants",
      expect.objectContaining({
        headers: expect.objectContaining({
          Authorization: "Bearer ela_test_token",
        }),
      }),
    );
  });

  it("rejects malformed listOAuthGrants payloads with invalid_response ApiClientError", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        new Response(
          JSON.stringify({
            grants: [
              {
                id: "not-a-valid-grant",
                status: "unknown",
              },
            ],
          }),
          {
            status: 200,
            headers: { "Content-Type": "application/json" },
          },
        ),
      ),
    );

    await expect(listOAuthGrants()).rejects.toMatchObject({
      name: "ApiClientError",
      kind: "invalid_response",
    });
  });

  it("calls POST /v1/oauth/grants/{id}/revoke with Bearer header and resolves on 204", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValue(new Response(null, { status: 204 }));
    vi.stubGlobal("fetch", fetchMock);

    await expect(
      revokeOAuthGrant("11111111-1111-4111-8111-111111111111"),
    ).resolves.toBeUndefined();

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledWith(
      "https://api.example.test/v1/oauth/grants/11111111-1111-4111-8111-111111111111/revoke",
      expect.objectContaining({
        method: "POST",
        headers: expect.objectContaining({
          Authorization: "Bearer ela_test_token",
        }),
      }),
    );
  });

  it("surfaces 404 oauth_grant_not_found on revokeOAuthGrant as ApiClientError", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        new Response(
          JSON.stringify({
            error: {
              code: "oauth_grant_not_found",
              message: "The connected client grant was not found.",
              retryable: false,
              request_id: "req-404",
            },
          }),
          {
            status: 404,
            headers: { "Content-Type": "application/json" },
          },
        ),
      ),
    );

    await expect(
      revokeOAuthGrant("11111111-1111-4111-8111-111111111111"),
    ).rejects.toBeInstanceOf(ApiClientError);
  });
});
