"""Debug details from scripted assistant runs without database or model access."""

import asyncio
import json
import time
from copy import deepcopy
from dataclasses import replace
from unittest.mock import Mock
from uuid import uuid4

import pytest

from app.assistant.clarification import ask_clarification
from app.assistant.loop import (
    PendingAnswer,
    emit_run_completed,
    run_assistant,
    summarize_result,
)
from app.assistant.propose import ProposalResult
from app.assistant.sse import AssistantSSE, stream_events
from app.assistant.tools import AssistantDeadlineExceeded
from app.errors import ApiError
from app.generation import GenerationFailure, GenerationStreamChunk, GenerationUsage
from app.main import create_app
from app.writes import CardFields
from tests.unit.test_assistant_ask_clarification import ARGS, history_questions
from tests.unit.test_assistant_contracts import call, result, settings
from tests.unit.test_assistant_propose_cards import CARD, proposal

REQUEST_ID = "debug-test"
MESSAGES = [{"role": "user", "content": "PRIVATE_INPUT"}]
PROPOSE = call("propose_cards", **proposal())
FINAL_TEXT = result([{"text": "Draft response"}])
STEP_KEYS = {"step", "tools_disabled", "status", "tool_names", "final_reason", "usage"}


def run(script, execute, *, messages=MESSAGES, prepare_final=False, **changes):
    provider = Mock()
    provider.generate.side_effect = script
    response = run_assistant(
        messages=messages,
        settings=settings(**changes),
        provider=provider,
        execute=execute,
        request_id=REQUEST_ID,
        prepare_final=prepare_final,
    )
    return response, provider


def deck():
    return {"id": str(uuid4()), "title": "PRIVATE_DECK", "target_language": "en"}


def needs_deck():
    return {"status": "needs_deck", "decks": [deck() for _ in range(3)]}


def successful_proposal():
    return ProposalResult(
        deck=deck(),
        drafts=[
            CardFields(term="PRIVATE_TERM", meaning="PRIVATE_MEANING"),
            CardFields(term="PRIVATE_OTHER_TERM", meaning="PRIVATE_OTHER_MEANING"),
        ],
        warnings=[
            {
                "code": "duplicate_term",
                "term": "PRIVATE_TERM",
                "draft_index": 0,
                "existing_card_ids": [str(uuid4())],
            }
        ],
    )


def operational_events(capsys, event_name):
    captured = capsys.readouterr()
    assert "PRIVATE" not in captured.out + captured.err
    return [
        event
        for line in captured.out.splitlines()
        if (event := json.loads(line))["event"] == event_name
    ]


def assert_summary(summary, *, status, code, counts=None, warnings=None):
    assert summary.status == status
    assert summary.result_code == code
    assert summary.counts == counts
    assert summary.warning_codes == warnings


def test_needs_deck_summary_preserves_function_response():
    output = needs_deck()
    expected_output = deepcopy(output)
    response, provider = run([result([PROPOSE]), FINAL_TEXT], Mock(return_value=output))
    request = provider.generate.call_args_list[1].args[0]
    assert request.contents[-1]["parts"] == [
        {"functionResponse": {"name": "propose_cards", "response": expected_output}}
    ]
    assert set(request.contents[-1]["parts"][0]["functionResponse"]["response"]) == {
        "status",
        "decks",
    }
    (summary,) = response.tool_calls
    assert_summary(
        summary, status="ok", code="needs_deck", counts={"deck_option_count": 3}
    )


def test_successful_proposal_summarizes_warning_without_private_text(capsys):
    response, _ = run(
        [result([PROPOSE]), FINAL_TEXT], Mock(return_value=successful_proposal())
    )
    assert "PRIVATE" not in response.model_dump_json()
    operational_events(capsys, "assistant_step")
    (summary,) = response.tool_calls
    assert_summary(
        summary,
        status="ok",
        code="ok",
        counts={"card_count": 2, "warning_count": 1},
        warnings=["duplicate_term"],
    )


