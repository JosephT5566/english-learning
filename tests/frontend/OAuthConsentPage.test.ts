import { fireEvent, render, screen, waitFor } from "@testing-library/svelte";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { authOffline, authSession } from "$lib/stores/auth";
import {
  ApiClientError,
  type OAuthAuthorizeRequestDetails,
  type OAuthDecision,
  type OAuthDecisionResponse,
} from "$lib/api/client";
import OAuthConsentPage from "../../src/routes/oauth/authorize/+page.svelte";

const OAUTH_REQUEST_STORAGE_KEY = "el_oauth_request_v1";

const routeState = vi.hoisted(() => ({
  page: {
    url: new URL("https://example.test/oauth/authorize?request_id=req_valid_1"),
  },
}));

const authMocks = vi.hoisted(() => ({
  beginGoogleSignIn: vi.fn(),
}));

const api = vi.hoisted(() => ({
  getOAuthAuthorizeRequest:
    vi.fn<(requestId: string) => Promise<OAuthAuthorizeRequestDetails>>(),
  decideOAuthAuthorizeRequest:
    vi.fn<
      (
        requestId: string,
        decision: OAuthDecision,
      ) => Promise<OAuthDecisionResponse>
    >(),
}));

const navigationMocks = vi.hoisted(() => ({
  goto: vi.fn(),
  beforeNavigateCallbacks: [] as Array<
    (navigation: { willUnload: boolean; to: { url: URL } | null }) => void
  >,
  beforeNavigate: vi.fn(
    (
      callback: (navigation: {
        willUnload: boolean;
        to: { url: URL } | null;
      }) => void,
    ) => {
      navigationMocks.beforeNavigateCallbacks.push(callback);
    },
  ),
}));

vi.mock("$app/state", () => routeState);
vi.mock("$app/paths", () => ({
  base: "",
  resolve: (path: string) => path,
}));
vi.mock("$app/navigation", () => ({
  goto: navigationMocks.goto,
  beforeNavigate: navigationMocks.beforeNavigate,
}));
vi.mock("$env/dynamic/public", () => ({ env: {} }));
vi.mock("$lib/auth", async () => {
  const { get } = await import("svelte/store");
  const { authSession } = await import("$lib/stores/auth");
  return {
    getProfile: () => {
      const session = get(authSession);
      return session.kind === "authenticated" || session.kind === "expired"
        ? session.profile
        : null;
    },
    beginGoogleSignIn: authMocks.beginGoogleSignIn,
  };
});
vi.mock("$lib/api/client", async (original) => ({
  ...(await original<typeof import("$lib/api/client")>()),
  ...api,
}));

function setPageUrl(pathWithQuery: string) {
  const nextUrl = new URL(pathWithQuery, "https://example.test");
  routeState.page.url = nextUrl;
  window.history.replaceState({}, "", nextUrl.pathname + nextUrl.search);
}

function makeDetails(
  overrides: Partial<OAuthAuthorizeRequestDetails> = {},
): OAuthAuthorizeRequestDetails {
  return {
    client_name: "Codex CLI",
    redirect_host: "127.0.0.1:1455",
    redirect_is_loopback: true,
    scopes: ["mcp:read", "mcp:propose"],
    expires_at: "2026-12-23T14:00:00Z",
    ...overrides,
  };
}

let assignMock: ReturnType<typeof vi.fn>;
const originalLocation = window.location;

beforeEach(() => {
  vi.clearAllMocks();
  navigationMocks.beforeNavigateCallbacks = [];
  localStorage.clear();
  sessionStorage.clear();
  authOffline.set(false);
  setPageUrl("/oauth/authorize?request_id=req_valid_1");

  assignMock = vi.fn();
  Object.defineProperty(window, "location", {
    configurable: true,
    value: {
      ...originalLocation,
      get href() {
        return routeState.page.url.href;
      },
      get pathname() {
        return routeState.page.url.pathname;
      },
      get search() {
        return routeState.page.url.search;
      },
      get origin() {
        return routeState.page.url.origin;
      },
      assign: assignMock,
    },
  });

  authSession.set({
    kind: "authenticated",
    profile: { id: 1, email: "owner-a@example.test" },
  });
  api.getOAuthAuthorizeRequest.mockResolvedValue(makeDetails());
  api.decideOAuthAuthorizeRequest.mockResolvedValue({
    redirect_url: "http://127.0.0.1:1455/callback?code=elc_abc&state=s1",
  });
});

afterEach(() => {
  Object.defineProperty(window, "location", {
    configurable: true,
    value: originalLocation,
  });
  vi.restoreAllMocks();
  sessionStorage.clear();
  localStorage.clear();
  authOffline.set(false);
});

