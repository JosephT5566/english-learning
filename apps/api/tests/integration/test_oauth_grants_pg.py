"""PostgreSQL integration tests for OAuth connected client grant management (PR D)."""

import os
from datetime import datetime
from uuid import UUID, uuid4

import pytest
from sqlalchemy import text

from tests.integration.auth_helpers import access_headers
from tests.integration.test_assistant_mcp_http import rpc
from tests.integration.test_auth_and_authorization import api_client  # noqa: F401
from tests.integration.test_oauth_core_flow_pg import (
    _assert_oauth_error,
    _complete_oauth_grant,
    _configured_oauth_client,
)

pytestmark = [
    pytest.mark.integration,
    pytest.mark.skipif(
        os.getenv("RUN_POSTGRES_INTEGRATION_TESTS") != "1",
        reason="PostgreSQL tests are opt-in",
    ),
]


def test_oauth_grants_endpoints_return_404_when_oauth_disabled(
    request, monkeypatch
) -> None:
    client = _configured_oauth_client(request, monkeypatch, enabled=False)
    ela_headers = access_headers(client, "fixture-token")

    list_resp = client.get("/v1/oauth/grants", headers=ela_headers)
    assert list_resp.status_code == 404
    assert list_resp.json()["error"]["code"] == "endpoint_not_found"

    revoke_resp = client.post(f"/v1/oauth/grants/{uuid4()}/revoke", headers=ela_headers)
    assert revoke_resp.status_code == 404
    assert revoke_resp.json()["error"]["code"] == "endpoint_not_found"


def test_oauth_grants_endpoints_reject_elo_token_with_401(request, monkeypatch) -> None:
    client = _configured_oauth_client(request, monkeypatch, enabled=True)
    flow = _complete_oauth_grant(
        client, user_credential="fixture-token", client_name="Codex CLI"
    )
    elo_headers = {"Authorization": f"Bearer {flow['tokens']['access_token']}"}

    assert client.get("/v1/oauth/grants", headers=elo_headers).status_code == 401
    assert (
        client.post(
            f"/v1/oauth/grants/{uuid4()}/revoke", headers=elo_headers
        ).status_code
        == 401
    )


def test_oauth_grants_list_cross_user_isolation_and_not_found_cases(
    request, monkeypatch
) -> None:
    client = _configured_oauth_client(request, monkeypatch, enabled=True)
    flow_a = _complete_oauth_grant(
        client, user_credential="fixture-token", client_name="Codex CLI"
    )
    ela_a = access_headers(client, "fixture-token")
    ela_b = access_headers(client, "attacker-token")
    elo_a = {"Authorization": f"Bearer {flow_a['tokens']['access_token']}"}

    # User A lists their active grant.
    list_a = client.get("/v1/oauth/grants", headers=ela_a)
    assert list_a.status_code == 200
    assert "no-store" in list_a.headers.get("cache-control", "").lower()
    body_a = list_a.json()
    assert set(body_a) == {"grants"}
    assert len(body_a["grants"]) == 1

    grant = body_a["grants"][0]
    grant_id = grant["id"]
    UUID(grant_id)
    assert grant["client_id"] == flow_a["client"]["client_id"]
    assert grant["client_name"] == "Codex CLI"
    assert grant["scopes"] == ["mcp:read", "mcp:propose"]
    assert grant["status"] == "active"
    assert datetime.fromisoformat(grant["created_at"])
    assert datetime.fromisoformat(grant["last_refreshed_at"])
    assert datetime.fromisoformat(grant["idle_expires_at"])
    assert datetime.fromisoformat(grant["absolute_expires_at"])

    # Never leak raw tokens, codes, verifiers, hashes, or secrets.
    for secret in (
        flow_a["tokens"]["access_token"],
        flow_a["tokens"]["refresh_token"],
        flow_a["code"],
        flow_a["verifier"],
    ):
        assert secret not in list_a.text
    for key in grant:
        assert "hash" not in key.lower()
        assert "secret" not in key.lower()

    # User B does not see A's grant.
    list_b = client.get("/v1/oauth/grants", headers=ela_b)
    assert list_b.status_code == 200
    assert list_b.json() == {"grants": []}

    # User B cannot revoke A's grant; A's elo_ token keeps working on /mcp.
    cross_revoke = client.post(f"/v1/oauth/grants/{grant_id}/revoke", headers=ela_b)
    assert cross_revoke.status_code == 404
    assert cross_revoke.json()["error"]["code"] == "oauth_grant_not_found"
    assert rpc(client, "tools/list", elo_a).status_code == 200

    # Unknown UUID and non-UUID return 404 oauth_grant_not_found (no 422 leak).
    unknown_resp = client.post(f"/v1/oauth/grants/{uuid4()}/revoke", headers=ela_a)
    assert unknown_resp.status_code == 404
    assert unknown_resp.json()["error"]["code"] == "oauth_grant_not_found"

    malformed_resp = client.post("/v1/oauth/grants/not-a-uuid/revoke", headers=ela_a)
    assert malformed_resp.status_code == 404
    assert malformed_resp.json()["error"]["code"] == "oauth_grant_not_found"


