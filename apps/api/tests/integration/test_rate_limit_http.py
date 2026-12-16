"""Per-owner rate limits through the REST, assistant and HTTP MCP entry points."""

import hashlib
import json
import logging
import os
from types import SimpleNamespace
from unittest.mock import Mock

import pytest
from sqlalchemy import text

from app import main
from app.config import Settings
from app.generation import GenerationResult
from app.rate_limit import MCP_READ_TOOLS, SEARCH, RateLimiter
from app.semantic_text import DIMENSIONS
from tests.integration.auth_helpers import access_headers
from tests.integration.test_assistant_http_boundaries import BODY, PATH, tool_result
from tests.integration.test_assistant_mcp_http import call_tool, rpc, rpc_result
from tests.integration.test_assistant_mcp_rls import owner_id
from tests.integration.test_auth_and_authorization import (
    FIXTURE_DECK_ID,
)
from tests.integration.test_auth_and_authorization import (
    api_client as owned_client_fixture,
)
from tests.integration.test_learning_cards import insert_deck
from tests.integration.test_semantic_search import add_indexed_card

api_client = owned_client_fixture
pytestmark = [
    pytest.mark.integration,
    pytest.mark.skipif(
        os.getenv("RUN_POSTGRES_INTEGRATION_TESTS") != "1",
        reason="PostgreSQL tests are opt-in",
    ),
]

SEARCH_PATH = "/v1/cards/semantic-search"
QUERY = "PRIVATE_QUERY harbor"
SEARCH_ARGS = {"query": QUERY, "target_language": "en", "deck_id": FIXTURE_DECK_ID}
READ_TOOLS = ("get_due_cards", "get_review_stats")
READ_ARGS = {"target_language": "en"}
VECTOR = [1.0] + [0.0] * (DIMENSIONS - 1)
LIMITED = {"error": "rate_limited"}


@pytest.fixture(autouse=True)
def configure_fakes(monkeypatch):
    # This runs before the migration and lifespan both load settings.
    monkeypatch.setitem(Settings.model_config, "env_file", None)
    for name in (
        "SEARCH_RATE_LIMIT_PER_USER",
        "SEARCH_RATE_LIMIT_WINDOW_SECONDS",
        "MCP_TOOL_RATE_LIMIT_PER_USER",
        "MCP_TOOL_RATE_LIMIT_WINDOW_SECONDS",
        "PROPOSE_CARDS_RATE_LIMIT_PER_USER",
        "PROPOSE_CARDS_RATE_LIMIT_WINDOW_SECONDS",
    ):
        monkeypatch.delenv(name, raising=False)
    monkeypatch.setenv("QUERY_EMBEDDING_CACHE_MAX_ENTRIES", "0")
    monkeypatch.setenv("GOOGLE_ALLOWED_EMAILS", "")
    monkeypatch.setenv("VERTEX_PROJECT_ID", "synthetic-project")
    monkeypatch.setenv("GENERATION_MODEL", "fake-v1")
    embedding = Mock()
    embedding.query_embedding.return_value = VECTOR
    generation = Mock()
    monkeypatch.setattr(main, "VertexEmbeddingProvider", lambda: embedding)
    monkeypatch.setattr(main, "VertexGenerationProvider", lambda: generation)


@pytest.fixture
def indexed_owner(api_client, migrated_database_engine):
    engine = migrated_database_engine
    owner = owner_id(engine, "fixture-google-subject")
    add_indexed_card(engine, owner, FIXTURE_DECK_ID, "PRIVATE_CARD", VECTOR)
    return access_headers(api_client, "fixture-token")


def install_limiter(client, **overrides):
    state = client.app.state
    assert isinstance(state.rate_limiter, RateLimiter)
    settings = state.settings.model_copy(update=overrides)
    now = [0.0]
    state.rate_limiter = RateLimiter(settings, clock=lambda: now[0])
    return now


