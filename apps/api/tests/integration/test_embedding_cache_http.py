"""Query embedding cache behavior through REST, assistant, and HTTP MCP."""

import hashlib
import json
import logging
import os
from unittest.mock import Mock

import pytest
from sqlalchemy import text

from app import main
from app.config import Settings
from app.embeddings import EmbeddingFailure
from app.semantic_text import DIMENSIONS
from tests.integration.auth_helpers import access_headers
from tests.integration.test_assistant_http_boundaries import BODY, PATH
from tests.integration.test_assistant_mcp_rls import owner_id
from tests.integration.test_auth_and_authorization import FIXTURE_DECK_ID
from tests.integration.test_auth_and_authorization import (
    api_client as owned_client_fixture,
)
from tests.integration.test_learning_cards import insert_deck
from tests.integration.test_rate_limit_http import (
    assert_mcp_limited,
    assert_rest_limited,
    assistant_call,
    install_limiter,
    mcp_search,
    rest_search,
)
from tests.integration.test_semantic_search import add_indexed_card

api_client = owned_client_fixture
pytestmark = [
    pytest.mark.integration,
    pytest.mark.skipif(
        os.getenv("RUN_POSTGRES_INTEGRATION_TESTS") != "1",
        reason="PostgreSQL tests are opt-in",
    ),
]

OWNER = 731902861
OTHER_SUBJECT = "attacker-google-subject"
QUERY = "PRIVATE_QUERY café"
ARGS = {"query": QUERY, "target_language": "en", "deck_id": FIXTURE_DECK_ID}
VECTOR = [0.123456789123] + [0.0] * (DIMENSIONS - 1)
CONSENT_PATH = "/v1/me/genai-consent"
CACHE_SIZE = "QUERY_EMBEDDING_CACHE_MAX_ENTRIES"
CACHE_TTL = "QUERY_EMBEDDING_CACHE_TTL_SECONDS"
DENIED = {"error": "genai_consent_required"}


@pytest.fixture(autouse=True)
def configure_fakes(monkeypatch, request):
    monkeypatch.setitem(Settings.model_config, "env_file", None)
    for name in (CACHE_SIZE, CACHE_TTL):
        monkeypatch.delenv(name, raising=False)
    for name, value in getattr(request, "param", {}).items():
        monkeypatch.setenv(name, value)
    monkeypatch.setenv("GOOGLE_ALLOWED_EMAILS", "")
    monkeypatch.setenv("VERTEX_PROJECT_ID", "synthetic-project")
    monkeypatch.setenv("GENERATION_MODEL", "fake-v1")
    monkeypatch.setenv("SEARCH_RATE_LIMIT_PER_USER", "30")
    monkeypatch.setenv("SEARCH_RATE_LIMIT_WINDOW_SECONDS", "60")
    embedding = Mock()
    embedding.query_embedding.return_value = VECTOR
    monkeypatch.setattr(main, "VertexEmbeddingProvider", lambda: embedding)
    monkeypatch.setattr(main, "VertexGenerationProvider", Mock(return_value=Mock()))


@pytest.fixture
def query_embedding(api_client):
    return api_client.app.state.embedding_provider.query_embedding


@pytest.fixture
def indexed_owner(api_client, migrated_database_engine):
    owner = owner_id(migrated_database_engine, "fixture-google-subject")
    add_indexed_card(
        migrated_database_engine, owner, FIXTURE_DECK_ID, "PRIVATE_CARD", VECTOR
    )
    return access_headers(api_client, "fixture-token"), owner


@pytest.fixture
def other_owner(api_client, migrated_database_engine):
    engine = migrated_database_engine
    with engine.begin() as connection:
        connection.execute(
            text(
                "INSERT INTO users (id, google_subject, normalized_email) "
                "OVERRIDING SYSTEM VALUE "
                "VALUES (:id, :subject, 'attacker@example.test')"
            ),
            {"id": OWNER, "subject": OTHER_SUBJECT},
        )
    headers = access_headers(api_client, "attacker-token")
    deck = insert_deck(engine, owner_id=OWNER)
    add_indexed_card(engine, OWNER, deck, "Other owner's card", VECTOR)
    return headers, {**ARGS, "deck_id": str(deck)}


def search(client, headers, args=ARGS):
    result = rest_search(client, headers, args)
    assert result.status_code == 200, result.json()
    assert result.json()["items"]
    return result.json()


def terms(result):
    return {item["term"] for item in result["items"]}


def embedding_events(output):
    events = [json.loads(line) for line in output.splitlines() if line.startswith("{")]
    return [event for event in events if event.get("event") == "search_embedding"]


@pytest.mark.parametrize(
    "repeat", [QUERY, "  PRIVATE_QUERY cafe\u0301  "], ids=["same", "trim-nfc"]
)
def test_rest_reuses_normalized_query_embedding(
    api_client, indexed_owner, query_embedding, repeat
):
    headers, _ = indexed_owner
    first = search(api_client, headers)
    assert search(api_client, headers, {**ARGS, "query": repeat}) == first
    query_embedding.assert_called_once()
    assert query_embedding.call_args.args == (QUERY,)

    search(api_client, headers, {**ARGS, "query": f"{QUERY} other"})
    assert query_embedding.call_count == 2


