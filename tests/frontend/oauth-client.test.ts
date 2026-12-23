import { afterEach, describe, expect, it, vi } from "vitest";
import {
  ApiClientError,
  decideOAuthAuthorizeRequest,
  getOAuthAuthorizeRequest,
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

describe("OAuth consent API client", () => {
  it("URL-encodes requestId and sends Bearer header on getOAuthAuthorizeRequest", async () => {
    const payload = {
      client_name: "Codex CLI",
      redirect_host: "127.0.0.1:1455",
      redirect_is_loopback: true,
      scopes: ["mcp:read", "mcp:propose"],
      expires_at: "2026-12-23T14:00:00Z",
    };
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify(payload), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      }),
    );
    vi.stubGlobal("fetch", fetchMock);

    const details = await getOAuthAuthorizeRequest("req/with+special?chars=1");

    expect(details).toEqual(payload);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledWith(
      "https://api.example.test/v1/oauth/authorize-requests/req%2Fwith%2Bspecial%3Fchars%3D1",
      expect.objectContaining({
        headers: expect.objectContaining({
          Authorization: "Bearer ela_test_token",
        }),
      }),
    );
  });

  it.each(["approve", "deny"] as const)(
    "URL-encodes requestId and sends JSON decision body with Bearer header (%s)",
    async (decision) => {
      const redirectUrl =
        decision === "approve"
          ? "http://127.0.0.1:1455/callback?code=elc_123&state=xyz"
          : "http://127.0.0.1:1455/callback?error=access_denied&state=xyz";
      const fetchMock = vi.fn().mockResolvedValue(
        new Response(JSON.stringify({ redirect_url: redirectUrl }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        }),
      );
      vi.stubGlobal("fetch", fetchMock);

      const result = await decideOAuthAuthorizeRequest(
        "req/id?part=2",
        decision,
      );

      expect(result).toEqual({ redirect_url: redirectUrl });
      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(fetchMock).toHaveBeenCalledWith(
        "https://api.example.test/v1/oauth/authorize-requests/req%2Fid%3Fpart%3D2/decision",
        expect.objectContaining({
          method: "POST",
          headers: expect.objectContaining({
            Authorization: "Bearer ela_test_token",
            "Content-Type": "application/json",
          }),
          body: JSON.stringify({ decision }),
        }),
      );
    },
  );

  it("surfaces 404 authorize_request_not_found as ApiClientError", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        new Response(
          JSON.stringify({
            error: {
              code: "authorize_request_not_found",
              message:
                "The authorization request was not found or has expired.",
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

    await expect(getOAuthAuthorizeRequest("expired-req")).rejects.toMatchObject(
      {
        name: "ApiClientError",
        kind: "api",
        status: 404,
        code: "authorize_request_not_found",
      },
    );
  });

  it("rejects malformed getOAuthAuthorizeRequest and decideOAuthAuthorizeRequest payloads", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValueOnce(
        new Response(JSON.stringify({ client_name: 123 }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        }),
      ),
    );

    await expect(getOAuthAuthorizeRequest("req-bad")).rejects.toBeInstanceOf(
      ApiClientError,
    );

    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValueOnce(
        new Response(JSON.stringify({ redirect_url: "" }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        }),
      ),
    );

    await expect(
      decideOAuthAuthorizeRequest("req-bad", "approve"),
    ).rejects.toMatchObject({
      name: "ApiClientError",
      kind: "invalid_response",
    });
  });
});