def freeze_lifespan_limiter(client, monkeypatch):
    from app.rate_limit import PROPOSE_CARDS

    state = client.app.state
    limiter = state.rate_limiter
    assert isinstance(limiter, RateLimiter)
    settings = state.settings
    assert limiter._budgets == {
        SEARCH: (
            settings.search_rate_limit_per_user,
            settings.search_rate_limit_window_seconds,
        ),
        MCP_READ_TOOLS: (
            settings.mcp_tool_rate_limit_per_user,
            settings.mcp_tool_rate_limit_window_seconds,
        ),
        PROPOSE_CARDS: (
            settings.propose_cards_rate_limit_per_user,
            settings.propose_cards_rate_limit_window_seconds,
        ),
    }
    monkeypatch.setattr(limiter, "_clock", lambda: 0.0)
    return limiter


def rest_search(client, headers, args=SEARCH_ARGS):
    return client.post(SEARCH_PATH, headers=headers, json=args)


def mcp_search(client, headers, args=SEARCH_ARGS):
    return call_tool(client, headers, "search_cards", args)


def assert_rest_limited(response, retry_after):
    assert response.status_code == 429
    assert response.json()["error"]["code"] == "rate_limited"
    assert response.json()["error"]["retryable"] is True
    assert response.headers["Retry-After"] == str(retry_after)


def assert_mcp_limited(result):
    # call_tool has already asserted HTTP 200 and a JSON-RPC result.
    assert result["isError"] is True
    assert result["structuredContent"] == LIMITED
    (content,) = result["content"]
    assert content["type"] == "text"
    assert json.loads(content["text"]) == LIMITED


def assistant_call(client, headers, calls, *, stream=False):
    provider = client.app.state.generation_provider
    provider.reset_mock()
    final_requests = []

    async def stream_answer(request, **_options):
        final_requests.append(request)
        yield SimpleNamespace(text="Done.", usage=None)

    provider.generate.side_effect = [
        tool_result(calls),
        GenerationResult(text="Done."),
    ]
    provider.stream.side_effect = stream_answer

    response = client.post(
        f"{PATH}/stream" if stream else PATH, headers=headers, json=BODY
    )
    assert response.status_code == 200
    if stream:
        assert response.headers["content-type"].startswith("text/event-stream")
        (done,) = [
            frame
            for frame in response.text.split("\n\n")
            if frame.startswith("event: done\n")
        ]
        summaries = json.loads(done.split("\ndata: ", 1)[1])["tool_calls"]
        (final_request,) = final_requests
    else:
        summaries = response.json()["tool_calls"]
        final_request = provider.generate.call_args_list[1].args[0]

    outputs = [
        part["functionResponse"]["response"]
        for part in final_request.contents[-1]["parts"]
    ]
    return outputs, summaries


def test_rest_default_search_capacity_and_retry_after(
    api_client, indexed_owner, monkeypatch
):
    freeze_lifespan_limiter(api_client, monkeypatch)
    query_embedding = api_client.app.state.embedding_provider.query_embedding

    for _ in range(30):
        response = rest_search(api_client, indexed_owner)
        assert response.status_code == 200
        assert response.json()["indexed_count"] > 0
    assert query_embedding.call_count == 30

    assert_rest_limited(rest_search(api_client, indexed_owner), 2)
    assert query_embedding.call_count == 30


def test_rest_search_budget_is_shared_with_mcp(api_client, indexed_owner):
    install_limiter(api_client, search_rate_limit_per_user=1)
    assert rest_search(api_client, indexed_owner).status_code == 200
    assert_mcp_limited(mcp_search(api_client, indexed_owner))
    api_client.app.state.embedding_provider.query_embedding.assert_called_once()


