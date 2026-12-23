"""Pure-function unit tests for OAuth 2.1 core rules (PR B TDD RED)."""

from hashlib import sha256

import pytest

from app.oauth_core import (
    ACCESS_TOKEN_PREFIX,
    AUTH_CODE_PREFIX,
    DEFAULT_SCOPES,
    REFRESH_TOKEN_PREFIX,
    SUPPORTED_SCOPES,
    generate_oauth_token,
    hash_oauth_token,
    is_loopback_redirect_uri,
    is_valid_code_challenge,
    is_valid_code_verifier,
    matches_registered_redirect_uri,
    narrow_scopes,
    parse_scopes,
    validate_dcr_request,
    validate_redirect_uri,
    verify_pkce_s256,
)

# RFC 7636 Appendix B test vector.
RFC7636_VERIFIER = "dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk"
RFC7636_CHALLENGE = "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM"


def test_oauth_constants() -> None:
    assert ACCESS_TOKEN_PREFIX == "elo_"
    assert REFRESH_TOKEN_PREFIX == "elx_"
    assert AUTH_CODE_PREFIX == "elc_"
    assert SUPPORTED_SCOPES == frozenset({"mcp:read", "mcp:propose"})
    assert DEFAULT_SCOPES == ("mcp:read", "mcp:propose")


def test_pkce_s256_rfc7636_appendix_b_vector() -> None:
    assert is_valid_code_verifier(RFC7636_VERIFIER) is True
    assert is_valid_code_challenge(RFC7636_CHALLENGE) is True
    assert verify_pkce_s256(RFC7636_VERIFIER, RFC7636_CHALLENGE) is True


def test_pkce_s256_rejects_wrong_verifier_and_plain_method() -> None:
    wrong_verifier = "a" * 43
    assert verify_pkce_s256(wrong_verifier, RFC7636_CHALLENGE) is False
    # Plain challenge (verifier == challenge) must never verify as S256.
    assert verify_pkce_s256(RFC7636_VERIFIER, RFC7636_VERIFIER) is False


@pytest.mark.parametrize(
    "verifier",
    [
        "",
        "a" * 42,
        "a" * 129,
        "invalid space " + "a" * 35,
        "invalid+char" + "a" * 35,
        "invalid/char" + "a" * 35,
        "invalid=pad" + "a" * 35,
    ],
)
def test_pkce_verifier_rejects_invalid_length_or_characters(verifier: str) -> None:
    assert is_valid_code_verifier(verifier) is False
    assert verify_pkce_s256(verifier, RFC7636_CHALLENGE) is False


@pytest.mark.parametrize(
    "challenge",
    [
        "",
        "short",
        "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM=",
        "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw+cM",
        "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw/cM",
        "a" * 42,
        "a" * 44,
    ],
)
def test_pkce_challenge_rejects_non_base64url_sha256_digest(challenge: str) -> None:
    assert is_valid_code_challenge(challenge) is False


@pytest.mark.parametrize(
    ("uri", "expected_loopback"),
    [
        ("https://client.example.test/callback", False),
        ("https://client.example.test:8443/oauth/cb?mode=code", False),
        ("http://localhost/callback", True),
        ("http://localhost:8080/callback", True),
        ("http://127.0.0.1/callback", True),
        ("http://127.0.0.1:53682/oauth/callback", True),
        ("http://[::1]/callback", True),
        ("http://[::1]:9000/callback", True),
    ],
)
def test_validate_redirect_uri_accepts_https_and_loopback_http(
    uri: str, expected_loopback: bool
) -> None:
    assert validate_redirect_uri(uri) == uri
    assert is_loopback_redirect_uri(uri) is expected_loopback


@pytest.mark.parametrize(
    "uri",
    [
        "",
        "   ",
        "http://client.example.test/callback",
        "http://localhost.evil.test/callback",
        "http://127.0.0.2:8080/callback",
        "http://0.0.0.0:8080/callback",
        "javascript:alert(1)",
        "myapp://callback",
        "data:text/html,<h1>hi</h1>",
        "ftp://client.example.test/callback",
        "https://client.example.test/callback#fragment",
        "http://localhost:8080/callback#fragment",
        "https://user:pass@client.example.test/callback",
        "http://user@localhost:8080/callback",
        "https:///callback",
        "https://",
        "https://client.example.test/" + ("a" * 2040),
        "https://client.example.test\\@evil.test/callback",
        "https://client.example.test/callback\\path",
        "https://client.example.test/callback\x00",
        "https://client.example.test/callback\x1f",
        "https://client.example.test/callback\x7f",
        "https://client.example.test/callback\r\n",
    ],
)
def test_validate_redirect_uri_rejects_disallowed_uris(uri: str) -> None:
    with pytest.raises(ValueError):
        validate_redirect_uri(uri)


