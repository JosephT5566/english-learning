import { expect, test } from "@playwright/test";
import { seedSignedIn } from "./auth-fixture";

const OAUTH_REQUEST_STORAGE_KEY = "el_oauth_request_v1";

test.describe("OAuth consent flow", () => {
  test("signed-out visit stays on /oauth/authorize, saves request_id, and shows sign-in", async ({
    page,
  }) => {
    const requestId = "opaque_req_signed_out_1";
    let oauthApiCalled = false;
    await page.route("**/v1/oauth/**", async (route) => {
      oauthApiCalled = true;
      await route.abort();
    });

    await page.goto(`./oauth/authorize?request_id=${requestId}`);

    await expect(page).toHaveURL(
      new RegExp(`/oauth/authorize\\?request_id=${requestId}$`),
    );
    await expect(page.getByText(/sign in to continue/i)).toBeVisible();
    await expect(
      page.getByRole("button", { name: "Sign in with Google" }),
    ).toBeVisible();
    expect(oauthApiCalled).toBe(false);

    const savedId = await page.evaluate(
      (key) => sessionStorage.getItem(key),
      OAUTH_REQUEST_STORAGE_KEY,
    );
    expect(savedId).toBe(requestId);
  });

  test("signed-in approve flow shows consent details, submits decision, clears storage, and redirects to API URL", async ({
    page,
  }) => {
    const requestId = "opaque_req_approve_1";
    const expectedRedirectUrl =
      "http://127.0.0.1:1455/callback?code=elc_mock_123&state=state_ok";
    const session = await seedSignedIn(page, "oauth-approve");

    let postedBody: unknown = null;
    await page.route(
      `**/v1/oauth/authorize-requests/${requestId}`,
      async (route) => {
        if (route.request().method() !== "GET") {
          await route.fallback();
          return;
        }
        await route.fulfill({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify({
            client_name: "Codex CLI",
            redirect_host: "127.0.0.1:1455",
            redirect_is_loopback: true,
            scopes: ["mcp:read", "mcp:propose"],
            expires_at: "2026-12-23T14:00:00Z",
          }),
        });
      },
    );
    await page.route(
      `**/v1/oauth/authorize-requests/${requestId}/decision`,
      async (route) => {
        postedBody = route.request().postDataJSON();
        await route.fulfill({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify({ redirect_url: expectedRedirectUrl }),
        });
      },
    );
    await page.route("http://127.0.0.1:1455/**", async (route) => {
      await route.fulfill({
        status: 200,
        contentType: "text/html",
        body: "<!doctype html><title>Callback Stub</title><p>OAuth callback received</p>",
      });
    });

    await page.goto(`./oauth/authorize?request_id=${requestId}`);

    await expect(page.getByText(session.profile.email)).toBeVisible();
    await expect(page.getByText("Codex CLI")).toBeVisible();
    await expect(page.getByText(/unverified/i)).toBeVisible();
    await expect(page.getByText(/127\.0\.0\.1:1455/)).toBeVisible();
    await expect(page.getByText(/mcp:read/)).toBeVisible();
    await expect(page.getByText(/mcp:propose/)).toBeVisible();

    await page.getByRole("button", { name: /^approve$/i }).click();

    await expect(page).toHaveURL(expectedRedirectUrl);
    expect(postedBody).toEqual({ decision: "approve" });
  });

  test("signed-in deny flow submits deny and redirects to API error=access_denied URL", async ({
    page,
  }) => {
    const requestId = "opaque_req_deny_1";
    const expectedRedirectUrl =
      "http://127.0.0.1:1455/callback?error=access_denied&state=state_deny";
    await seedSignedIn(page, "oauth-deny");

    let postedBody: unknown = null;
    await page.route(
      `**/v1/oauth/authorize-requests/${requestId}`,
      async (route) => {
        await route.fulfill({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify({
            client_name: "Codex CLI",
            redirect_host: "127.0.0.1:1455",
            redirect_is_loopback: true,
            scopes: ["mcp:read"],
            expires_at: "2026-12-23T14:00:00Z",
          }),
        });
      },
    );
    await page.route(
      `**/v1/oauth/authorize-requests/${requestId}/decision`,
      async (route) => {
        postedBody = route.request().postDataJSON();
        await route.fulfill({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify({ redirect_url: expectedRedirectUrl }),
        });
      },
    );
    await page.route("http://127.0.0.1:1455/**", async (route) => {
      await route.fulfill({
        status: 200,
        contentType: "text/html",
        body: "<!doctype html><title>Denied Stub</title><p>Access denied</p>",
      });
    });

    await page.goto(`./oauth/authorize?request_id=${requestId}`);
    await page.getByRole("button", { name: /^deny$/i }).click();

    await expect(page).toHaveURL(expectedRedirectUrl);
    expect(postedBody).toEqual({ decision: "deny" });
  });

  test("expired request (GET 404) shows error and does not redirect", async ({
    page,
  }) => {
    const requestId = "opaque_req_expired_1";
    await seedSignedIn(page, "oauth-expired");

    await page.route(
      `**/v1/oauth/authorize-requests/${requestId}`,
      async (route) => {
        await route.fulfill({
          status: 404,
          contentType: "application/json",
          body: JSON.stringify({
            error: {
              code: "authorize_request_not_found",
              message:
                "The authorization request was not found or has expired.",
              retryable: false,
              request_id: "req-404",
            },
          }),
        });
      },
    );

    await page.goto(`./oauth/authorize?request_id=${requestId}`);

    await expect(page.getByRole("alert")).toBeVisible();
    await expect(page.getByRole("button", { name: /^approve$/i })).toHaveCount(
      0,
    );
    await expect(page.getByRole("button", { name: /^deny$/i })).toHaveCount(0);
    await expect(page).toHaveURL(
      new RegExp(`/oauth/authorize\\?request_id=${requestId}$`),
    );
  });

  test("request_id survives sign-in handoff through the home route", async ({
    page,
  }) => {
    const requestId = "opaque_req_handoff_1";

    await page.route(
      `**/v1/oauth/authorize-requests/${requestId}`,
      async (route) => {
        await route.fulfill({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify({
            client_name: "Codex CLI",
            redirect_host: "127.0.0.1:1455",
            redirect_is_loopback: true,
            scopes: ["mcp:read"],
            expires_at: "2026-12-23T14:00:00Z",
          }),
        });
      },
    );

    // 1. Visit consent signed out so request_id is stored in sessionStorage.
    await page.goto(`./oauth/authorize?request_id=${requestId}`);
    await expect(page.getByText(/sign in to continue/i)).toBeVisible();

    // 2. Seed a signed-in session and land on ./ (home), simulating Google OIDC return.
    await seedSignedIn(page, "oauth-handoff");
    await page.goto("./");

    // 3. Home restore navigates back to /oauth/authorize and loads the saved request_id.
    await expect(page).toHaveURL(/\/oauth\/authorize$/);
    await expect(page.getByText("Codex CLI")).toBeVisible();
  });

  test("clicking Home from consent clears saved request_id and stays on home without bouncing back", async ({
    page,
  }) => {
    const requestId = "opaque_req_leave_home_1";
    await seedSignedIn(page, "oauth-leave-home");

    await page.route(
      `**/v1/oauth/authorize-requests/${requestId}`,
      async (route) => {
        await route.fulfill({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify({
            client_name: "Codex CLI",
            redirect_host: "127.0.0.1:1455",
            redirect_is_loopback: true,
            scopes: ["mcp:read"],
            expires_at: "2026-12-23T14:00:00Z",
          }),
        });
      },
    );

    await page.goto(`./oauth/authorize?request_id=${requestId}`);
    await expect(page.getByText("Codex CLI")).toBeVisible();

    await page.getByRole("link", { name: "Home" }).click();

    await expect(
      page.getByRole("heading", { name: /welcome to your daily practice/i }),
    ).toBeVisible();
    await expect(page).not.toHaveURL(/\/oauth\/authorize/);

    const savedId = await page.evaluate(
      (key) => sessionStorage.getItem(key),
      OAUTH_REQUEST_STORAGE_KEY,
    );
    expect(savedId).toBeNull();
  });

  test("renders HTML in client_name as plain text", async ({ page }) => {
    const requestId = "opaque_req_xss_1";
    const maliciousName =
      '<img src=x onerror="window.__xss=1"><b>Untrusted Client</b>';
    await seedSignedIn(page, "oauth-xss");

    await page.route(
      `**/v1/oauth/authorize-requests/${requestId}`,
      async (route) => {
        await route.fulfill({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify({
            client_name: maliciousName,
            redirect_host: "127.0.0.1:1455",
            redirect_is_loopback: true,
            scopes: ["mcp:read"],
            expires_at: "2026-12-23T14:00:00Z",
          }),
        });
      },
    );

    await page.goto(`./oauth/authorize?request_id=${requestId}`);

    await expect(page.getByText(maliciousName)).toBeVisible();
    await expect(page.locator("main img")).toHaveCount(0);
    await expect(page.locator("main b")).toHaveCount(0);
    const xssTriggered = await page.evaluate(
      () => (window as unknown as { __xss?: unknown }).__xss,
    );
    expect(xssTriggered).toBeUndefined();
  });
});
