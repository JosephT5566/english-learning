from unittest.mock import MagicMock

import pytest
from fastapi.testclient import TestClient

from app.config import Settings
from app.database import database_session
from app.main import create_app

ISSUER = "https://api.example.com"
PROTECTED_RESOURCE_PATHS = (
    "/.well-known/oauth-protected-resource/mcp",
    "/.well-known/oauth-protected-resource",
)
AUTH_SERVER_PATH = "/.well-known/oauth-authorization-server"
ALL_METADATA_PATHS = (*PROTECTED_RESOURCE_PATHS, AUTH_SERVER_PATH)
EXPECTED_RESOURCE_METADATA_HEADER = (
    f'Bearer resource_metadata="{ISSUER}/.well-known/oauth-protected-resource/mcp", '
    'scope="mcp:read mcp:propose"'
)


def _without_request_id(body: dict) -> dict:
    # request_id is a fresh uuid4 per request, so compare the rest of the envelope.
    error = dict(body["error"])
    assert error.pop("request_id")
    return {**body, "error": error}


def _build_client(*, enabled: bool, issuer: str = ISSUER) -> TestClient:
    app = create_app()
    if enabled:
        app.state.settings = Settings(
            _env_file=None,
            mcp_oauth_enabled=True,
            mcp_oauth_issuer_url=issuer,
            oauth_consent_frontend_origin="http://localhost:5173",
            cors_allowed_origins=("http://localhost:5173",),
        )
    else:
        app.state.settings = Settings(_env_file=None)

    mock_session = MagicMock()
    mock_session.execute.return_value.mappings.return_value.one_or_none.return_value = (
        None
    )
    app.dependency_overrides[database_session] = lambda: mock_session
    return TestClient(app)


@pytest.mark.parametrize("path", ALL_METADATA_PATHS)
def test_metadata_endpoints_return_404_when_disabled(path: str) -> None:
    client = _build_client(enabled=False)

    response = client.get(path)

    assert response.status_code == 404


def test_protected_resource_metadata_endpoints_match_spec_when_enabled() -> None:
    client = _build_client(enabled=True)
    expected = {
        "resource": f"{ISSUER}/mcp",
        "authorization_servers": [ISSUER],
        "scopes_supported": ["mcp:read", "mcp:propose"],
        "bearer_methods_supported": ["header"],
    }

    mcp_path_response = client.get("/.well-known/oauth-protected-resource/mcp")
    root_path_response = client.get("/.well-known/oauth-protected-resource")

    assert mcp_path_response.status_code == 200
    assert root_path_response.status_code == 200
    assert mcp_path_response.json() == expected
    assert root_path_response.json() == expected


def test_authorization_server_metadata_matches_spec_when_enabled() -> None:
    client = _build_client(enabled=True)

    response = client.get(AUTH_SERVER_PATH)

    assert response.status_code == 200
    body = response.json()
    assert body == {
        "issuer": ISSUER,
        "authorization_endpoint": f"{ISSUER}/oauth/authorize",
        "token_endpoint": f"{ISSUER}/oauth/token",
        "registration_endpoint": f"{ISSUER}/oauth/register",
        "revocation_endpoint": f"{ISSUER}/oauth/revoke",
        "response_types_supported": ["code"],
        "grant_types_supported": ["authorization_code", "refresh_token"],
        "code_challenge_methods_supported": ["S256"],
        "token_endpoint_auth_methods_supported": ["none", "client_secret_post"],
        "scopes_supported": ["mcp:read", "mcp:propose"],
    }
    assert "client_id_metadata_document_supported" not in body
    assert not body.get("authorization_response_iss_parameter_supported")


def test_metadata_routes_are_excluded_from_openapi_schema() -> None:
    client = _build_client(enabled=True)

    paths = client.app.openapi()["paths"]

    for path in ALL_METADATA_PATHS:
        assert path not in paths


@pytest.mark.parametrize("method", ["POST", "GET"])
def test_mcp_unauthenticated_401_challenge_respects_feature_flag(method: str) -> None:
    disabled_client = _build_client(enabled=False)
    enabled_client = _build_client(enabled=True)

    disabled_response = disabled_client.request(method, "/mcp")
    enabled_response = enabled_client.request(method, "/mcp")

    assert disabled_response.status_code == 401
    assert disabled_response.headers["www-authenticate"] == "Bearer"
    assert enabled_response.status_code == 401
    assert _without_request_id(enabled_response.json()) == _without_request_id(
        disabled_response.json()
    )
    assert enabled_response.headers["www-authenticate"] == (
        EXPECTED_RESOURCE_METADATA_HEADER
    )


def test_mcp_invalid_bearer_401_challenge_respects_feature_flag() -> None:
    disabled_client = _build_client(enabled=False)
    enabled_client = _build_client(enabled=True)
    headers = {"Authorization": "Bearer ela_unknown_synthetic_token"}

    disabled_response = disabled_client.post("/mcp", headers=headers)
    enabled_response = enabled_client.post("/mcp", headers=headers)

    assert disabled_response.status_code == 401
    assert disabled_response.headers["www-authenticate"] == "Bearer"
    assert enabled_response.status_code == 401
    assert _without_request_id(enabled_response.json()) == _without_request_id(
        disabled_response.json()
    )
    assert enabled_response.headers["www-authenticate"] == (
        EXPECTED_RESOURCE_METADATA_HEADER
    )


@pytest.mark.parametrize(
    "headers",
    [
        {},
        {"Authorization": "Bearer ela_unknown_synthetic_token"},
    ],
    ids=["unauthenticated", "invalid_bearer"],
)
def test_rest_401_www_authenticate_stays_plain_bearer_when_enabled(
    headers: dict[str, str],
) -> None:
    client = _build_client(enabled=True)

    response = client.get("/v1/me", headers=headers)

    assert response.status_code == 401
    assert response.headers["www-authenticate"] == "Bearer"