@pytest.mark.parametrize(
    ("output_error", "code"),
    [
        ("deck_not_found", "deck_not_found"),
        ("deck_archived", "deck_archived"),
        ("PRIVATE_UNKNOWN_ERROR", None),
        ("ok", None),
        ("needs_deck", None),
        (5, None),
        (None, None),
        (["x"], None),
    ],
)
def test_executor_error_result_code(output_error, code):
    execute = Mock(return_value={"error": output_error})
    response, provider = run([result([PROPOSE]), FINAL_TEXT], execute)
    execute.assert_called_once()
    assert "PRIVATE" not in response.model_dump_json()
    request = provider.generate.call_args_list[1].args[0]
    assert request.contents[-1]["parts"] == [
        {
            "functionResponse": {
                "name": "propose_cards",
                "response": {"error": output_error},
            }
        }
    ]
    (summary,) = response.tool_calls
    assert_summary(summary, status="invalid_call", code=code)


@pytest.mark.parametrize(
    ("calls", "status", "code"),
    [
        pytest.param(
            [call("propose_cards", cards=[CARD] * 21)],
            "invalid_call",
            "too_many_cards",
            id="too-many-cards",
        ),
        pytest.param(
            [call("PRIVATE_UNKNOWN_TOOL")],
            "invalid_call",
            "invalid_tool_call",
            id="unknown-tool",
        ),
        pytest.param(
            [call(owner_id=99)], "invalid_call", "invalid_tool_call", id="invalid-args"
        ),
        pytest.param(
            [call(), call()],
            "too_many_calls",
            "too_many_tool_calls",
            id="oversized-batch",
        ),
    ],
)
def test_rejected_calls_have_result_codes(calls, status, code):
    execute = Mock()
    response, _ = run([result(calls), FINAL_TEXT], execute, assistant_max_tool_calls=1)
    execute.assert_not_called()
    assert [summary.status for summary in response.tool_calls] == [status] * len(calls)
    assert [summary.result_code for summary in response.tool_calls] == [code] * len(
        calls
    )


def test_repeat_proposal_on_final_step_logs_rejection_code(capsys):
    response, _ = run(
        [result([PROPOSE]), result([PROPOSE, call()])], Mock(return_value=needs_deck())
    )
    _, repeated, disabled = response.tool_calls
    assert_summary(repeated, status="too_many_calls", code="too_many_tool_calls")
    assert_summary(disabled, status="tools_disabled", code=None)
    _, final = operational_events(capsys, "assistant_step")
    assert final["tool_results"] == [
        {
            "name": "propose_cards",
            "status": "too_many_calls",
            "result_code": "too_many_tool_calls",
            "counts": None,
            "warning_codes": None,
        },
        {
            "name": "get_review_stats",
            "status": "tools_disabled",
            "result_code": None,
            "counts": None,
            "warning_codes": None,
        },
    ]


def test_clarification_limit_has_result_code():
    execute = Mock()
    response, _ = run(
        [result([call("ask_clarification", **ARGS)]), FINAL_TEXT],
        execute,
        messages=[*history_questions(), *MESSAGES],
    )
    execute.assert_not_called()
    (summary,) = response.tool_calls
    assert_summary(summary, status="invalid_call", code="clarification_limit")


def test_api_error_has_tool_unavailable_result_code():
    execute = Mock(
        side_effect=ApiError(
            status_code=503, code="internal_failure", message="PRIVATE_ERROR"
        )
    )
    response, _ = run([result([PROPOSE]), FINAL_TEXT], execute)
    execute.assert_called_once()
    assert "PRIVATE" not in response.model_dump_json()
    (summary,) = response.tool_calls
    assert_summary(summary, status="tool_unavailable", code="tool_unavailable")


