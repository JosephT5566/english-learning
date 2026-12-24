"""Unit HTTP boundary tests for OAuth connected client grant routes (PR D)."""

from datetime import UTC, datetime, timedelta
from typing import Any
from uuid import UUID, uuid4

import pytest
from fastapi.routing import APIRoute
from fastapi.testclient import TestClient

from app.auth import AuthenticatedUser, current_user
from app.config import Settings
from app.database import database_session
from app.main import create_app


class FakeRow(dict):
    """Dict row that also supports SQLAlchemy RowMapping attribute access."""

    def __getattr__(self, name: str) -> Any:
        try:
            return self[name]
        except KeyError as exc:
            raise AttributeError(name) from exc


class FakeResult:
    def __init__(self, rows: list[dict[str, Any]] | None = None) -> None:
        self._rows = [FakeRow(row) for row in (rows or [])]

    def mappings(self) -> "FakeResult":
        return self

    def all(self) -> list[FakeRow]:
        return list(self._rows)

    def one_or_none(self) -> FakeRow | None:
        return self._rows[0] if self._rows else None

    def scalar_one_or_none(self) -> Any:
        if not self._rows:
            return None
        return next(iter(self._rows[0].values()))


class FakeSession:
    """Minimal session double recording executed SQL and returning canned rows."""

    def __init__(self, responses: list[list[dict[str, Any]]] | None = None) -> None:
        self._responses = list(responses or [])
        self.executed: list[tuple[str, dict[str, Any]]] = []

    def execute(self, statement: Any, params: Any = None) -> FakeResult:
        sql = str(statement)
        bound = dict(params) if isinstance(params, dict) else {}
        self.executed.append((sql, bound))
        rows = self._responses.pop(0) if self._responses else []
        return FakeResult(rows)

    def commit(self) -> None:
        pass

    def rollback(self) -> None:
        pass

    def close(self) -> None:
        pass


class UnusedSession:
    def execute(self, *_args: object, **_kwargs: object) -> None:
        raise AssertionError("database should not be queried for this request")

    def rollback(self) -> None:
        pass

    def close(self) -> None:
        pass


def _build_app(*, enabled: bool):
    app = create_app()
    if enabled:
        app.state.settings = Settings(
            _env_file=None,
            mcp_oauth_enabled=True,
            mcp_oauth_issuer_url="https://api.example.test",
            oauth_consent_frontend_origin="http://localhost:5173",
            oauth_consent_frontend_base_path="/english-learning",
            cors_allowed_origins=("http://localhost:5173",),
        )
    else:
        app.state.settings = Settings(_env_file=None)
    return app


def _user_7() -> AuthenticatedUser:
    return AuthenticatedUser(
        id=7, google_subject="sub-owner-7", email="owner7@example.test"
    )


def _registered_routes(routes: Any) -> set[tuple[str, str]]:
    found: set[tuple[str, str]] = set()
    for route in routes:
        if isinstance(route, APIRoute):
            for method in route.methods or ():
                found.add((method, route.path))
        elif hasattr(route, "original_router"):
            found.update(_registered_routes(route.original_router.routes))
        elif hasattr(route, "routes"):
            found.update(_registered_routes(route.routes))
    return found


def test_oauth_grant_routes_are_registered_and_hidden_from_openapi() -> None:
    app = _build_app(enabled=True)
    routes = _registered_routes(app.routes)

    assert ("GET", "/v1/oauth/grants") in routes
    assert ("POST", "/v1/oauth/grants/{grant_id}/revoke") in routes

    openapi_paths = app.openapi()["paths"]
    assert "/v1/oauth/grants" not in openapi_paths
    assert "/v1/oauth/grants/{grant_id}/revoke" not in openapi_paths


