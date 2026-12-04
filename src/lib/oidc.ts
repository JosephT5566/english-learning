type OidcAttempt = { state: string; nonce: string };

function randomValue(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join(
    "",
  );
}

export function createOidcAttempt(): OidcAttempt {
  return { state: randomValue(), nonce: randomValue() };
}

export function buildGoogleAuthorizeUrl({
  origin,
  base,
  clientId,
  attempt,
}: {
  origin: string;
  base: string;
  clientId: string;
  attempt: OidcAttempt;
}): URL {
  const url = new URL("https://accounts.google.com/o/oauth2/v2/auth");
  url.search = new URLSearchParams({
    client_id: clientId,
    redirect_uri: `${origin}${base}/`,
    response_type: "id_token",
    scope: "openid email profile",
    prompt: "select_account",
    ...attempt,
  }).toString();
  return url;
}

export function parseOidcFragment(hash: string): URLSearchParams | null {
  const params = new URLSearchParams(hash.slice(1));
  return ["id_token", "state", "error", "error_description"].some((key) =>
    params.has(key),
  )
    ? params
    : null;
}

function decodeJwtObject(segment: string) {
  const bytes = Uint8Array.from(
    atob(segment.replace(/-/g, "+").replace(/_/g, "/")),
    (char) => char.charCodeAt(0),
  );
  const value: unknown = JSON.parse(
    new TextDecoder("utf-8", { fatal: true }).decode(bytes),
  );
  if (typeof value === "object" && value !== null && !Array.isArray(value))
    return value;
}

// These claims are unverified. The API validates the credential's signature and identity.
export function credentialClaim(
  credential: string,
  claim: "email" | "nonce",
): string | undefined {
  try {
    const parts = credential.split(".");
    if (parts.length !== 3 || !parts.every((part) => /^[\w-]+$/.test(part)))
      return;
    if (!decodeJwtObject(parts[0])) return;
    const value = decodeJwtObject(parts[1]);
    if (!value) return;
    const entry: unknown = Object.getOwnPropertyDescriptor(value, claim)?.value;
    if (typeof entry === "string") return entry;
  } catch {
    // Invalid claims are treated as missing.
  }
}

export function validateOidcCallback(
  params: URLSearchParams,
  storedAttempt: string | null,
) {
  try {
    const attempt: unknown = JSON.parse(storedAttempt ?? "null");
    if (
      typeof attempt === "object" &&
      attempt !== null &&
      "state" in attempt &&
      typeof attempt.state === "string" &&
      attempt.state &&
      "nonce" in attempt &&
      typeof attempt.nonce === "string" &&
      attempt.nonce &&
      params.getAll("state").length === 1 &&
      params.get("state") === attempt.state
    ) {
      if (params.has("error")) {
        if (
          !params.has("id_token") &&
          params.getAll("error").length === 1 &&
          params.get("error") === "access_denied"
        )
          return { kind: "cancelled" } as const;
      } else {
        const credential = params.get("id_token");
        if (
          credential &&
          params.getAll("id_token").length === 1 &&
          credentialClaim(credential, "nonce") === attempt.nonce
        )
          return { kind: "credential", credential } as const;
      }
    }
  } catch {
    // Invalid persisted attempts cannot authenticate a callback.
  }
  return { kind: "error" } as const;
}