@pytest.mark.parametrize(
    ("tool_call", "output", "code", "counts"),
    [
        pytest.param(
            call("ask_clarification", **ARGS),
            ask_clarification(ARGS),
            "ok",
            None,
            id="clarification",
        ),
        pytest.param(
            call("get_due_cards", target_language="en"),
            {"items": [{"term": "PRIVATE_TERM"}, {"term": "PRIVATE_OTHER_TERM"}]},
            "ok",
            {"item_count": 2},
            id="due-cards",
        ),
        pytest.param(
            call(),
            {"total_count": 16, "due_count": 4},
            "ok",
            {"total_count": 16, "due_count": 4},
            id="review-stats",
        ),
        pytest.param(
            call("search_cards", query="sample", target_language="en"),
            {
                "index_status": "partial",
                "items": [{"term": "PRIVATE_TERM"}],
                "eligible_count": 8,
                "indexed_count": 5,
            },
            "partial",
            {"item_count": 1, "eligible_count": 8, "indexed_count": 5},
            id="search-cards",
        ),
    ],
)
def test_read_tool_result_counts(tool_call, output, code, counts):
    response, _ = run([result([tool_call]), FINAL_TEXT], Mock(return_value=output))
    assert "PRIVATE" not in response.model_dump_json()
    (summary,) = response.tool_calls
    assert_summary(summary, status="ok", code=code, counts=counts)


@pytest.mark.parametrize(
    ("output", "code", "counts"),
    [
        (
            {
                "index_status": "complete",
                "items": [],
                "eligible_count": 2,
                "indexed_count": 2,
            },
            "complete",
            {"item_count": 0, "eligible_count": 2, "indexed_count": 2},
        ),
        (
            {
                "index_status": "empty",
                "items": [],
                "eligible_count": 0,
                "indexed_count": 0,
            },
            "empty",
            {"item_count": 0, "eligible_count": 0, "indexed_count": 0},
        ),
        (
            {
                "index_status": "PRIVATE_STATUS",
                "items": [{}],
                "eligible_count": True,
                "indexed_count": 1,
            },
            None,
            {"item_count": 1, "indexed_count": 1},
        ),
        (
            {"items": 4, "eligible_count": 3, "indexed_count": "2"},
            None,
            {"eligible_count": 3},
        ),
    ],
    ids=["complete", "empty", "unknown", "missing"],
)
def test_search_index_status_and_valid_counts(output, code, counts):
    assert summarize_result("search_cards", output, "ok") == {
        "result_code": code,
        "counts": counts,
        "warning_codes": None,
    }


def test_terminal_tool_steps_serialize_with_per_step_usage():
    first_usage = GenerationUsage(input_tokens=10, output_tokens=4, total_tokens=14)
    final_usage = GenerationUsage(input_tokens=20, output_tokens=6, total_tokens=26)
    response, _ = run(
        [
            replace(result([PROPOSE]), usage=first_usage),
            replace(FINAL_TEXT, usage=final_usage),
        ],
        Mock(return_value=needs_deck()),
    )
    assert response.stop_reason == "completed"
    steps = response.model_dump(mode="json")["steps"]
    assert [set(step) for step in steps] == [STEP_KEYS, STEP_KEYS]
    assert steps == [
        {
            "step": 1,
            "tools_disabled": False,
            "status": "tools_processed",
            "tool_names": ["propose_cards"],
            "final_reason": None,
            "usage": first_usage.model_dump(mode="json"),
        },
        {
            "step": 2,
            "tools_disabled": True,
            "status": "completed",
            "tool_names": [],
            "final_reason": "terminal_tool",
            "usage": final_usage.model_dump(mode="json"),
        },
    ]


def test_max_steps_records_final_reason():
    attempt = result([call()])
    response, _ = run(
        [attempt, attempt],
        Mock(return_value={"total_count": 2, "due_count": 1}),
        assistant_max_steps=2,
    )
    assert response.stop_reason == "max_steps"
    assert len(response.steps) == 2
    final = response.steps[-1]
    assert final.step == 2
    assert final.tools_disabled is True
    assert final.status == "max_steps"
    assert final.final_reason == "max_steps"


def test_direct_text_records_no_tool_text():
    execute = Mock()
    response, _ = run([FINAL_TEXT], execute)
    execute.assert_not_called()
    assert response.stop_reason == "completed"
    (step,) = response.steps
    assert step.step == 1
    assert step.status == "completed"
    assert step.tool_names == []
    assert step.tools_disabled is False
    assert step.final_reason == "no_tool_text"


@pytest.mark.parametrize(
    "failure",
    [GenerationFailure("provider_timeout"), AssistantDeadlineExceeded()],
    ids=["provider-timeout", "deadline"],
)
def test_timeout_records_timeout_step(failure):
    response, _ = run([failure], Mock())
    assert response.stop_reason == "timeout"
    (step,) = response.steps
    assert step.step == 1
    assert step.status == "timeout"
    assert step.final_reason == "timeout"


