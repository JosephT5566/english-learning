import { beforeEach, expect, it, vi } from "vitest";
import { get } from "svelte/store";
import { handleGoogleCallback } from "$lib/auth";
import { authNotice } from "$lib/stores/auth";

vi.mock("$app/environment", () => ({ browser: true }));
vi.mock("$env/static/public", () => ({
  PUBLIC_GOOGLE_AUTH_CLIENT_ID: "test-client",
  PUBLIC_EMAIL_WHITE_LIST: "learner@example.test",
}));
vi.mock("$env/dynamic/public", () => ({
  env: { PUBLIC_API_BASE_URL: "https://api.example.test" },
}));

const key = "el_google_oidc_v1";
const credential = (nonce = "stored-nonce") =>
  `e30.${btoa(JSON.stringify({ email: "learner@example.test", nonce })).replace(/=+$/, "")}.synthetic`;

beforeEach(() => {
  authNotice.set(null);
  sessionStorage.clear();
  localStorage.clear();
});

it.each([
  ["error=access_denied&state=stored-state", "cancelled"],
  ["error=server_error&state=stored-state&error_description=ignored", "error"],
  ["error=access_denied&state=wrong", "error"],
  ["id_token=bad&state=stored-state", "error"],
  ["state=stored-state", "error"],
  [`id_token=${credential()}&state=wrong`, "error"],
  [`id_token=${credential("wrong")}&state=stored-state`, "error"],
  [`id_token=${credential()}`, "error"],
])("consumes invalid or cancelled callbacks (%s)", async (fragment, kind) => {
  sessionStorage.setItem(
    key,
    JSON.stringify({ state: "stored-state", nonce: "stored-nonce" }),
  );
  history.replaceState(null, "", "/?keep=1#" + fragment);
  const fetchMock = vi.spyOn(globalThis, "fetch");
  try {
    await handleGoogleCallback();
    expect(location.hash).toBe("");
    expect(location.search).toBe("?keep=1");
    expect(sessionStorage.getItem(key)).toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
    expect(get(authNotice)).toEqual({ kind });
  } finally {
    fetchMock.mockRestore();
  }
});
