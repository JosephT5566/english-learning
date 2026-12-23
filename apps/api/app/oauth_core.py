"""Pure OAuth 2.1 core validation, PKCE, scope, and token helpers."""

import base64
import hashlib
import hmac
import re
import secrets
from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from typing import Literal
from urllib.parse import urlsplit

ACCESS_TOKEN_PREFIX = "elo_"
REFRESH_TOKEN_PREFIX = "elx_"
AUTH_CODE_PREFIX = "elc_"

SUPPORTED_SCOPES: frozenset[str] = frozenset({"mcp:read", "mcp:propose"})
DEFAULT_SCOPES: tuple[str, ...] = ("mcp:read", "mcp:propose")

_LOOPBACK_HOSTS: frozenset[str] = frozenset({"localhost", "127.0.0.1", "::1"})
_CODE_VERIFIER_RE = re.compile(r"^[A-Za-z0-9\-._~]{43,128}$")
_CODE_CHALLENGE_RE = re.compile(r"^[A-Za-z0-9\-_]{43}$")

_MAX_REDIRECT_URI_LENGTH = 2048
_MAX_REDIRECT_URIS = 5
_MAX_CLIENT_NAME_LENGTH = 100
_ALLOWED_AUTH_METHODS: frozenset[str] = frozenset({"none", "client_secret_post"})


@dataclass(frozen=True)
class DcrClientMetadata:
    """Validated Dynamic Client Registration metadata."""

    redirect_uris: tuple[str, ...]
    token_endpoint_auth_method: Literal["none", "client_secret_post"]
    client_name: str | None = None


def generate_oauth_token(prefix: str = "") -> str:
    """Generate a high-entropy URL-safe opaque OAuth token or identifier."""
    return prefix + secrets.token_urlsafe(32)


def hash_oauth_token(token: str) -> bytes:
    """Return the 32-byte SHA-256 digest of a raw OAuth token or secret."""
    return hashlib.sha256(token.encode("utf-8")).digest()


def is_valid_code_verifier(verifier: str) -> bool:
    """Return True if verifier conforms to RFC 7636 length and character rules."""
    return (
        isinstance(verifier, str) and _CODE_VERIFIER_RE.fullmatch(verifier) is not None
    )


def is_valid_code_challenge(challenge: str) -> bool:
    """Return True if challenge is an unpadded base64url-encoded 32-byte SHA-256 digest."""
    return (
        isinstance(challenge, str)
        and _CODE_CHALLENGE_RE.fullmatch(challenge) is not None
    )


def verify_pkce_s256(verifier: str, challenge: str) -> bool:
    """Verify an RFC 7636 S256 PKCE verifier against its stored challenge."""
    if not is_valid_code_verifier(verifier) or not is_valid_code_challenge(challenge):
        return False
    digest = hashlib.sha256(verifier.encode("ascii")).digest()
    expected = base64.urlsafe_b64encode(digest).rstrip(b"=").decode("ascii")
    return hmac.compare_digest(expected, challenge)


def validate_redirect_uri(uri: str) -> str:
    """Validate an OAuth redirect URI (HTTPS or loopback HTTP, no fragments/userinfo)."""
    if (
        not isinstance(uri, str)
        or not uri
        or len(uri) > _MAX_REDIRECT_URI_LENGTH
        or any(
            char.isspace() or char == "\\" or ord(char) < 0x20 or ord(char) == 0x7F
            for char in uri
        )
        or "#" in uri
    ):
        raise ValueError("redirect_uri is invalid")

    parsed = urlsplit(uri)
    if (
        parsed.scheme not in {"http", "https"}
        or not parsed.netloc
        or not parsed.hostname
        or parsed.username is not None
        or parsed.password is not None
        or "@" in parsed.netloc
        or parsed.fragment
    ):
        raise ValueError("redirect_uri is invalid")

    try:
        port = parsed.port
    except ValueError:
        raise ValueError("redirect_uri has an invalid port") from None

    if parsed.netloc.endswith(":") or port == 0:
        raise ValueError("redirect_uri has an invalid port")

    if parsed.scheme == "http" and parsed.hostname.lower() not in _LOOPBACK_HOSTS:
        raise ValueError("HTTP redirect_uri is only allowed for loopback hosts")

    return uri