@pytest.mark.parametrize(
    ("first", "reason", "status", "tool_names"),
    [
        (result([PROPOSE]), "terminal_tool", "tools_processed", ["propose_cards"]),
        (FINAL_TEXT, "answer_pending", "answer_pending", []),
    ],
    ids=["terminal-tool", "no-tool-calls"],
)
def test_prepare_final_carries_previous_steps_and_reason(
    first, reason, status, tool_names
):
    pending, provider = run(
        [first], Mock(return_value=successful_proposal()), prepare_final=True
    )
    assert isinstance(pending, PendingAnswer)
    provider.generate.assert_called_once()
    assert pending.step == 2
    assert pending.request.tools_disabled is True
    assert pending.final_reason == reason
    (previous,) = pending.steps
    assert previous.step == 1
    assert previous.status == status
    assert previous.tool_names == tool_names
    assert previous.tools_disabled is False
    assert previous.final_reason is None


@pytest.mark.parametrize(
    ("make_output", "code", "counts", "warnings"),
    [
        (needs_deck, "needs_deck", {"deck_option_count": 3}, None),
        (
            successful_proposal,
            "ok",
            {"card_count": 2, "warning_count": 1},
            ["duplicate_term"],
        ),
    ],
    ids=["needs-deck", "proposal-ok"],
)
def test_step_logs_have_exact_safe_tool_results(
    capsys, make_output, code, counts, warnings
):
    run([result([PROPOSE]), FINAL_TEXT], Mock(return_value=make_output()))
    first, final = operational_events(capsys, "assistant_step")
    for event in (first, final):
        assert set(event) == STEP_KEYS | {
            "event",
            "request_id",
            "duration_ms",
            "model_id",
            "tool_results",
        }
        assert event["request_id"] == REQUEST_ID
        assert event["model_id"] == "fake-v1"
        assert event["usage"] is None
        assert event["duration_ms"] >= 0
        assert "arguments" not in str(event["tool_results"])
    assert first["step"] == 1
    assert first["status"] == "tools_processed"
    assert first["tool_names"] == ["propose_cards"]
    assert first["tools_disabled"] is False
    assert first["final_reason"] is None
    assert first["tool_results"] == [
        {
            "name": "propose_cards",
            "status": "ok",
            "result_code": code,
            "counts": counts,
            "warning_codes": warnings,
        }
    ]
    assert final["step"] == 2
    assert final["status"] == "completed"
    assert final["tool_names"] == []
    assert final["tools_disabled"] is True
    assert final["final_reason"] == "terminal_tool"
    assert final["tool_results"] == []


def test_debug_fields_never_enter_provider_history():
    _, provider = run([result([PROPOSE]), FINAL_TEXT], Mock(return_value=needs_deck()))
    assert provider.generate.call_count == 2
    for invocation in provider.generate.call_args_list:
        contents = str(invocation.args[0].contents)
        for field in (
            "result_code",
            "counts",
            "warning_codes",
            "final_reason",
            "tool_results",
            "deck_option_count",
            "steps",
        ):
            assert field not in contents


@pytest.fixture
def inline_stream_preparation(monkeypatch):
    # The fake prepare callback only returns a prebuilt result.
    async def to_thread(prepare, *args):
        return prepare(*args)

    monkeypatch.setattr(asyncio, "to_thread", to_thread)