@pytest.mark.parametrize("stream", [False, True], ids=["json", "sse"])
def test_rest_search_budget_is_shared_with_assistant(
    api_client, indexed_owner, stream, monkeypatch
):
    limiter = freeze_lifespan_limiter(api_client, monkeypatch)
    monkeypatch.setitem(limiter._budgets, SEARCH, (2, 60))
    outputs, summaries = assistant_call(
        api_client, indexed_owner, [("search_cards", SEARCH_ARGS)], stream=stream
    )
    assert outputs[0]["items"]
    assert summaries[0]["status"] == "ok"
    assert rest_search(api_client, indexed_owner).status_code == 200
    assert_rest_limited(rest_search(api_client, indexed_owner), 30)
    assert api_client.app.state.embedding_provider.query_embedding.call_count == 2
    api_client.app.state.embedding_provider.query_embedding.reset_mock()

    install_limiter(api_client, search_rate_limit_per_user=1)
    assert rest_search(api_client, indexed_owner).status_code == 200

    outputs, summaries = assistant_call(
        api_client, indexed_owner, [("search_cards", SEARCH_ARGS)], stream=stream
    )
    assert outputs == [LIMITED]
    (summary,) = summaries
    assert summary["name"] == "search_cards"
    # The summary uses the existing failure status and a specific result code.
    assert summary["status"] == "tool_unavailable"
    assert summary["result_code"] == "rate_limited"
    api_client.app.state.embedding_provider.query_embedding.assert_called_once()


def test_mcp_search_consumes_the_rest_search_budget(api_client, indexed_owner):
    install_limiter(api_client, search_rate_limit_per_user=1)
    assert mcp_search(api_client, indexed_owner)["isError"] is False
    assert_rest_limited(rest_search(api_client, indexed_owner), 60)
    api_client.app.state.embedding_provider.query_embedding.assert_called_once()


def test_search_isolates_owners_and_recovers_after_refill(
    api_client, indexed_owner, migrated_database_engine
):
    other_headers = access_headers(api_client, "attacker-token")
    engine = migrated_database_engine
    other_owner = owner_id(engine, "attacker-google-subject")
    other_deck = insert_deck(engine, owner_id=other_owner)
    add_indexed_card(engine, other_owner, other_deck, "Other card", VECTOR)
    now = install_limiter(api_client, search_rate_limit_per_user=1)

    assert rest_search(api_client, indexed_owner).status_code == 200
    assert_rest_limited(rest_search(api_client, indexed_owner), 60)
    other_response = rest_search(
        api_client, other_headers, {**SEARCH_ARGS, "deck_id": str(other_deck)}
    )
    assert other_response.status_code == 200
    assert other_response.json()["items"]

    now[0] = 60.1
    assert rest_search(api_client, indexed_owner).status_code == 200
    assert api_client.app.state.embedding_provider.query_embedding.call_count == 3


def test_mcp_reads_share_default_capacity_and_budgets_are_independent(
    api_client, indexed_owner, monkeypatch
):
    limiter = freeze_lifespan_limiter(api_client, monkeypatch)
    headers = indexed_owner
    for attempt in range(60):
        name = READ_TOOLS[attempt % len(READ_TOOLS)]
        assert call_tool(api_client, headers, name, READ_ARGS)["isError"] is False
    for name in READ_TOOLS:
        assert_mcp_limited(call_tool(api_client, headers, name, READ_ARGS))
    tools = rpc_result(rpc(api_client, "tools/list", headers))["tools"]
    assert {tool["name"] for tool in tools} == {
        *READ_TOOLS,
        "search_cards",
        "propose_cards",
    }

    monkeypatch.setitem(limiter._budgets, SEARCH, (1, 60))
    assert mcp_search(api_client, headers)["isError"] is False
    assert_mcp_limited(mcp_search(api_client, headers))

    # A fresh limiter isolates the reverse direction too.
    install_limiter(api_client, search_rate_limit_per_user=1)
    assert mcp_search(api_client, headers)["isError"] is False
    assert_mcp_limited(mcp_search(api_client, headers))
    for name in READ_TOOLS:
        assert call_tool(api_client, headers, name, READ_ARGS)["isError"] is False


