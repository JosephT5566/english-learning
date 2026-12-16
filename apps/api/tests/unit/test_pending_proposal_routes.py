"""Unit HTTP boundary tests for pending card proposal REST routes."""

from datetime import UTC, datetime, timedelta
from types import SimpleNamespace
from uuid import UUID, uuid4

import pytest
from fastapi.testclient import TestClient
from sqlalchemy.exc import OperationalError

from app import pending_proposal_routes
from app.assistant.propose import duplicate_term_warnings
from app.auth import AuthenticatedUser, current_user
from app.config import DEFAULT_DATABASE_URL
from app.database import database_session
from app.main import create_app
from app.writes import CardFields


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


def test_openapi_publishes_only_read_and_dismiss_card_proposal_routes() -> None:
    schema = create_app().openapi()
    proposal_paths = {
        path: set(methods)
        for path, methods in schema["paths"].items()
        if path == "/v1/card-proposals" or path.startswith("/v1/card-proposals/")
    }

    assert proposal_paths == {
        "/v1/card-proposals": {"get"},
        "/v1/card-proposals/{proposal_id}": {"get"},
        "/v1/card-proposals/{proposal_id}/dismiss": {"post"},
    }
    list_schema = schema["paths"]["/v1/card-proposals"]["get"]["responses"]["200"][
        "content"
    ]["application/json"]["schema"]
    read_schema = schema["paths"]["/v1/card-proposals/{proposal_id}"]["get"][
        "responses"
    ]["200"]["content"]["application/json"]["schema"]
    assert list_schema == {"$ref": "#/components/schemas/CardProposalList"}
    assert read_schema == {"$ref": "#/components/schemas/CardProposal"}
    for name in (
        "CardProposalList",
        "CardProposal",
        "CardProposalItem",
        "CardProposalWarning",
    ):
        assert name in schema["components"]["schemas"]


def test_unknown_query_filter_on_card_proposals_list_returns_400() -> None:
    app = create_app()
    app.dependency_overrides[current_user] = lambda: AuthenticatedUser(
        id=7, google_subject="test-subject", email="user@example.test"
    )
    app.dependency_overrides[database_session] = lambda: UnusedSession()
    with TestClient(app, raise_server_exceptions=False) as client:
        response = client.get("/v1/card-proposals?owner_id=1")

    assert response.status_code == 400
    body = response.json()
    assert set(body) == {"error"}
    assert body["error"]["code"] == "unsupported_filter"
    assert body["error"]["retryable"] is False
    assert body["error"]["details"] == {"filters": ["owner_id"]}
    assert UUID(body["error"]["request_id"])


@pytest.mark.parametrize(
    "case",
    ["length_mismatch", "duplicate_keys"],
    ids=["length_mismatch", "duplicate_keys"],
)
def test_corrupt_idempotency_keys_return_sanitized_500_without_leaking_content(
    monkeypatch: pytest.MonkeyPatch, case: str
) -> None:
    sentinel_a = "SECRET_CORRUPT_KEY_TERM_A"
    sentinel_b = "SECRET_CORRUPT_KEY_TERM_B"
    proposal_id = uuid4()
    deck_id = uuid4()
    dup_key = uuid4()
    keys = [uuid4()] if case == "length_mismatch" else [dup_key, dup_key]
    now = datetime(2026, 12, 17, tzinfo=UTC)
    corrupt_row = SimpleNamespace(
        proposal_id=proposal_id,
        deck_id=deck_id,
        drafts=[
            {"term": sentinel_a, "meaning": "meaning a"},
            {"term": sentinel_b, "meaning": "meaning b"},
        ],
        idempotency_keys=keys,
        warnings=[],
        created_at=now,
        expires_at=now + timedelta(days=7),
    )
    monkeypatch.setattr(
        pending_proposal_routes,
        "list_pending_proposals",
        lambda _session, _owner_id: [corrupt_row],
    )
    monkeypatch.setattr(
        pending_proposal_routes,
        "get_pending_proposal",
        lambda _session, _owner_id, _proposal_id: corrupt_row,
    )

    app = create_app()
    app.dependency_overrides[current_user] = lambda: AuthenticatedUser(
        id=7, google_subject="test-subject", email="user@example.test"
    )
    app.dependency_overrides[database_session] = lambda: UnusedSession()
    with TestClient(app, raise_server_exceptions=False) as client:
        for path in ("/v1/card-proposals", f"/v1/card-proposals/{proposal_id}"):
            response = client.get(path)
            assert response.status_code == 500
            body = response.json()
            assert set(body) == {"error"}
            assert body["error"]["code"] == "internal_error"
            assert body["error"]["retryable"] is False
            assert UUID(body["error"]["request_id"])
            assert sentinel_a not in response.text
            assert sentinel_b not in response.text
            for key in keys:
                assert str(key) not in response.text


def test_duplicate_term_warnings_is_pure_and_preserves_order() -> None:
    drafts = [
        CardFields(term="cafe\u0301", meaning="coffee shop"),
        CardFields(term="harbor", meaning="port"),
        CardFields(term="HARBOR", meaning="sheltered water"),
        CardFields(term="unique", meaning="one of a kind"),
    ]
    existing_by_term = {"caf\u00e9": ["card-1", "card-2"]}

    warnings = duplicate_term_warnings(drafts, existing_by_term)

    assert warnings == [
        {
            "code": "duplicate_term",
            "term": "cafe\u0301",
            "draft_index": 0,
            "existing_card_ids": ["card-1", "card-2"],
        },
        {
            "code": "duplicate_term",
            "term": "harbor",
            "draft_index": 1,
            "existing_card_ids": [],
        },
        {
            "code": "duplicate_term",
            "term": "HARBOR",
            "draft_index": 2,
            "existing_card_ids": [],
        },
    ]
    warnings[0]["existing_card_ids"].append("mutated")
    assert existing_by_term["caf\u00e9"] == ["card-1", "card-2"]