def test_matches_registered_redirect_uri_exact_and_loopback_port_rules() -> None:
    registered = [
        "https://client.example.test/callback",
        "https://client.example.test:8443/alt",
        "http://localhost:8080/cb",
        "http://127.0.0.1:9000/cb?x=1",
        "http://[::1]:7000/cb",
    ]

    # Exact matches for HTTPS.
    assert matches_registered_redirect_uri(
        "https://client.example.test/callback", registered
    )
    assert matches_registered_redirect_uri(
        "https://client.example.test:8443/alt", registered
    )
    # Non-loopback HTTPS must match port, path, and query exactly.
    assert not matches_registered_redirect_uri(
        "https://client.example.test:8443/callback", registered
    )
    assert not matches_registered_redirect_uri(
        "https://client.example.test/alt", registered
    )
    assert not matches_registered_redirect_uri(
        "https://client.example.test/callback?extra=1", registered
    )

    # Loopback HTTP allows a different port when scheme, host, path, and query match.
    assert matches_registered_redirect_uri("http://localhost:54321/cb", registered)
    assert matches_registered_redirect_uri("http://localhost/cb", registered)
    assert matches_registered_redirect_uri("http://127.0.0.1:54321/cb?x=1", registered)
    assert matches_registered_redirect_uri("http://[::1]:54321/cb", registered)

    # Loopback hosts are distinct (localhost != 127.0.0.1 != [::1]).
    assert not matches_registered_redirect_uri(
        "http://127.0.0.1:8080/cb", ["http://localhost:8080/cb"]
    )
    assert not matches_registered_redirect_uri(
        "http://localhost:9000/cb?x=1", ["http://127.0.0.1:9000/cb?x=1"]
    )
    assert not matches_registered_redirect_uri(
        "http://[::1]:8080/cb", ["http://localhost:8080/cb"]
    )

    # Loopback path and query must still match.
    assert not matches_registered_redirect_uri(
        "http://localhost:54321/other", registered
    )
    assert not matches_registered_redirect_uri(
        "http://127.0.0.1:54321/cb?x=2", registered
    )

    # Loopback HTTPS does not get port-agnostic matching.
    assert not matches_registered_redirect_uri(
        "https://localhost:54321/cb", ["https://localhost:8080/cb"]
    )
    assert not matches_registered_redirect_uri(
        "https://localhost:8080/cb", ["http://localhost:8080/cb"]
    )


def test_parse_scopes_defaults_deduplicates_and_rejects_unknown() -> None:
    assert parse_scopes(None) == ("mcp:read", "mcp:propose")
    assert parse_scopes("mcp:read") == ("mcp:read",)
    assert parse_scopes("mcp:propose") == ("mcp:propose",)
    assert set(parse_scopes("mcp:propose mcp:read")) == {"mcp:read", "mcp:propose"}
    assert parse_scopes("mcp:read mcp:read") == ("mcp:read",)

    for invalid in ("", "   ", "mcp:admin", "mcp:read mcp:write", "openid"):
        with pytest.raises(ValueError):
            parse_scopes(invalid)


def test_narrow_scopes_allows_equal_or_subset_and_rejects_widening() -> None:
    both = ("mcp:read", "mcp:propose")
    assert narrow_scopes(both, None) == both
    assert narrow_scopes(both, "mcp:read") == ("mcp:read",)
    assert narrow_scopes(both, "mcp:propose") == ("mcp:propose",)
    assert set(narrow_scopes(both, "mcp:propose mcp:read")) == {
        "mcp:read",
        "mcp:propose",
    }

    with pytest.raises(ValueError):
        narrow_scopes(("mcp:read",), "mcp:read mcp:propose")
    with pytest.raises(ValueError):
        narrow_scopes(("mcp:read",), "mcp:propose")
    with pytest.raises(ValueError):
        narrow_scopes(both, "mcp:unknown")


def test_token_generation_and_hashing() -> None:
    for prefix in (ACCESS_TOKEN_PREFIX, REFRESH_TOKEN_PREFIX, AUTH_CODE_PREFIX, ""):
        first = generate_oauth_token(prefix)
        second = generate_oauth_token(prefix)
        assert first.startswith(prefix)
        assert second.startswith(prefix)
        assert first != second
        assert len(first) >= len(prefix) + 32
        digest = hash_oauth_token(first)
        assert isinstance(digest, bytes)
        assert len(digest) == 32
        assert digest == sha256(first.encode("utf-8")).digest()


def test_validate_dcr_request_accepts_public_and_confidential_clients() -> None:
    public_client = validate_dcr_request(
        {"redirect_uris": ["http://127.0.0.1:8080/cb"]}
    )
    assert public_client.redirect_uris == ("http://127.0.0.1:8080/cb",)
    assert public_client.token_endpoint_auth_method == "none"
    assert public_client.client_name is None

    max_uris = [f"https://client.example.test/cb/{i}" for i in range(5)]
    confidential = validate_dcr_request(
        {
            "redirect_uris": max_uris,
            "token_endpoint_auth_method": "client_secret_post",
            "client_name": "x" * 100,
        }
    )
    assert confidential.redirect_uris == tuple(max_uris)
    assert confidential.token_endpoint_auth_method == "client_secret_post"
    assert confidential.client_name == "x" * 100


@pytest.mark.parametrize(
    "payload",
    [
        {},
        {"redirect_uris": []},
        {"redirect_uris": "https://client.example.test/cb"},
        {"redirect_uris": [f"https://client.example.test/cb/{i}" for i in range(6)]},
        {"redirect_uris": ["http://client.example.test/cb"]},
        {"redirect_uris": ["javascript:alert(1)"]},
        {
            "redirect_uris": ["https://client.example.test/cb"],
            "token_endpoint_auth_method": "client_secret_basic",
        },
        {
            "redirect_uris": ["https://client.example.test/cb"],
            "client_name": "x" * 101,
        },
        {
            "redirect_uris": ["https://client.example.test/cb"],
            "client_name": 12345,
        },
    ],
)
def test_validate_dcr_request_rejects_invalid_inputs(
    payload: dict[str, object],
) -> None:
    with pytest.raises(ValueError):
        validate_dcr_request(payload)