describe("OAuth consent page", () => {
  it("saves request_id from query to sessionStorage and restores it when query omits request_id", async () => {
    setPageUrl("/oauth/authorize?request_id=req_from_query_42");
    authSession.set({ kind: "signed-out" });

    const { unmount } = render(OAuthConsentPage);
    await waitFor(() => {
      expect(sessionStorage.getItem(OAUTH_REQUEST_STORAGE_KEY)).toBe(
        "req_from_query_42",
      );
    });
    unmount();

    setPageUrl("/oauth/authorize");
    authSession.set({
      kind: "authenticated",
      profile: { id: 1, email: "owner-a@example.test" },
    });

    render(OAuthConsentPage);
    await waitFor(() => {
      expect(api.getOAuthAuthorizeRequest).toHaveBeenCalledWith(
        "req_from_query_42",
      );
    });
  });

  it("shows Sign in to continue with GoogleAuthButton when signed out, keeps saved id, and makes no API calls", async () => {
    setPageUrl("/oauth/authorize?request_id=req_signed_out_1");
    authSession.set({ kind: "signed-out" });

    render(OAuthConsentPage);

    expect(await screen.findByText(/sign in to continue/i)).toBeVisible();
    const googleButton = screen.getByRole("button", {
      name: "Sign in with Google",
    });
    expect(googleButton).toBeEnabled();
    expect(sessionStorage.getItem(OAUTH_REQUEST_STORAGE_KEY)).toBe(
      "req_signed_out_1",
    );
    expect(api.getOAuthAuthorizeRequest).not.toHaveBeenCalled();
    expect(api.decideOAuthAuthorizeRequest).not.toHaveBeenCalled();
    expect(assignMock).not.toHaveBeenCalled();

    await fireEvent.click(googleButton);
    expect(authMocks.beginGoogleSignIn).toHaveBeenCalledWith("");
  });

  it("renders signed-in email, unverified client name, redirect host, loopback warning, scopes, and explicit buttons without auto-approving", async () => {
    render(OAuthConsentPage);

    await waitFor(() => {
      expect(api.getOAuthAuthorizeRequest).toHaveBeenCalledWith("req_valid_1");
    });

    expect(await screen.findByText("owner-a@example.test")).toBeVisible();
    expect(screen.getByText("Codex CLI")).toBeVisible();
    expect(screen.getByText(/unverified/i)).toBeVisible();
    expect(screen.getByText(/127\.0\.0\.1:1455/)).toBeVisible();
    expect(screen.getByText(/loopback|local/i)).toBeVisible();
    expect(screen.getByText(/mcp:read/)).toBeVisible();
    expect(screen.getByText(/mcp:propose/)).toBeVisible();
    expect(screen.getByText(/read|search|due|review/i)).toBeVisible();
    expect(screen.getByText(/propos|draft|pending/i)).toBeVisible();
    expect(screen.getByRole("button", { name: /^approve$/i })).toBeEnabled();
    expect(screen.getByRole("button", { name: /^deny$/i })).toBeEnabled();

    expect(api.decideOAuthAuthorizeRequest).not.toHaveBeenCalled();
    expect(assignMock).not.toHaveBeenCalled();
  });

  it("does not show the loopback warning when redirect_is_loopback is false", async () => {
    api.getOAuthAuthorizeRequest.mockResolvedValueOnce(
      makeDetails({
        redirect_host: "chatgpt.com",
        redirect_is_loopback: false,
      }),
    );

    render(OAuthConsentPage);

    expect(await screen.findByText(/chatgpt\.com/)).toBeVisible();
    expect(screen.queryByText(/loopback/i)).not.toBeInTheDocument();
  });

  it("renders HTML in client_name as plain text, not markup", async () => {
    const xssName = '<img src=x onerror="window.__xss=1"><b>Evil Client</b>';
    api.getOAuthAuthorizeRequest.mockResolvedValueOnce(
      makeDetails({ client_name: xssName }),
    );

    const { container } = render(OAuthConsentPage);

    expect(await screen.findByText(xssName)).toBeVisible();
    expect(container.querySelector("img")).toBeNull();
    expect(container.querySelector("b")).toBeNull();
  });

  it("submits approve decision, disables both buttons while in flight, clears storage, and navigates to API redirect_url", async () => {
    let resolveDecision!: (value: OAuthDecisionResponse) => void;
    api.decideOAuthAuthorizeRequest.mockReturnValueOnce(
      new Promise<OAuthDecisionResponse>((resolve) => {
        resolveDecision = resolve;
      }),
    );

    render(OAuthConsentPage);
    const approveBtn = await screen.findByRole("button", {
      name: /^approve$/i,
    });
    const denyBtn = screen.getByRole("button", { name: /^deny$/i });

    await fireEvent.click(approveBtn);

    expect(api.decideOAuthAuthorizeRequest).toHaveBeenCalledWith(
      "req_valid_1",
      "approve",
    );
    expect(approveBtn).toBeDisabled();
    expect(denyBtn).toBeDisabled();
    expect(assignMock).not.toHaveBeenCalled();

    const targetUrl =
      "http://127.0.0.1:1455/callback?code=elc_approved_1&state=st1";
    resolveDecision({ redirect_url: targetUrl });

    await waitFor(() => {
      expect(assignMock).toHaveBeenCalledWith(targetUrl);
    });
    expect(sessionStorage.getItem(OAUTH_REQUEST_STORAGE_KEY)).toBeNull();
  });

  it("submits deny decision, disables both buttons while in flight, clears storage, and navigates to API redirect_url", async () => {
    let resolveDecision!: (value: OAuthDecisionResponse) => void;
    api.decideOAuthAuthorizeRequest.mockReturnValueOnce(
      new Promise<OAuthDecisionResponse>((resolve) => {
        resolveDecision = resolve;
      }),
    );

    render(OAuthConsentPage);
    const approveBtn = await screen.findByRole("button", {
      name: /^approve$/i,
    });
    const denyBtn = screen.getByRole("button", { name: /^deny$/i });

    await fireEvent.click(denyBtn);

    expect(api.decideOAuthAuthorizeRequest).toHaveBeenCalledWith(
      "req_valid_1",
      "deny",
    );
    expect(approveBtn).toBeDisabled();
    expect(denyBtn).toBeDisabled();

    const targetUrl =
      "http://127.0.0.1:1455/callback?error=access_denied&state=st1";
    resolveDecision({ redirect_url: targetUrl });

    await waitFor(() => {
      expect(assignMock).toHaveBeenCalledWith(targetUrl);
    });
    expect(sessionStorage.getItem(OAUTH_REQUEST_STORAGE_KEY)).toBeNull();
  });

  it("never builds a redirect itself when the decision API call fails", async () => {
    api.decideOAuthAuthorizeRequest.mockRejectedValueOnce(
      new ApiClientError("Service unavailable", "network", true),
    );

    render(OAuthConsentPage);
    await fireEvent.click(
      await screen.findByRole("button", { name: /^approve$/i }),
    );

    expect(await screen.findByRole("alert")).toBeVisible();
    expect(assignMock).not.toHaveBeenCalled();
  });

  it("shows an error and makes no API call or redirect when request_id is missing", async () => {
    setPageUrl("/oauth/authorize");

    render(OAuthConsentPage);

    expect(await screen.findByRole("alert")).toBeVisible();
    expect(api.getOAuthAuthorizeRequest).not.toHaveBeenCalled();
    expect(api.decideOAuthAuthorizeRequest).not.toHaveBeenCalled();
    expect(assignMock).not.toHaveBeenCalled();
    expect(
      screen.queryByRole("button", { name: /^approve$/i }),
    ).not.toBeInTheDocument();
  });

  it("shows an error without Approve/Deny or redirect when GET returns 404 authorize_request_not_found", async () => {
    api.getOAuthAuthorizeRequest.mockRejectedValueOnce(
      new ApiClientError(
        "The authorization request was not found or has expired.",
        "api",
        false,
        404,
        "authorize_request_not_found",
      ),
    );

    render(OAuthConsentPage);

    expect(await screen.findByRole("alert")).toBeVisible();
    expect(
      screen.queryByRole("button", { name: /^approve$/i }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: /^deny$/i }),
    ).not.toBeInTheDocument();
    expect(assignMock).not.toHaveBeenCalled();
  });

  it("shows an error with a retry option when GET fails with a network error", async () => {
    api.getOAuthAuthorizeRequest
      .mockRejectedValueOnce(
        new ApiClientError("Network failure", "network", true),
      )
      .mockResolvedValueOnce(makeDetails());

    render(OAuthConsentPage);

    expect(await screen.findByRole("alert")).toBeVisible();
    const retryBtn = screen.getByRole("button", { name: /retry|try again/i });
    await fireEvent.click(retryBtn);

    expect(await screen.findByText("Codex CLI")).toBeVisible();
    expect(api.getOAuthAuthorizeRequest).toHaveBeenCalledTimes(2);
  });

  it("shows an error, does not navigate, and clears stored id when decision returns 404", async () => {
    api.decideOAuthAuthorizeRequest.mockRejectedValueOnce(
      new ApiClientError(
        "The authorization request was not found or has expired.",
        "api",
        false,
        404,
        "authorize_request_not_found",
      ),
    );

    render(OAuthConsentPage);
    await fireEvent.click(
      await screen.findByRole("button", { name: /^approve$/i }),
    );

    expect(await screen.findByRole("alert")).toBeVisible();
    expect(assignMock).not.toHaveBeenCalled();
    expect(sessionStorage.getItem(OAUTH_REQUEST_STORAGE_KEY)).toBeNull();
  });

  it("clears previous account consent details on sign-out and account switch without writing tokens to storage", async () => {
    render(OAuthConsentPage);
    expect(await screen.findByText("owner-a@example.test")).toBeVisible();
    expect(screen.getByText("Codex CLI")).toBeVisible();

    // Sign out while on the consent page: previous details and actions must disappear.
    authSession.set({ kind: "signed-out" });

    await waitFor(() => {
      expect(
        screen.queryByText("owner-a@example.test"),
      ).not.toBeInTheDocument();
    });
    expect(
      screen.queryByRole("button", { name: /^approve$/i }),
    ).not.toBeInTheDocument();
    expect(screen.getByText(/sign in to continue/i)).toBeVisible();

    // Sign in as a different account: page reloads details for the new account.
    api.getOAuthAuthorizeRequest.mockResolvedValueOnce(
      makeDetails({ client_name: "Codex CLI (Account B)" }),
    );
    authSession.set({
      kind: "authenticated",
      profile: { id: 2, email: "owner-b@example.test" },
    });

    expect(await screen.findByText("owner-b@example.test")).toBeVisible();
    expect(screen.getByText("Codex CLI (Account B)")).toBeVisible();
    expect(screen.queryByText("owner-a@example.test")).not.toBeInTheDocument();

    // No tokens are written to browser storage by the consent page.
    for (const storage of [localStorage, sessionStorage]) {
      for (let i = 0; i < storage.length; i++) {
        const key = storage.key(i)!;
        const val = storage.getItem(key) ?? "";
        expect(val).not.toMatch(/\b(ela_|elr_|elo_|elx_|elc_)/);
      }
    }
  });

  it("clears saved request_id and shows invalid error when query has an invalid request_id", async () => {
    sessionStorage.setItem(OAUTH_REQUEST_STORAGE_KEY, "req_older_valid");
    setPageUrl("/oauth/authorize?request_id=bad!id");

    render(OAuthConsentPage);

    expect(await screen.findByRole("alert")).toHaveTextContent(
      /missing or invalid/i,
    );
    expect(sessionStorage.getItem(OAUTH_REQUEST_STORAGE_KEY)).toBeNull();
    expect(api.getOAuthAuthorizeRequest).not.toHaveBeenCalled();
  });

  it("clears saved request_id and shows invalid error when query has an empty request_id", async () => {
    sessionStorage.setItem(OAUTH_REQUEST_STORAGE_KEY, "req_older_valid");
    setPageUrl("/oauth/authorize?request_id=");

    render(OAuthConsentPage);

    expect(await screen.findByRole("alert")).toHaveTextContent(
      /missing or invalid/i,
    );
    expect(sessionStorage.getItem(OAUTH_REQUEST_STORAGE_KEY)).toBeNull();
    expect(api.getOAuthAuthorizeRequest).not.toHaveBeenCalled();
  });

  it("shows an offline message instead of preparing state when authOffline is true", async () => {
    authSession.set({ kind: "initializing" });
    authOffline.set(true);

    render(OAuthConsentPage);

    expect(await screen.findByRole("alert")).toHaveTextContent(/offline/i);
    expect(
      screen.queryByText(/preparing authorization request/i),
    ).not.toBeInTheDocument();
  });

  it("clears saved request_id on in-app navigation away, but keeps it on full unload or same-route navigation", async () => {
    render(OAuthConsentPage);
    await waitFor(() => {
      expect(sessionStorage.getItem(OAUTH_REQUEST_STORAGE_KEY)).toBe(
        "req_valid_1",
      );
    });
    expect(navigationMocks.beforeNavigateCallbacks).toHaveLength(1);
    const handler = navigationMocks.beforeNavigateCallbacks[0];

    // Full unload (e.g., reload or Google OIDC redirect) keeps saved id.
    handler({ willUnload: true, to: null });
    expect(sessionStorage.getItem(OAUTH_REQUEST_STORAGE_KEY)).toBe(
      "req_valid_1",
    );

    // Navigation to the consent route itself keeps saved id.
    handler({
      willUnload: false,
      to: { url: new URL("https://example.test/oauth/authorize") },
    });
    expect(sessionStorage.getItem(OAUTH_REQUEST_STORAGE_KEY)).toBe(
      "req_valid_1",
    );

    // In-app navigation away clears saved id.
    handler({
      willUnload: false,
      to: { url: new URL("https://example.test/") },
    });
    expect(sessionStorage.getItem(OAUTH_REQUEST_STORAGE_KEY)).toBeNull();
  });
});