@pytest.mark.parametrize(
    ("method", "path"),
    [
        ("GET", "/v1/oauth/grants"),
        ("POST", f"/v1/oauth/grants/{uuid4()}/revoke"),
    ],
    ids=["list_disabled", "revoke_disabled"],
)
def test_oauth_grants_disabled_returns_404_api_envelope(method: str, path: str) -> None:
    app = _build_app(enabled=False)
    app.dependency_overrides[current_user] = _user_7
    app.dependency_overrides[database_session] = lambda: UnusedSession()
    client = TestClient(app, raise_server_exceptions=False)

    response = client.request(method, path)

    assert response.status_code == 404
    body = response.json()
    assert set(body) == {"error"}
    assert body["error"]["code"] == "endpoint_not_found"
    assert UUID(body["error"]["request_id"])


@pytest.mark.parametrize(
    ("method", "path"),
    [
        ("GET", "/v1/oauth/grants"),
        ("POST", f"/v1/oauth/grants/{uuid4()}/revoke"),
    ],
    ids=["list_elo", "revoke_elo"],
)
def test_oauth_grants_reject_elo_bearer_token_with_401(method: str, path: str) -> None:
    app = _build_app(enabled=True)
    app.dependency_overrides[database_session] = lambda: UnusedSession()
    client = TestClient(app, raise_server_exceptions=False)

    response = client.request(
        method, path, headers={"Authorization": "Bearer elo_external_token"}
    )

    assert response.status_code == 401
    assert response.json()["error"]["code"] == "invalid_authentication"


@pytest.mark.parametrize(
    ("method", "path"),
    [
        ("GET", "/v1/oauth/grants"),
        ("POST", f"/v1/oauth/grants/{uuid4()}/revoke"),
    ],
    ids=["list_unauth", "revoke_unauth"],
)
def test_oauth_grants_without_authorization_header_return_401(
    method: str, path: str
) -> None:
    app = _build_app(enabled=True)
    app.dependency_overrides[database_session] = lambda: UnusedSession()
    client = TestClient(app, raise_server_exceptions=False)

    response = client.request(method, path)

    assert response.status_code == 401
    assert response.json()["error"]["code"] == "authentication_required"


def test_list_oauth_grants_filters_by_current_user_and_shapes_response() -> None:
    now = datetime.now(UTC)
    active_id = uuid4()
    active_client_id = uuid4()
    expired_id = uuid4()
    expired_client_id = uuid4()

    fake_session = FakeSession(
        responses=[
            [
                {
                    "id": active_id,
                    "client_id": active_client_id,
                    "client_name": "Codex CLI",
                    "scopes": "mcp:read mcp:propose",
                    "created_at": now - timedelta(hours=1),
                    "last_refreshed_at": now - timedelta(minutes=10),
                    "idle_expires_at": now + timedelta(days=29),
                    "absolute_expires_at": now + timedelta(days=89),
                },
                {
                    "id": expired_id,
                    "client_id": expired_client_id,
                    "client_name": None,
                    "scopes": "mcp:read",
                    "created_at": now - timedelta(days=40),
                    "last_refreshed_at": now - timedelta(days=35),
                    "idle_expires_at": now - timedelta(days=5),
                    "absolute_expires_at": now + timedelta(days=50),
                },
            ]
        ]
    )

    app = _build_app(enabled=True)
    app.dependency_overrides[current_user] = _user_7
    app.dependency_overrides[database_session] = lambda: fake_session
    client = TestClient(app, raise_server_exceptions=False)

    response = client.get("/v1/oauth/grants")

    assert response.status_code == 200
    assert "no-store" in response.headers.get("cache-control", "").lower()

    assert len(fake_session.executed) == 1
    sql, bound = fake_session.executed[0]
    sql_lower = sql.lower()
    assert "user_id" in sql_lower
    assert "revoked_at is null" in sql_lower
    assert "order by" in sql_lower and "desc" in sql_lower
    assert 7 in bound.values()

    body = response.json()
    assert set(body) == {"grants"}
    grants = body["grants"]
    assert len(grants) == 2

    first, second = grants
    assert first["id"] == str(active_id)
    assert first["client_id"] == str(active_client_id)
    assert first["client_name"] == "Codex CLI"
    assert first["scopes"] == ["mcp:read", "mcp:propose"]
    assert first["status"] == "active"
    assert datetime.fromisoformat(first["created_at"])
    assert datetime.fromisoformat(first["last_refreshed_at"])
    assert datetime.fromisoformat(first["idle_expires_at"])
    assert datetime.fromisoformat(first["absolute_expires_at"])

    assert second["id"] == str(expired_id)
    assert second["client_id"] == str(expired_client_id)
    assert second["client_name"] is None
    assert second["scopes"] == ["mcp:read"]
    assert second["status"] == "expired"

    for item in grants:
        assert set(item) == {
            "id",
            "client_id",
            "client_name",
            "scopes",
            "created_at",
            "last_refreshed_at",
            "idle_expires_at",
            "absolute_expires_at",
            "status",
        }
        for key in item:
            assert "hash" not in key.lower()
            assert "secret" not in key.lower()
            assert "user_id" not in key.lower()