def is_loopback_redirect_uri(uri: str) -> bool:
    """Return True if uri is a valid loopback HTTP redirect URI."""
    try:
        validate_redirect_uri(uri)
    except ValueError:
        return False
    parsed = urlsplit(uri)
    return (
        parsed.scheme == "http" and (parsed.hostname or "").lower() in _LOOPBACK_HOSTS
    )


def matches_registered_redirect_uri(
    candidate: str, registered_uris: Sequence[str]
) -> bool:
    """Return True if candidate matches a registered URI (port-agnostic for loopback HTTP)."""
    try:
        validate_redirect_uri(candidate)
    except ValueError:
        return False

    candidate_parts = urlsplit(candidate)
    candidate_is_loopback = is_loopback_redirect_uri(candidate)

    for registered in registered_uris:
        if candidate == registered:
            return True
        if candidate_is_loopback and is_loopback_redirect_uri(registered):
            reg_parts = urlsplit(registered)
            if (
                candidate_parts.scheme == reg_parts.scheme
                and (candidate_parts.hostname or "").lower()
                == (reg_parts.hostname or "").lower()
                and candidate_parts.path == reg_parts.path
                and candidate_parts.query == reg_parts.query
            ):
                return True
    return False


def parse_scopes(scope: str | None) -> tuple[str, ...]:
    """Parse, validate, and deduplicate space-separated OAuth scopes."""
    if scope is None:
        return DEFAULT_SCOPES
    if not isinstance(scope, str) or not scope.strip():
        raise ValueError("scope must not be empty")
    parts = scope.split()
    if any(part not in SUPPORTED_SCOPES for part in parts):
        raise ValueError("unsupported scope")
    seen = set(parts)
    return tuple(s for s in DEFAULT_SCOPES if s in seen)


def narrow_scopes(granted: Sequence[str], requested: str | None) -> tuple[str, ...]:
    """Return requested scopes if they are equal to or a subset of granted scopes."""
    granted_set = set(granted)
    canonical_granted = tuple(s for s in DEFAULT_SCOPES if s in granted_set)
    if requested is None:
        return canonical_granted
    parsed = parse_scopes(requested)
    if not set(parsed).issubset(granted_set):
        raise ValueError("requested scope exceeds granted scope")
    return parsed


def validate_dcr_request(payload: Mapping[str, object]) -> DcrClientMetadata:
    """Validate constrained Dynamic Client Registration payload."""
    if not isinstance(payload, Mapping):
        raise TypeError("DCR payload must be a JSON object")

    raw_uris = payload.get("redirect_uris")
    if (
        not isinstance(raw_uris, list)
        or not raw_uris
        or len(raw_uris) > _MAX_REDIRECT_URIS
    ):
        raise ValueError("redirect_uris must be a list of 1 to 5 valid URIs")
    validated_uris = tuple(validate_redirect_uri(uri) for uri in raw_uris)

    raw_auth_method = payload.get("token_endpoint_auth_method")
    if raw_auth_method is None:
        auth_method: Literal["none", "client_secret_post"] = "none"
    elif isinstance(raw_auth_method, str) and raw_auth_method in _ALLOWED_AUTH_METHODS:
        auth_method = raw_auth_method  # type: ignore[assignment]
    else:
        raise ValueError("unsupported token_endpoint_auth_method")

    raw_name = payload.get("client_name")
    if raw_name is None:
        client_name: str | None = None
    elif isinstance(raw_name, str) and len(raw_name) <= _MAX_CLIENT_NAME_LENGTH:
        client_name = raw_name
    else:
        raise ValueError("client_name must be a string of at most 100 characters")

    return DcrClientMetadata(
        redirect_uris=validated_uris,
        token_endpoint_auth_method=auth_method,
        client_name=client_name,
    )