def test_assistant_reads_are_exempt_from_exhausted_mcp_budget(
    api_client, indexed_owner
):
    install_limiter(api_client, mcp_tool_rate_limit_per_user=1)
    headers = indexed_owner
    tools = rpc_result(rpc(api_client, "tools/list", headers))["tools"]
    assert {tool["name"] for tool in tools} == {
        *READ_TOOLS,
        "search_cards",
        "propose_cards",
    }
    assert call_tool(api_client, headers, READ_TOOLS[0], READ_ARGS)["isError"] is False
    assert_mcp_limited(call_tool(api_client, headers, READ_TOOLS[1], READ_ARGS))

    outputs, summaries = assistant_call(
        api_client, headers, [(name, READ_ARGS) for name in READ_TOOLS]
    )
    assert len(outputs) == len(summaries) == 2
    assert all("error" not in output for output in outputs)
    assert [summary["name"] for summary in summaries] == list(READ_TOOLS)
    assert all(summary["status"] == "ok" for summary in summaries)


@pytest.mark.parametrize("headers", [{}, {"Authorization": "Bearer invalid-token"}])
def test_unauthenticated_requests_never_check_budgets(api_client, monkeypatch, headers):
    install_limiter(api_client)
    limiter = api_client.app.state.rate_limiter
    check = Mock(wraps=limiter.check)
    monkeypatch.setattr(type(limiter), "check", check)

    assert rest_search(api_client, headers).status_code == 401
    for name, args in (("search_cards", SEARCH_ARGS), ("get_due_cards", READ_ARGS)):
        response = rpc(api_client, "tools/call", headers, name=name, arguments=args)
        assert response.status_code == 401
    check.assert_not_called()


def test_invalid_mcp_read_arguments_do_not_consume_budget(api_client, indexed_owner):
    install_limiter(api_client, mcp_tool_rate_limit_per_user=1)
    invalid = call_tool(
        api_client,
        indexed_owner,
        "get_due_cards",
        {"target_language": "invalid"},
    )
    assert invalid["isError"] is True
    assert invalid["structuredContent"] == {"error": "invalid_tool_call"}
    assert (
        call_tool(api_client, indexed_owner, "get_review_stats", READ_ARGS)["isError"]
        is False
    )
    assert_mcp_limited(call_tool(api_client, indexed_owner, "get_due_cards", READ_ARGS))


def test_consent_and_early_empty_search_preserve_capacity(
    api_client, indexed_owner, migrated_database_engine
):
    install_limiter(api_client, search_rate_limit_per_user=1)
    headers = indexed_owner
    query_embedding = api_client.app.state.embedding_provider.query_embedding
    assert api_client.delete("/v1/me/genai-consent", headers=headers).status_code == 200
    assert api_client.put("/v1/me/genai-consent", headers=headers).status_code == 200
    empty = rest_search(api_client, headers)
    assert empty.status_code == 200
    assert empty.json()["index_status"] == "empty"
    assert empty.json()["items"] == []
    query_embedding.assert_not_called()

    engine = migrated_database_engine
    owner = owner_id(engine, "fixture-google-subject")
    add_indexed_card(engine, owner, FIXTURE_DECK_ID, "Refreshed card", VECTOR)
    # Keep the ready embedding while removing consent so coverage cannot mask a debit.
    with engine.begin() as connection:
        connection.execute(
            text("UPDATE users SET genai_consent_at = NULL WHERE id = :id"),
            {"id": owner},
        )
    denied = rest_search(api_client, headers)
    assert denied.status_code == 403
    assert denied.json()["error"]["code"] == "genai_consent_required"
    denied_tool = mcp_search(api_client, headers)
    assert denied_tool["isError"] is True
    assert denied_tool["structuredContent"] == {"error": "genai_consent_required"}

    denied_assistant = api_client.post(PATH, headers=headers, json=BODY)
    assert denied_assistant.status_code == 403
    assert denied_assistant.json()["error"]["code"] == "genai_consent_required"
    query_embedding.assert_not_called()

    assert api_client.put("/v1/me/genai-consent", headers=headers).status_code == 200
    assert rest_search(api_client, headers).status_code == 200
    assert_rest_limited(rest_search(api_client, headers), 60)
    query_embedding.assert_called_once()


