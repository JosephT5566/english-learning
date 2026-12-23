export const OAUTH_REQUEST_STORAGE_KEY = "el_oauth_request_v1";

const REQUEST_ID_PATTERN = /^[A-Za-z0-9_-]{1,256}$/;

export function isValidOAuthRequestId(
  value: string | null | undefined,
): value is string {
  return typeof value === "string" && REQUEST_ID_PATTERN.test(value);
}

export function readSavedOAuthRequestId(): string | null {
  try {
    const value = sessionStorage.getItem(OAUTH_REQUEST_STORAGE_KEY);
    return isValidOAuthRequestId(value) ? value : null;
  } catch {
    return null;
  }
}

export function saveOAuthRequestId(requestId: string): void {
  if (!isValidOAuthRequestId(requestId)) return;
  try {
    sessionStorage.setItem(OAUTH_REQUEST_STORAGE_KEY, requestId);
  } catch {
    // Ignore storage failures in restricted browser environments.
  }
}

export function clearSavedOAuthRequestId(): void {
  try {
    sessionStorage.removeItem(OAUTH_REQUEST_STORAGE_KEY);
  } catch {
    // Ignore storage failures in restricted browser environments.
  }
}

const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);

export function isSafeOAuthRedirectUrl(value: string): boolean {
  if (
    typeof value !== "string" ||
    value.length === 0 ||
    value !== value.trim()
  ) {
    return false;
  }
  if (!value.startsWith("http://") && !value.startsWith("https://")) {
    return false;
  }
  if (value.includes("#")) {
    return false;
  }
  const afterScheme = value.slice(value.indexOf("://") + 3);
  if (!afterScheme || afterScheme.startsWith("/")) {
    return false;
  }
  try {
    const parsed = new URL(value);
    if (parsed.username || parsed.password || parsed.hash || !parsed.hostname) {
      return false;
    }
    if (parsed.protocol === "https:") {
      return true;
    }
    if (parsed.protocol === "http:") {
      return LOOPBACK_HOSTS.has(parsed.hostname);
    }
    return false;
  } catch {
    return false;
  }
}