def test_oauth_grant_owner_revoke_invalidates_tokens_and_is_idempotent(
    request, monkeypatch, migrated_database_engine
) -> None:
    client = _configured_oauth_client(request, monkeypatch, enabled=True)
    flow_a = _complete_oauth_grant(
        client, user_credential="fixture-token", client_name="Codex CLI"
    )
    ela_a = access_headers(client, "fixture-token")
    elo_a = {"Authorization": f"Bearer {flow_a['tokens']['access_token']}"}
    refresh_a = flow_a["tokens"]["refresh_token"]

    list_before = client.get("/v1/oauth/grants", headers=ela_a)
    assert list_before.status_code == 200
    grant_id = list_before.json()["grants"][0]["id"]

    # Owner revokes grant -> 204.
    revoke_resp = client.post(f"/v1/oauth/grants/{grant_id}/revoke", headers=ela_a)
    assert revoke_resp.status_code == 204
    assert revoke_resp.content == b""
    assert "no-store" in revoke_resp.headers.get("cache-control", "").lower()

    # DB reflects user revocation and deleted access tokens.
    with migrated_database_engine.connect() as connection:
        grant_row = (
            connection.execute(
                text(
                    """
                    SELECT revoked_at, revoked_reason
                    FROM oauth_grants
                    WHERE id = :grant_id
                    """
                ),
                {"grant_id": UUID(grant_id)},
            )
            .mappings()
            .one()
        )
        remaining_tokens = connection.execute(
            text("SELECT count(*) FROM oauth_access_tokens WHERE grant_id = :grant_id"),
            {"grant_id": UUID(grant_id)},
        ).scalar_one()
    assert grant_row["revoked_at"] is not None
    assert grant_row["revoked_reason"] == "user"
    assert remaining_tokens == 0

    # Revoked elo_ fails immediately on /mcp, and elx_ refresh fails with invalid_grant.
    assert rpc(client, "tools/list", elo_a).status_code == 401
    refresh_resp = client.post(
        "/oauth/token",
        data={
            "grant_type": "refresh_token",
            "refresh_token": refresh_a,
            "client_id": flow_a["client"]["client_id"],
        },
    )
    _assert_oauth_error(refresh_resp, 400, "invalid_grant")

    # Second revoke is idempotent: 204 and preserves revoked_reason='user'.
    second_revoke = client.post(f"/v1/oauth/grants/{grant_id}/revoke", headers=ela_a)
    assert second_revoke.status_code == 204
    with migrated_database_engine.connect() as connection:
        reason_after = connection.execute(
            text("SELECT revoked_reason FROM oauth_grants WHERE id = :grant_id"),
            {"grant_id": UUID(grant_id)},
        ).scalar_one()
    assert reason_after == "user"

    # GET list no longer shows the revoked grant.
    list_after = client.get("/v1/oauth/grants", headers=ela_a)
    assert list_after.status_code == 200
    assert list_after.json() == {"grants": []}
