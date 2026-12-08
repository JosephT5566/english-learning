import asyncio
import os
from contextlib import contextmanager
from time import monotonic
from unittest.mock import Mock

import pytest
from mcp import Client
from sqlalchemy import text

from app.assistant.tools import SessionTools, validate_call
from app.config import Settings
from app.database import bind_owner
from app.errors import ApiError
from tests.integration.auth_helpers import access_headers
from tests.integration.test_assistant_http_boundaries import snapshot_counts
from tests.integration.test_auth_and_authorization import (
    FIXTURE_CARD_ID,
    FIXTURE_DECK_ID,
    api_client,  # noqa: F401
)

pytestmark = [
    pytest.mark.integration,
    pytest.mark.skipif(
        os.getenv("RUN_POSTGRES_INTEGRATION_TESTS") != "1",
        reason="PostgreSQL tests are opt-in",
    ),
]

DECK_FILTER = {"deck_id": FIXTURE_DECK_ID, "target_language": "en"}


@pytest.fixture
def build_server():
    from app.assistant.mcp_server import build_mcp_server

    return build_mcp_server


@pytest.fixture
def seeded_database(build_server, request, monkeypatch):
    # Resolve the MCP API before starting PostgreSQL fixtures in the red phase.
    monkeypatch.setitem(Settings.model_config, "env_file", None)
    client = request.getfixturevalue("api_client")
    engine = request.getfixturevalue("migrated_database_engine")
    return client, engine


def owner_id(engine, subject):
    with engine.connect() as connection:
        return connection.execute(
            text("SELECT id FROM users WHERE google_subject = :subject"),
            {"subject": subject},
        ).scalar_one()


def owner_tools(client, owner, embedding, *, executor_factory=None):
    @contextmanager
    def open_tools():
        with client.app.state.database_session_factory() as session:
            bind_owner(session, owner)
            assert session.execute(text("SELECT current_user")).scalar_one() == (
                "app_rls_test"
            )
            session.rollback()
            yield SessionTools(
                session,
                owner,
                client.app.state.settings,
                embedding,
                executors=executor_factory(session) if executor_factory else None,
            )
            assert session.in_transaction() is False

    return open_tools


def call_tools(server, calls):
    async def run():
        async with Client(server) as client:
            return [
                await client.call_tool(name, arguments) for name, arguments in calls
            ]

    return asyncio.run(run())


def direct_call(open_tools, name, arguments, settings):
    with open_tools() as execute:
        return execute(
            name,
            validate_call(name, arguments, settings),
            monotonic() + settings.assistant_timeout_seconds,
        )


def test_owner_reads_match_direct_session_tools(build_server, seeded_database):
    client, engine = seeded_database
    settings = client.app.state.settings
    open_tools = owner_tools(client, owner_id(engine, "fixture-google-subject"), Mock())
    calls = [(name, DECK_FILTER) for name in ("get_review_stats", "get_due_cards")]
    expected = [
        direct_call(open_tools, name, arguments, settings) for name, arguments in calls
    ]
    assert 0 < expected[0]["due_count"] <= expected[0]["total_count"]
    assert FIXTURE_CARD_ID in {item["id"] for item in expected[1]["items"]}

    results = call_tools(build_server(open_tools, settings), calls)
    assert [result.is_error for result in results] == [False, False]
    assert [result.structured_content for result in results] == expected


def test_foreign_deck_is_isolated_under_restricted_role(build_server, seeded_database):
    client, engine = seeded_database
    settings = client.app.state.settings
    headers = access_headers(client, "attacker-token")
    assert client.put("/v1/me/genai-consent", headers=headers).status_code == 200
    embedding = Mock()
    open_tools = owner_tools(
        client, owner_id(engine, "attacker-google-subject"), embedding
    )
    calls = [
        ("search_cards", {**DECK_FILTER, "query": "harbor"}),
        ("get_due_cards", DECK_FILTER),
        ("get_review_stats", DECK_FILTER),
    ]
    search, due, stats = call_tools(build_server(open_tools, settings), calls)
    for (name, arguments), result in zip(calls[:2], (search, due), strict=True):
        with pytest.raises(ApiError) as failure:
            direct_call(open_tools, name, arguments, settings)
        assert failure.value.code == "deck_not_found"
        assert result.is_error is True
        assert result.structured_content == {"error": "tool_unavailable"}
    expected_stats = direct_call(open_tools, "get_review_stats", DECK_FILTER, settings)
    assert stats.is_error is False
    assert (
        stats.structured_content == expected_stats == {"total_count": 0, "due_count": 0}
    )
    embedding.query_embedding.assert_not_called()


def test_search_requires_consent_before_embedding(build_server, seeded_database):
    client, engine = seeded_database
    headers = access_headers(client, "fixture-token")
    assert client.delete("/v1/me/genai-consent", headers=headers).status_code == 200
    embedding = Mock()
    open_tools = owner_tools(
        client, owner_id(engine, "fixture-google-subject"), embedding
    )
    (result,) = call_tools(
        build_server(open_tools, client.app.state.settings),
        [("search_cards", {**DECK_FILTER, "query": "harbor"})],
    )
    assert result.is_error is True
    assert result.structured_content == {"error": "genai_consent_required"}
    embedding.query_embedding.assert_not_called()


def test_readonly_transaction_is_released_without_writes(build_server, seeded_database):
    client, engine = seeded_database
    observed = []

    def executor_factory(session):
        def stats(arguments, deadline):
            observed.append(
                session.execute(text("SHOW transaction_read_only")).scalar_one()
            )
            return {"total_count": 0, "due_count": 0}

        return {"get_review_stats": stats}

    open_tools = owner_tools(
        client,
        owner_id(engine, "fixture-google-subject"),
        Mock(),
        executor_factory=executor_factory,
    )
    before = snapshot_counts(engine)
    (result,) = call_tools(
        build_server(open_tools, client.app.state.settings),
        [("get_review_stats", DECK_FILTER)],
    )
    assert result.is_error is False
    assert observed == ["on"]
    assert snapshot_counts(engine) == before


def test_owner_injection_is_rejected_without_writes(build_server, seeded_database):
    client, engine = seeded_database
    open_tools = Mock(
        side_effect=owner_tools(
            client, owner_id(engine, "fixture-google-subject"), Mock()
        )
    )
    before = snapshot_counts(engine)
    (result,) = call_tools(
        build_server(open_tools, client.app.state.settings),
        [("get_review_stats", {**DECK_FILTER, "owner_id": 999})],
    )
    assert result.is_error is True
    assert result.structured_content == {"error": "invalid_tool_call"}
    open_tools.assert_not_called()
    assert snapshot_counts(engine) == before