def test_zero_budgets_keep_all_entry_points_available(api_client, indexed_owner):
    install_limiter(
        api_client,
        search_rate_limit_per_user=0,
        mcp_tool_rate_limit_per_user=0,
    )
    headers = indexed_owner
    for _ in range(2):
        assert rest_search(api_client, headers).status_code == 200
        assert mcp_search(api_client, headers)["isError"] is False
        for name in READ_TOOLS:
            assert call_tool(api_client, headers, name, READ_ARGS)["isError"] is False
        outputs, _ = assistant_call(
            api_client, headers, [("search_cards", SEARCH_ARGS)]
        )
        assert "error" not in outputs[0]
    assert api_client.app.state.embedding_provider.query_embedding.call_count == 6


def test_limited_requests_keep_private_data_out_of_logs(
    api_client, migrated_database_engine, capsys, caplog
):
    engine = migrated_database_engine
    # A distinct numeric value can be checked even in unstructured log lines.
    owner = 731902861
    with engine.begin() as connection:
        connection.execute(
            text(
                "INSERT INTO users (id, google_subject, normalized_email) "
                "OVERRIDING SYSTEM VALUE "
                "VALUES (:id, 'attacker-google-subject', 'attacker@example.test')"
            ),
            {"id": owner},
        )
    headers = access_headers(api_client, "attacker-token")
    deck = insert_deck(engine, owner_id=owner)
    add_indexed_card(engine, owner, deck, "PRIVATE_CARD", VECTOR)
    args = {**SEARCH_ARGS, "deck_id": str(deck)}
    install_limiter(
        api_client, search_rate_limit_per_user=1, mcp_tool_rate_limit_per_user=1
    )

    capsys.readouterr()
    caplog.clear()
    captured = []

    def assert_events(*expected):
        logs = capsys.readouterr()
        captured.extend(logs)
        assert rate_limit_events(logs.out) == list(expected)

    search_event = {"event": "rate_limited", "tool": "search_cards", "budget": SEARCH}
    with caplog.at_level(logging.DEBUG):
        allowed = mcp_search(api_client, headers, args)
        assert allowed["isError"] is False
        assert allowed["structuredContent"]["items"][0]["term"] == "PRIVATE_CARD"
        assert_events()
        assert (
            call_tool(api_client, headers, READ_TOOLS[0], READ_ARGS)["isError"] is False
        )
        assert_events()

        assert_mcp_limited(mcp_search(api_client, headers, args))
        assert_events({**search_event, "entry": "mcp_tool"})
        assert_rest_limited(rest_search(api_client, headers, args), 60)
        assert_events({**search_event, "entry": "rest_semantic_search"})
        for stream in (False, True):
            outputs, _ = assistant_call(
                api_client, headers, [("search_cards", args)], stream=stream
            )
            assert outputs == [LIMITED]
            assert_events({**search_event, "entry": "assistant_tool"})
        denied_read = rpc(
            api_client, "tools/call", headers, name=READ_TOOLS[1], arguments=READ_ARGS
        )
        assert_mcp_limited(rpc_result(denied_read))
        assert_events(
            {
                "event": "rate_limited",
                "entry": "mcp_tool",
                "tool": READ_TOOLS[1],
                "budget": MCP_READ_TOOLS,
                "request_id": denied_read.headers["X-Request-ID"],
            }
        )

    token = headers["Authorization"].removeprefix("Bearer ")
    query_hash = hashlib.sha256(QUERY.encode()).hexdigest()
    for output in (*captured, caplog.text):
        for private in (token, "PRIVATE_QUERY", "PRIVATE_CARD", str(owner), query_hash):
            assert private not in output


def rate_limit_events(output):
    events = [json.loads(line) for line in output.splitlines() if line.startswith("{")]
    return [event for event in events if event.get("event") == "rate_limited"]


def test_openapi_includes_rate_limited_in_assistant_result_codes():
    schemas = main.create_app().openapi()["components"]["schemas"]
    alternatives = schemas["ToolCallSummary"]["properties"]["result_code"]["anyOf"]
    assert any("rate_limited" in item.get("enum", []) for item in alternatives)
