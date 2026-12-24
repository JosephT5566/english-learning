import { expect, test } from "@playwright/test";
import { seedSignedIn } from "./auth-fixture";

test.describe("Connected MCP clients management", () => {
  test("signed-in user navigates via Account menu, views grants with safe HTML escaping, and revokes a grant", async ({
    page,
  }) => {
    await seedSignedIn(page, "oauth-clients-manage");

    const codexGrantId = "11111111-1111-4111-8111-111111111111";
    const grokGrantId = "22222222-2222-4222-8222-222222222222";
    const htmlClientName = '<img src=x onerror="window.__xss=1">Grok Bot';

    let revokeAuthHeader: string | undefined;
    let revokedGrantId: string | undefined;

    await page.route("**/v1/oauth/grants", async (route) => {
      if (route.request().method() !== "GET") {
        await route.fallback();
        return;
      }
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          grants: [
            {
              id: codexGrantId,
              client_id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
              client_name: "Codex CLI",
              scopes: ["mcp:read", "mcp:propose"],
              created_at: "2026-12-20T10:00:00Z",
              last_refreshed_at: "2026-12-23T12:00:00Z",
              idle_expires_at: "2027-01-22T12:00:00Z",
              absolute_expires_at: "2027-03-20T10:00:00Z",
              status: "active",
            },
            {
              id: grokGrantId,
              client_id: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
              client_name: htmlClientName,
              scopes: ["mcp:read", "mcp:propose"],
              created_at: "2026-12-19T10:00:00Z",
              last_refreshed_at: "2026-12-22T12:00:00Z",
              idle_expires_at: "2027-01-21T12:00:00Z",
              absolute_expires_at: "2027-03-19T10:00:00Z",
              status: "active",
            },
          ],
        }),
      });
    });

    await page.route("**/v1/oauth/grants/*/revoke", async (route) => {
      revokeAuthHeader = route.request().headers()["authorization"];
      const match = route
        .request()
        .url()
        .match(/\/v1\/oauth\/grants\/([^/]+)\/revoke$/);
      revokedGrantId = match?.[1];
      await route.fulfill({ status: 204 });
    });

    await page.goto("./");
    await page.getByRole("button", { name: /account menu/i }).click();
    await page.getByText("Connected MCP clients").click();

    await expect(page).toHaveURL(/\/oauth\/clients$/);
    await expect(page.getByText("Codex CLI")).toBeVisible();
    await expect(page.getByText(htmlClientName)).toBeVisible();
    await expect(page.locator("main img")).toHaveCount(0);
    await expect(page.getByText(/mcp:read/).first()).toBeVisible();
    await expect(page.getByText(/mcp:propose/).first()).toBeVisible();

    const xssTriggered = await page.evaluate(
      () => (window as unknown as { __xss?: unknown }).__xss,
    );
    expect(xssTriggered).toBeUndefined();

    await page
      .getByRole("button", { name: /^revoke$/i })
      .first()
      .click();

    await expect(page.getByText("Codex CLI")).toHaveCount(0);
    expect(revokedGrantId).toBe(codexGrantId);
    expect(revokeAuthHeader).toMatch(/^Bearer ela_/);
  });

  test("shows empty state when the user has no connected MCP clients", async ({
    page,
  }) => {
    await seedSignedIn(page, "oauth-clients-empty");

    await page.route("**/v1/oauth/grants", async (route) => {
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ grants: [] }),
      });
    });

    await page.goto("./oauth/clients");

    await expect(page.getByText(/no connected mcp clients yet/i)).toBeVisible();
  });

  test("shows unavailable message when OAuth grants endpoint returns 404", async ({
    page,
  }) => {
    await seedSignedIn(page, "oauth-clients-404");

    await page.route("**/v1/oauth/grants", async (route) => {
      await route.fulfill({
        status: 404,
        contentType: "application/json",
        body: JSON.stringify({
          error: {
            code: "endpoint_not_found",
            message: "The requested endpoint was not found.",
            retryable: false,
            request_id: "req-404",
          },
        }),
      });
    });

    await page.goto("./oauth/clients");

    await expect(page.getByText(/unavailable/i)).toBeVisible();
  });

  test("signed-out visit to /oauth/clients is redirected to home", async ({
    page,
  }) => {
    await page.goto("./oauth/clients");

    await expect(page).not.toHaveURL(/\/oauth\/clients/);
    await expect(
      page.getByRole("heading", { name: /welcome to your daily practice/i }),
    ).toBeVisible();
  });
});