def test_revoke_oauth_grant_missing_or_other_owner_returns_404() -> None:
    missing_id = uuid4()
    fake_session = FakeSession(responses=[[]])

    app = _build_app(enabled=True)
    app.dependency_overrides[current_user] = _user_7
    app.dependency_overrides[database_session] = lambda: fake_session
    client = TestClient(app, raise_server_exceptions=False)

    response = client.post(f"/v1/oauth/grants/{missing_id}/revoke")

    assert response.status_code == 404
    assert "no-store" in response.headers.get("cache-control", "").lower()
    body = response.json()
    assert set(body) == {"error"}
    assert body["error"]["code"] == "oauth_grant_not_found"
    assert UUID(body["error"]["request_id"])

    assert len(fake_session.executed) == 1
    sql, bound = fake_session.executed[0]
    assert "user_id" in sql.lower()
    assert 7 in bound.values()


def test_revoke_oauth_grant_non_uuid_returns_404_not_422() -> None:
    app = _build_app(enabled=True)
    app.dependency_overrides[current_user] = _user_7
    app.dependency_overrides[database_session] = lambda: UnusedSession()
    client = TestClient(app, raise_server_exceptions=False)

    response = client.post("/v1/oauth/grants/not-a-uuid/revoke")

    assert response.status_code == 404
    body = response.json()
    assert set(body) == {"error"}
    assert body["error"]["code"] == "oauth_grant_not_found"
    assert UUID(body["error"]["request_id"])


def test_revoke_owned_oauth_grant_updates_grant_deletes_tokens_and_returns_204() -> (
    None
):
    grant_id = uuid4()
    fake_session = FakeSession(
        responses=[
            [{"id": grant_id, "revoked_at": None}],
            [],
            [],
        ]
    )

    app = _build_app(enabled=True)
    app.dependency_overrides[current_user] = _user_7
    app.dependency_overrides[database_session] = lambda: fake_session
    client = TestClient(app, raise_server_exceptions=False)

    response = client.post(f"/v1/oauth/grants/{grant_id}/revoke")

    assert response.status_code == 204
    assert response.content == b""
    assert "no-store" in response.headers.get("cache-control", "").lower()

    select_sql, select_bound = fake_session.executed[0]
    assert "user_id" in select_sql.lower()
    assert 7 in select_bound.values()

    update_calls = [
        (sql, bound)
        for sql, bound in fake_session.executed
        if "update oauth_grants" in sql.lower()
    ]
    assert len(update_calls) == 1
    update_sql, update_bound = update_calls[0]
    assert "revoked_at is null" in update_sql.lower()
    assert "user" in update_bound.values()
    assert grant_id in update_bound.values()

    delete_calls = [
        (sql, bound)
        for sql, bound in fake_session.executed
        if "delete from oauth_access_tokens" in sql.lower()
    ]
    assert len(delete_calls) == 1
    _, delete_bound = delete_calls[0]
    assert grant_id in delete_bound.values()
