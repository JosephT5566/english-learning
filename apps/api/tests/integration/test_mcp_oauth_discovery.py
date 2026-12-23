"""PostgreSQL integration tests for MCP OAuth discovery and 401 challenge."""

import os
from unittest.mock import Mock

import pytest

from app import main
from app.config import Settings
from app.semantic_text import DIMENSIONS
from tests.integration.auth_helpers import access_headers
from tests.integration.test_assistant_mcp_http import (
    ALLOWLIST_TOOLS,
    rpc,
    rpc_result,
)
from tests.integration.test_auth_and_authorization import api_client  # noqa: F401

pytestmark = [
    pytest.mark.integration,
    pytest.mark.skipif(
        os.getenv("RUN_POSTGRES_INTEGRATION_TESTS") != "1",
        reason="PostgreSQL tests are opt-in",
    ),
]

ISSUER = "https://api.example.test"
EXPECTED_RESOURCE_METADATA_HEADER = (
    f'Bearer resource_metadata="{ISSUER}/.well-known/oauth-protected-resource/mcp", '
    'scope="mcp:read mcp:propose"'
)
VECTOR = [1.0] + [0.0] * (DIMENSIONS - 1)


def _configured_client(request, monkeypatch, *, enabled: bool):
    monkeypatch.setitem(Settings.model_config, "env_file", None)
    monkeypatch.setenv("VERTEX_PROJECT_ID", "synthetic-project")
    if enabled:
        monkeypatch.setenv("MCP_OAUTH_ENABLED", "true")
        monkeypatch.setenv("MCP_OAUTH_ISSUER_URL", ISSUER)
        monkeypatch.setenv("OAUTH_CONSENT_FRONTEND_ORIGIN", "http://localhost:5173")
    else:
        monkeypatch.delenv("MCP_OAUTH_ENABLED", raising=False)
        monkeypatch.delenv("MCP_OAUTH_ISSUER_URL", raising=False)
        monkeypatch.delenv("OAUTH_CONSENT_FRONTEND_ORIGIN", raising=False)
    embedding = Mock()
    embedding.query_embedding.return_value = VECTOR
    monkeypatch.setattr(main, "VertexEmbeddingProvider", lambda: embedding)
    return request.getfixturevalue("api_client")


def test_mcp_oauth_discovery_disabled_preserves_404_and_plain_bearer(
    request, monkeypatch
) -> None:
    client = _configured_client(request, monkeypatch, enabled=False)

    for path in (
        "/.well-known/oauth-protected-resource/mcp",
        "/.well-known/oauth-protected-resource",
        "/.well-known/oauth-authorization-server",
    ):
        assert client.get(path).status_code == 404

    unauthenticated = rpc(client, "tools/list")
    assert unauthenticated.status_code == 401
    assert unauthenticated.json()["error"]["code"] == "authentication_required"
    assert unauthenticated.headers["www-authenticate"] == "Bearer"


def test_mcp_oauth_discovery_enabled_serves_metadata_challenge_and_keeps_ela_working(
    request, monkeypatch
) -> None:
    client = _configured_client(request, monkeypatch, enabled=True)

    expected_protected_resource = {
        "resource": f"{ISSUER}/mcp",
        "authorization_servers": [ISSUER],
        "scopes_supported": ["mcp:read", "mcp:propose"],
        "bearer_methods_supported": ["header"],
    }
    pr_mcp = client.get("/.well-known/oauth-protected-resource/mcp")
    pr_root = client.get("/.well-known/oauth-protected-resource")
    assert pr_mcp.status_code == 200
    assert pr_root.status_code == 200
    assert pr_mcp.json() == expected_protected_resource
    assert pr_root.json() == expected_protected_resource

    as_meta = client.get("/.well-known/oauth-authorization-server")
    assert as_meta.status_code == 200
    as_body = as_meta.json()
    assert as_body == {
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
    assert "client_id_metadata_document_supported" not in as_body
    assert not as_body.get("authorization_response_iss_parameter_supported")

    unauthenticated = rpc(client, "tools/list")
    assert unauthenticated.status_code == 401
    assert unauthenticated.json()["error"]["code"] == "authentication_required"
    assert unauthenticated.headers["www-authenticate"] == (
        EXPECTED_RESOURCE_METADATA_HEADER
    )

    invalid_ela = rpc(
        client,
        "tools/list",
        {"Authorization": "Bearer ela_unknown_synthetic_token"},
    )
    assert invalid_ela.status_code == 401
    assert invalid_ela.json()["error"]["code"] == "invalid_authentication"
    assert invalid_ela.headers["www-authenticate"] == EXPECTED_RESOURCE_METADATA_HEADER

    rest_unauthenticated = client.get("/v1/me")
    assert rest_unauthenticated.status_code == 401
    assert rest_unauthenticated.headers["www-authenticate"] == "Bearer"

    headers = access_headers(client, "fixture-token")
    tools = rpc_result(rpc(client, "tools/list", headers))["tools"]
    assert {tool["name"] for tool in tools} == ALLOWLIST_TOOLS
