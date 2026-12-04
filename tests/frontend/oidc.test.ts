import { expect, it } from "vitest";
import { buildGoogleAuthorizeUrl, createOidcAttempt } from "$lib/oidc";

it.each([
  [
    "https://josepht5566.github.io",
    "/english-learning",
    "https://josepht5566.github.io/english-learning/",
  ],
  ["http://localhost:5173", "", "http://localhost:5173/"],
])("builds the Google authorize URL for %s%s", (origin, base, redirectUri) => {
  const attempt = createOidcAttempt();
  const nextAttempt = createOidcAttempt();
  expect(attempt.state).toMatch(/^[a-f0-9]{64}$/);
  expect(attempt.nonce).toMatch(/^[a-f0-9]{64}$/);
  expect(
    new Set([
      attempt.state,
      attempt.nonce,
      nextAttempt.state,
      nextAttempt.nonce,
    ]).size,
  ).toBe(4);
  const url = buildGoogleAuthorizeUrl({
    origin,
    base,
    clientId: "test-client",
    attempt,
  });
  expect(url.origin + url.pathname).toBe(
    "https://accounts.google.com/o/oauth2/v2/auth",
  );
  expect(Object.fromEntries(url.searchParams)).toEqual({
    client_id: "test-client",
    redirect_uri: redirectUri,
    response_type: "id_token",
    scope: "openid email profile",
    prompt: "select_account",
    ...attempt,
  });
});
