"""Unit HTTP boundary tests for pending card proposal REST routes."""

from uuid import uuid4

import pytest
from fastapi.testclient import TestClient
from sqlalchemy.exc import OperationalError

from app.auth import AuthenticatedUser, current_user
from app.config import DEFAULT_DATABASE_URL
from app.database import database_session
from app.main import create_app


class FailingSession:
    """Minimal session double that fails without leaking internals."""

    def execute(self, *_args: object, **_kwargs: object) -> None:
        raise OperationalError(
            "SELECT secret FROM pending_card_proposals",
            {},
            RuntimeError("postgresql://admin:secret@private-db/internal"),
        )

    def scalar(self, *_args: object, **_kwargs: object) -> None:
        self.execute()

    def close(self) -> None:
        pass

    def rollback(self) -> None:
        pass


class UnusedSession:
    def execute(self, *_args: object, **_kwargs: object) -> None:
        raise AssertionError("database should not be queried for invalid path params")


@pytest.fixture(autouse=True)
def test_settings(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("APP_ENV", "test")
    monkeypatch.setenv("DATABASE_URL", DEFAULT_DATABASE_URL)


def test_card_proposal_routes_are_published_in_openapi() -> None:
    schema = create_app().openapi()
    paths = schema["paths"]

    assert "get" in paths.get("/v1/card-proposals", {})
    assert "get" in paths.get("/v1/card-proposals/{proposal_id}", {})
    dismiss_op = paths.get("/v1/card-proposals/{proposal_id}/dismiss", {}).get("post")
    assert dismiss_op is not None
    assert "204" in dismiss_op["responses"]
    assert "CardFields" in schema["components"]["schemas"]


@pytest.mark.parametrize(
    ("method", "path"),
    [
        ("GET", "/v1/card-proposals"),
        ("GET", f"/v1/card-proposals/{uuid4()}"),
        ("POST", f"/v1/card-proposals/{uuid4()}/dismiss"),
    ],
    ids=["list", "read", "dismiss"],
)
def test_unauthenticated_card_proposal_requests_return_401(
    method: str, path: str
) -> None:
    with TestClient(create_app(), raise_server_exceptions=False) as client:
        response = client.request(method, path)

    assert response.status_code == 401
    assert response.json()["error"]["code"] == "authentication_required"
    assert response.headers["www-authenticate"] == "Bearer"


@pytest.mark.parametrize(
    ("method", "path"),
    [
        ("GET", "/v1/card-proposals/not-a-uuid"),
        ("POST", "/v1/card-proposals/not-a-uuid/dismiss"),
    ],
    ids=["read_malformed_uuid", "dismiss_malformed_uuid"],
)
def test_malformed_proposal_id_returns_422(method: str, path: str) -> None:
    app = create_app()
    app.dependency_overrides[current_user] = lambda: AuthenticatedUser(
        id=7, google_subject="test-subject", email="user@example.test"
    )
    app.dependency_overrides[database_session] = lambda: UnusedSession()
    with TestClient(app, raise_server_exceptions=False) as client:
        response = client.request(method, path)

    assert response.status_code == 422
    assert response.json()["error"]["code"] == "validation_failed"


@pytest.mark.parametrize(
    ("method", "path"),
    [
        ("GET", "/v1/card-proposals"),
        ("GET", f"/v1/card-proposals/{uuid4()}"),
        ("POST", f"/v1/card-proposals/{uuid4()}/dismiss"),
    ],
    ids=["list", "read", "dismiss"],
)
def test_database_failure_on_card_proposal_routes_is_sanitized_503(
    method: str, path: str
) -> None:
    app = create_app()
    app.dependency_overrides[current_user] = lambda: AuthenticatedUser(
        id=7, google_subject="test-subject", email="user@example.test"
    )
    with TestClient(app, raise_server_exceptions=False) as client:
        client.app.state.database_session_factory = FailingSession
        response = client.request(method, path)

    assert response.status_code == 503
    body = response.json()
    assert body["error"]["code"] == "database_unavailable"
    assert body["error"]["retryable"] is True
    assert "secret" not in response.text
    assert "SELECT" not in response.text