@pytest.mark.usefixtures("inline_stream_preparation")
@pytest.mark.parametrize("stop_reason", ["completed", "timeout"])
def test_sse_done_includes_final_streaming_step(capsys, stop_reason):
    planning_usage = GenerationUsage(input_tokens=10, output_tokens=4, total_tokens=14)
    pending, provider = run(
        [replace(result([PROPOSE]), usage=planning_usage)],
        Mock(return_value=successful_proposal()),
        prepare_final=True,
    )
    usage = GenerationUsage(input_tokens=20, output_tokens=5, total_tokens=25)

    async def stream():
        yield GenerationStreamChunk(text="Final reply", usage=usage)
        if stop_reason == "timeout":
            raise GenerationFailure("provider_timeout")

    provider.stream.return_value = stream()

    async def collect():
        return [
            frame
            async for frame in stream_events(
                Mock(return_value=pending),
                provider,
                settings(assistant_sse_heartbeat_seconds=0),
                time.monotonic() + 5,
                REQUEST_ID,
            )
        ]

    delta, done = asyncio.run(asyncio.wait_for(collect(), timeout=6))
    assert delta.name == "delta"
    assert done.name == "done"
    assert done.data["stop_reason"] == stop_reason
    assert done.data["usage"] == {
        "input_tokens": 30,
        "output_tokens": 9,
        "total_tokens": 39,
    }
    first_log, final_log = operational_events(capsys, "assistant_step")
    assert first_log["step"] == 1
    assert final_log["step"] == 2
    previous, final = done.data["steps"]
    assert previous == pending.steps[0].model_dump(mode="json")
    assert previous["usage"] == planning_usage.model_dump(mode="json")
    assert final == {
        "step": 2,
        "tools_disabled": True,
        "status": stop_reason,
        "tool_names": [],
        "final_reason": "timeout" if stop_reason == "timeout" else pending.final_reason,
        "usage": usage.model_dump(mode="json"),
    }
    assert final["final_reason"] == (
        "timeout" if stop_reason == "timeout" else "terminal_tool"
    )
    assert final_log["tools_disabled"] is True
    assert final_log["final_reason"] == final["final_reason"]
    assert final_log["tool_results"] == []


@pytest.mark.usefixtures("inline_stream_preparation")
def test_sse_run_completed_logs_stop_reason_from_sent_done(capsys):
    pending, provider = run([FINAL_TEXT], Mock(), prepare_final=True)

    async def stream():
        yield GenerationStreamChunk(text="Final reply")

    provider.stream.return_value = stream()

    async def send_response():
        deadline = time.monotonic() + 5
        frames = stream_events(
            Mock(return_value=pending),
            provider,
            settings(assistant_sse_heartbeat_seconds=0),
            deadline,
            REQUEST_ID,
        )
        response = AssistantSSE(frames, deadline=deadline, request_id=REQUEST_ID)
        send = Mock()

        async def collect(message):
            send(message)

        incoming = asyncio.Queue()
        await asyncio.wait_for(response({}, incoming.get, collect), timeout=6)
        return [sent.args[0]["body"] for sent in send.call_args_list[1:]]

    bodies = asyncio.run(send_response())
    (done,) = [body for body in bodies if body.startswith(b"event: done\n")]
    payload = json.loads(done.split(b"data: ", 1)[1])
    (event,) = operational_events(capsys, "assistant_run_completed")
    assert event["stop_reason"] == payload["stop_reason"] == "completed"


@pytest.mark.parametrize("stop_reason", [None, "max_steps"])
def test_emit_run_completed_preserves_keys_and_adds_stop_reason_only_when_given(
    capsys, stop_reason
):
    outcome = "error" if stop_reason is None else "max_steps"
    error_code = "generation_invalid_response" if stop_reason is None else None
    stop = {} if stop_reason is None else {"stop_reason": stop_reason}
    emit_run_completed(REQUEST_ID, "sse", time.monotonic(), outcome, error_code, **stop)
    (event,) = operational_events(capsys, "assistant_run_completed")
    expected = {
        "event": "assistant_run_completed",
        "request_id": REQUEST_ID,
        "transport": "sse",
        "outcome": outcome,
        **stop,
    }
    if error_code is not None:
        expected["error_code"] = error_code
    assert event.pop("duration_ms") >= 0
    assert event == expected


@pytest.mark.parametrize(
    ("schema_name", "fields"),
    [
        ("AssistantResponse", {"steps"}),
        ("ToolCallSummary", {"result_code", "counts", "warning_codes"}),
    ],
)
def test_openapi_exposes_optional_debug_fields(schema_name, fields):
    schema = create_app().openapi()["components"]["schemas"][schema_name]
    assert fields <= schema["properties"].keys()
    assert fields.isdisjoint(schema.get("required", []))
    if schema_name == "AssistantResponse":
        assert "default" not in schema["properties"]["steps"]