def test_rest_assistant_json_sse_and_mcp_share_cache(
    api_client, indexed_owner, query_embedding, capsys
):
    headers, _ = indexed_owner
    initial = search(api_client, headers)
    for stream in (False, True):
        outputs, summaries = assistant_call(
            api_client, headers, [("search_cards", ARGS)], stream=stream
        )
        assert terms(outputs[0]) == terms(initial)
        assert summaries[0]["status"] == "ok"
    mcp = mcp_search(api_client, headers, ARGS)
    assert mcp["isError"] is False
    assert terms(mcp["structuredContent"]) == terms(initial)
    query_embedding.assert_called_once()
    assert query_embedding.call_args.args == (QUERY,)

    assert embedding_events(capsys.readouterr().out) == [
        {
            "event": "search_embedding",
            "entry": entry,
            "tool": "search_cards",
            "embedding_cache": state,
        }
        for entry, state in [
            ("rest_semantic_search", "miss"),
            ("assistant_tool", "hit"),
            ("assistant_tool", "hit"),
            ("mcp_tool", "hit"),
        ]
    ]


def test_embedding_failure_is_not_cached(api_client, indexed_owner, query_embedding):
    headers, _ = indexed_owner
    query_embedding.side_effect = [EmbeddingFailure("provider_timeout"), VECTOR, VECTOR]

    failure = rest_search(api_client, headers, ARGS)
    assert failure.status_code == 503
    assert failure.json()["error"]["code"] == "semantic_search_provider_unavailable"
    recovered = search(api_client, headers)
    assert search(api_client, headers) == recovered
    assert query_embedding.call_count == 2


def test_owner_isolation_and_cache_hit_ranks_current_owned_cards(
    api_client, indexed_owner, other_owner, query_embedding, migrated_database_engine
):
    headers, owner = indexed_owner
    other_headers, other_args = other_owner
    all_decks = {"query": QUERY, "target_language": "en"}
    assert terms(search(api_client, headers, all_decks)) == {"PRIVATE_CARD"}

    foreign_deck = rest_search(api_client, other_headers, ARGS)
    assert foreign_deck.status_code == 404
    assert foreign_deck.json()["error"]["code"] == "deck_not_found"
    query_embedding.assert_called_once()

    assert terms(search(api_client, other_headers, all_decks)) == {"Other owner's card"}
    assert query_embedding.call_count == 2

    add_indexed_card(
        migrated_database_engine, owner, FIXTURE_DECK_ID, "New card", VECTOR
    )
    assert terms(search(api_client, headers, all_decks)) == {"PRIVATE_CARD", "New card"}
    assert terms(search(api_client, other_headers, other_args)) == {
        "Other owner's card"
    }
    assert query_embedding.call_count == 2


def test_withdrawal_purges_only_the_callers_cache_entries(
    api_client, indexed_owner, other_owner, query_embedding, migrated_database_engine
):
    headers, owner = indexed_owner
    other_headers, other_args = other_owner
    search(api_client, headers)
    other_result = search(api_client, other_headers, other_args)
    assert query_embedding.call_count == 2

    assert api_client.delete(CONSENT_PATH, headers=headers).status_code == 200
    assert api_client.put(CONSENT_PATH, headers=headers).status_code == 200
    # Withdrawal also deletes owned card embeddings. Restore coverage for ranking.
    add_indexed_card(
        migrated_database_engine, owner, FIXTURE_DECK_ID, "Reindexed card", VECTOR
    )
    assert terms(search(api_client, headers)) == {"Reindexed card"}
    assert query_embedding.call_count == 3
    assert search(api_client, other_headers, other_args) == other_result
    assert query_embedding.call_count == 3


@pytest.mark.parametrize("configure_fakes", [{CACHE_SIZE: "0"}], indirect=True)
def test_zero_capacity_disables_cache_and_cache_event(
    api_client, indexed_owner, query_embedding, capsys
):
    headers, _ = indexed_owner
    assert search(api_client, headers) == search(api_client, headers)
    assert query_embedding.call_count == 2
    assert api_client.app.state.settings.query_embedding_cache_max_entries == 0
    assert embedding_events(capsys.readouterr().out) == []


@pytest.mark.parametrize("configure_fakes", [{CACHE_TTL: "3"}], indirect=True)
def test_expired_embedding_fetches_again(api_client, indexed_owner, query_embedding):
    from app.embedding_cache import QueryEmbeddingCache

    headers, _ = indexed_owner
    state = api_client.app.state
    assert isinstance(state.query_embedding_cache, QueryEmbeddingCache)
    now = [10.0]
    state.query_embedding_cache = QueryEmbeddingCache(
        state.settings, clock=lambda: now[0]
    )
    first = search(api_client, headers)
    now[0] = 12.999
    assert search(api_client, headers) == first
    query_embedding.assert_called_once()
    now[0] = 13.0
    assert search(api_client, headers) == first
    assert query_embedding.call_count == 2


