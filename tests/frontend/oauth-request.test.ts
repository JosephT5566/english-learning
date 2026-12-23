import { describe, expect, it } from "vitest";
import { isSafeOAuthRedirectUrl } from "$lib/oauth/request";

describe("isSafeOAuthRedirectUrl", () => {
  it("accepts absolute https URLs with a hostname and loopback http URLs", () => {
    const accepted = [
      "https://chatgpt.com/connector/oauth_callback?code=elc_123&state=abc",
      "https://example.com:8443/callback",
      "https://sub.example.test/cb?email=user@example.test",
      "http://localhost/callback?code=elc_123",
      "http://localhost:1455/callback?code=elc_123&state=s1",
      "http://127.0.0.1/callback",
      "http://127.0.0.1:1455/callback?error=access_denied",
      "http://[::1]/callback",
      "http://[::1]:1455/callback?code=elc_123",
    ];

    for (const url of accepted) {
      expect(isSafeOAuthRedirectUrl(url), `expected accepted: ${url}`).toBe(
        true,
      );
    }
  });

  it("rejects non-loopback http, credentials, fragments, malformed schemes, relative URLs, missing hosts, and whitespace", () => {
    const rejected = [
      "",
      "http://example.com/callback",
      "http://127.0.0.2:1455/callback",
      "http://localhost.evil.test/callback",
      "http://[::2]:1455/callback",
      "https://user:pass@example.com/callback",
      "https://user@example.com/callback",
      "http://user@localhost:1455/callback",
      "https://example.com/callback#fragment",
      "https://example.com/callback#",
      "http://127.0.0.1:1455/callback#frag",
      "http:evil",
      "https:example.com/callback",
      "javascript:alert(1)",
      "data:text/html,<script>alert(1)</script>",
      "ftp://example.com/callback",
      "//example.com/callback",
      "/oauth/callback",
      "callback?code=123",
      "https://",
      "http://",
      "https:///callback",
      "http:///callback",
      " https://example.com/callback",
      "https://example.com/callback ",
      "\thttp://127.0.0.1:1455/callback",
      "http://127.0.0.1:1455/callback\n",
      "HTTPS://example.com/callback",
    ];

    for (const url of rejected) {
      expect(isSafeOAuthRedirectUrl(url), `expected rejected: ${url}`).toBe(
        false,
      );
    }
  });
});