@pytest.mark.parametrize("configure_fakes", [{CACHE_SIZE: "1"}], indirect=True)
def test_capacity_eviction_fetches_again(api_client, indexed_owner, query_embedding):
    headers, _ = indexed_owner
    first = search(api_client, headers)
    assert search(api_client, headers) == first
    query_embedding.assert_called_once()

    search(api_client, headers, {**ARGS, "query": "another query"})
    assert search(api_client, headers) == first
    assert query_embedding.call_count == 3


def test_cache_hit_consumes_search_budget(
    api_client, indexed_owner, query_embedding, capsys
):
    headers, _ = indexed_owner
    first = search(api_client, headers)
    # Give the owner one fresh token while preserving the primed cache.
    install_limiter(api_client, search_rate_limit_per_user=1)
    capsys.readouterr()

    assert search(api_client, headers) == first
    assert_rest_limited(rest_search(api_client, headers, ARGS), 60)
    query_embedding.assert_called_once()
    assert embedding_events(capsys.readouterr().out) == [
        {
            "event": "search_embedding",
            "entry": "rest_semantic_search",
            "tool": "search_cards",
            "embedding_cache": "hit",
        },
    ]


def test_mcp_cache_hits_consume_shared_search_budget(
    api_client, indexed_owner, query_embedding
):
    headers, _ = indexed_owner
    assert api_client.app.state.query_embedding_cache.enabled
    install_limiter(api_client, search_rate_limit_per_user=3)
    first = search(api_client, headers)

    for _ in range(2):
        result = mcp_search(api_client, headers, ARGS)
        assert result["isError"] is False
        assert terms(result["structuredContent"]) == terms(first)

    assert_mcp_limited(mcp_search(api_client, headers, ARGS))
    query_embedding.assert_called_once()


def test_consent_denial_does_not_touch_existing_entry(
    api_client, indexed_owner, query_embedding, migrated_database_engine, monkeypatch
):
    headers, owner = indexed_owner
    search(api_client, headers)
    cache = api_client.app.state.query_embedding_cache
    assert cache.get(owner, QUERY) == VECTOR
    get = Mock(wraps=cache.get)
    put = Mock(wraps=cache.put)
    monkeypatch.setattr(type(cache), "get", get)
    monkeypatch.setattr(type(cache), "put", put)
    # Simulate stale cache state without triggering withdrawal's purge.
    with migrated_database_engine.begin() as connection:
        connection.execute(
            text("UPDATE users SET genai_consent_at = NULL WHERE id = :id"),
            {"id": owner},
        )

    denied = rest_search(api_client, headers, ARGS)
    assert denied.status_code == 403
    assert denied.json()["error"]["code"] == DENIED["error"]
    mcp = mcp_search(api_client, headers, ARGS)
    assert mcp["isError"] is True
    assert mcp["structuredContent"] == DENIED
    for path in (PATH, f"{PATH}/stream"):
        denied = api_client.post(path, headers=headers, json=BODY)
        assert denied.status_code == 403
        assert denied.json()["error"]["code"] == DENIED["error"]
    get.assert_not_called()
    put.assert_not_called()
    query_embedding.assert_called_once()


def test_cache_events_and_logs_exclude_private_data(
    api_client, other_owner, query_embedding, capsys, caplog, migrated_database_engine
):
    headers, args = other_owner
    add_indexed_card(
        migrated_database_engine, OWNER, args["deck_id"], "PRIVATE_CARD", VECTOR
    )
    capsys.readouterr()
    caplog.clear()

    with caplog.at_level(logging.DEBUG):
        first = search(api_client, headers, args)
        assert "PRIVATE_CARD" in terms(first)
        assert search(api_client, headers, args) == first
        for stream in (False, True):
            outputs, summaries = assistant_call(
                api_client, headers, [("search_cards", args)], stream=stream
            )
            assert terms(outputs[0]) == terms(first)
            assert summaries[0]["status"] == "ok"
        mcp = mcp_search(api_client, headers, args)
        assert mcp["isError"] is False
        assert terms(mcp["structuredContent"]) == terms(first)
    logs = capsys.readouterr()
    query_hash = hashlib.sha256(QUERY.encode()).hexdigest()
    for output in (logs.out, logs.err, caplog.text):
        for private in (
            "PRIVATE_QUERY",
            "PRIVATE_CARD",
            headers["Authorization"].removeprefix("Bearer "),
            str(OWNER),
            query_hash,
            str(VECTOR[0]),
        ):
            assert private not in output
    assert embedding_events(logs.out) == [
        {
            "event": "search_embedding",
            "entry": entry,
            "tool": "search_cards",
            "embedding_cache": status,
        }
        for entry, status in [
            ("rest_semantic_search", "miss"),
            ("rest_semantic_search", "hit"),
            ("assistant_tool", "hit"),
            ("assistant_tool", "hit"),
            ("mcp_tool", "hit"),
        ]
    ]
    query_embedding.assert_called_once()
