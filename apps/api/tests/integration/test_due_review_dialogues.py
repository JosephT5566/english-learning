import time
from concurrent.futures import ThreadPoolExecutor
from threading import Barrier, Event
from types import SimpleNamespace

import pytest
from sqlalchemy import text
from sqlalchemy.orm import Session

from app import reads
from app import review_dialogue_routes as routes
from app.errors import ApiError
from app.generation import GenerationFailure, GenerationResult
from tests.integration import test_review_dialogue_routes as dialogue

api_client = dialogue.api_client
provider = dialogue.provider
fixed_clock = dialogue.fixed_clock
pytestmark = dialogue.pytestmark
CARD = dialogue.CARD


def due(client, **params):
    return client.get(
        "/v1/reviews/due",
        headers=dialogue.bearer(client, "fixture-token"),
        params={"target_language": "en", **params},
    )


def enriched(client, **params):
    response = due(client, include_dialogues=True, **params)
    assert response.status_code == 200, response.text
    return response.json()["dialogues"]


def configure(client, **settings):
    client.app.state.settings = client.app.state.settings.model_copy(update=settings)


def test_plain_page_and_filters(
    api_client, provider, migrated_database_engine, monkeypatch
):
    def forbidden(*args, **kwargs):
        pytest.fail("opt-out read dialogue consent")

    monkeypatch.setattr(routes, "has_genai_consent", forbidden)
    plain = due(api_client).json()
    with Session(migrated_database_engine) as session:
        owner = session.scalar(
            text("SELECT owner_id FROM learning_cards WHERE id=:id"), {"id": CARD}
        )
        assistant = reads.get_due_cards(session, owner, "en")
        assert plain == assistant.model_dump(mode="json")
    assert set(plain) == {"items", "next_cursor"}
    (card,) = plain["items"]
    assert set(card) == set(reads.DueCard.model_fields)
    assert card["archived_at"] is card["deck"]["archived_at"] is None
    assert due(api_client, unknown=1).json()["error"]["code"] == "unsupported_filter"
    assert due(api_client, unknown=1).status_code == 400
    assert due(api_client, include_dialogues=False).json() == plain
    assert due(api_client, include_dialogues="abc").status_code == 422
    assert not provider.calls and not dialogue.usage(migrated_database_engine)


def test_sync_cache_and_deferred_post(api_client, provider, migrated_database_engine):
    engine = migrated_database_engine
    for term in ("hat", "desk", "book"):
        dialogue.add_due(engine, term)
    cards = due(api_client).json()["items"]
    ids = [c["id"] for c in cards]
    assert len(ids) == 4
    first, hit, second, last = cards

    def answer(*cards):
        dialogue.output(
            provider, *(dialogue.sentence(c["id"], c["term"]) for c in cards)
        )

    answer(hit)
    dialogue.post(api_client, hit["id"]).raise_for_status()
    provider.calls.clear()
    configure(api_client, due_dialogue_sync_count=0)
    cached = enriched(api_client)
    assert [(i["card_id"], i["source"]) for i in cached["items"]] == [
        (hit["id"], "cached")
    ]
    assert cached["deferred_card_ids"] == [ids[0], ids[2], ids[3]]
    assert not provider.calls and dialogue.usage(engine) == [(dialogue.NOW.date(), 1)]

    configure(api_client, due_dialogue_sync_count=2)
    answer(second, first)
    batch = enriched(api_client)
    assert batch["code"] is None and batch["prompt_version"] == "dialogue-v2"
    assert [i["card_id"] for i in batch["items"]] == ids[:3]
    assert [i["source"] for i in batch["items"]] == ["generated", "cached", "generated"]
    assert batch["deferred_card_ids"] == ids[3:]
    ((request, options),) = provider.calls
    assert [c["card_id"] for c in request.data["cards"]] == [ids[0], ids[2]]
    assert options["max_output_tokens"] == 2000
    assert dialogue.usage(engine) == [(dialogue.NOW.date(), 3)]
    answer(last)
    assert (
        dialogue.post(api_client, *batch["deferred_card_ids"]).json()["items"][0][
            "source"
        ]
        == "generated"
    )
    assert all(
        i["source"] == "cached"
        for i in dialogue.post(api_client, ids[0], ids[2]).json()["items"]
    )
    assert (
        dialogue.usage(engine) == [(dialogue.NOW.date(), 4)]
        and len(provider.calls) == 2
    )


def test_cursor_from_plain_page_defers(api_client, provider, migrated_database_engine):
    dialogue.add_due(migrated_database_engine, "hat")
    cursor = due(api_client, limit=1).json()["next_cursor"]
    assert cursor
    body = due(api_client, limit=1, cursor=cursor, include_dialogues=True)
    assert body.status_code == 200, body.text
    page = body.json()
    assert page["dialogues"]["deferred_card_ids"] == [page["items"][0]["id"]]
    assert not page["dialogues"]["items"] and not provider.calls
    assert not dialogue.usage(migrated_database_engine)


@pytest.mark.parametrize(
    "gate,code",
    [
        ("ja", "unsupported_language"),
        ("consent", "genai_consent_required"),
        ("generation_model", "generation_not_configured"),
        ("vertex_project_id", "generation_not_configured"),
    ],
)
def test_gates_skip_cache(
    api_client, provider, migrated_database_engine, monkeypatch, gate, code
):
    engine = migrated_database_engine
    dialogue.output(provider, dialogue.sentence())
    dialogue.post(api_client, CARD).raise_for_status()
    if gate == "consent":
        api_client.delete(
            dialogue.CONSENT, headers=dialogue.bearer(api_client, "fixture-token")
        ).raise_for_status()
    elif gate != "ja":
        configure(api_client, **{gate: None})

    def forbidden(*args, **kwargs):
        pytest.fail("unexpected dialogue database access")

    if gate == "ja":
        monkeypatch.setattr(routes, "has_genai_consent", forbidden)
    monkeypatch.setattr(routes, "cached_contexts", forbidden)
    monkeypatch.setattr(routes, "clean_stale_contexts", forbidden)
    before = dialogue.cache_times(engine)
    provider.calls.clear()
    assert enriched(api_client, target_language="ja" if gate == "ja" else "en") == {
        "prompt_version": "dialogue-v2",
        "items": [],
        "deferred_card_ids": [],
        "code": code,
    }
    assert before == dialogue.cache_times(engine)
    assert not provider.calls and dialogue.usage(engine) == [(dialogue.NOW.date(), 1)]


@pytest.mark.parametrize("remaining", [0, 1, 2])
def test_partial_quota(api_client, provider, migrated_database_engine, remaining):
    engine = migrated_database_engine
    dialogue.seed_quota(engine, 30 - remaining)
    for term in ("book", "hat"):
        dialogue.add_due(engine, term)
    cards = due(api_client).json()["items"]
    dialogue.output(
        provider, *(dialogue.sentence(c["id"], c["term"]) for c in cards[:remaining])
    )
    result = enriched(api_client)
    assert result["code"] == ("dialogue_quota_exceeded" if remaining < 2 else None)
    assert not result["deferred_card_ids"]
    assert [c["card_id"] for c in result["items"]] == [c["id"] for c in cards[:2]]
    assert [c["source"] == "generated" for c in result["items"]] == [
        i < remaining for i in range(2)
    ]
    assert all(c["source"].startswith("fallback_") for c in result["items"][remaining:])
    assert len(provider.calls) == int(remaining > 0)
    assert len(dialogue.cache_times(engine)) == remaining
    assert dialogue.usage(engine) == [(dialogue.NOW.date(), 30)]


def test_expired_before_dispatch(
    api_client, provider, migrated_database_engine, monkeypatch
):
    engine = migrated_database_engine
    dialogue.seed_quota(engine, 29)
    plain = due(api_client).json()
    now = 0
    monkeypatch.setattr(routes, "time", SimpleNamespace(monotonic=lambda: now))
    reserve = routes.reserve_partial_quota

    def expire_at_reservation(*args):
        nonlocal now
        grant = reserve(*args)
        now = api_client.app.state.settings.due_dialogue_budget_seconds
        return grant

    monkeypatch.setattr(routes, "reserve_partial_quota", expire_at_reservation)
    dialogue.output(provider, dialogue.sentence())
    response = due(api_client, include_dialogues=True)
    assert response.status_code == 200
    page = response.json()
    result = page.pop("dialogues")
    assert page == plain
    assert not provider.calls
    assert result["code"] == "generation_failed"
    assert [i["source"] for i in result["items"]] == ["fallback_example"]
    assert dialogue.usage(engine) == [(dialogue.NOW.date(), 29)]
    assert not dialogue.cache_times(engine)


def test_partial_quota_provider_failure(api_client, provider, migrated_database_engine):
    engine = migrated_database_engine
    dialogue.seed_quota(engine, 29)
    second = dialogue.add_due(engine, "hat")
    provider.outcome = GenerationFailure("provider_timeout")
    result = enriched(api_client)
    assert result["code"] == "dialogue_quota_exceeded"
    assert [(i["card_id"], i["source"]) for i in result["items"]] == [
        (CARD, "fallback_example"),
        (second, "fallback_term"),
    ]
    assert result["deferred_card_ids"] == []
    ((batch, _),) = provider.calls
    assert [card["card_id"] for card in batch.data["cards"]] == [CARD]
    assert dialogue.usage(engine) == [(dialogue.NOW.date(), 30)]
    assert not dialogue.cache_times(engine)


@pytest.mark.parametrize(
    "failure,budget,transport",
    [
        ("provider_timeout", 1, 2),
        ("provider_unavailable", 2, 1),
        ("malformed", 2, 2),
    ],
)
def test_failure_and_deadline(
    api_client, provider, migrated_database_engine, failure, budget, transport
):
    configure(
        api_client,
        due_dialogue_budget_seconds=budget,
        generation_timeout_seconds=transport,
        due_dialogue_sync_count=1,
    )
    later = dialogue.add_due(migrated_database_engine, "hat")
    provider.outcome = (
        GenerationResult(text="{")
        if failure == "malformed"
        else GenerationFailure(failure)
    )

    def check_deadline():
        received = time.monotonic()
        _, options = provider.calls[0]
        assert start + budget <= options["deadline"] <= received + budget
        assert options["timeout_seconds"] == min(budget, transport)
        if failure == "provider_timeout":
            time.sleep(max(0, options["deadline"] - received))

    provider.check = check_deadline
    start = time.monotonic()
    result = enriched(api_client)
    assert time.monotonic() - start <= budget + 1
    assert result["code"] == "generation_failed" and result["deferred_card_ids"] == [
        later
    ]
    assert [i["source"] for i in result["items"]] == ["fallback_example"]
    assert len(provider.calls) == 1 and not dialogue.cache_times(
        migrated_database_engine
    )
    assert dialogue.usage(migrated_database_engine) == [(dialogue.NOW.date(), 1)]


@pytest.mark.parametrize("withdraw", [False, True])
def test_invalid_item_or_withdrawal(
    api_client, provider, migrated_database_engine, withdraw
):
    engine = migrated_database_engine
    bad = dialogue.add_due(engine, "hat")
    dialogue.output(provider, dialogue.sentence(), dialogue.sentence(bad, "book"))
    if withdraw:

        def revoke():
            api_client.delete(
                dialogue.CONSENT, headers=dialogue.bearer(api_client, "fixture-token")
            ).raise_for_status()

        provider.check = revoke
    result = enriched(api_client)
    assert result["code"] is None and not result["deferred_card_ids"]
    assert [i["source"] for i in result["items"]] == [
        "fallback_example" if withdraw else "generated",
        "fallback_term",
    ]
    assert len(dialogue.cache_times(engine)) == int(not withdraw)
    assert dialogue.usage(engine) == [(dialogue.NOW.date(), 2)]


def test_overlapping_due_and_post(api_client, provider, migrated_database_engine):
    entered, release = Event(), Event()

    def pause():
        entered.set()
        assert release.wait(timeout=10)

    provider.check = pause
    dialogue.output(provider, dialogue.sentence())
    with ThreadPoolExecutor(1) as pool:
        first = pool.submit(enriched, api_client)
        try:
            assert entered.wait(timeout=5)
            retry = enriched(api_client)
            assert retry["deferred_card_ids"] == [CARD] and not retry["items"]
            assert (
                dialogue.post(api_client, CARD).json()["items"][0]["source"]
                == "fallback_example"
            )
        finally:
            release.set()
        assert first.result()["items"][0]["source"] == "generated"
    assert len(provider.calls) == 1 and dialogue.usage(migrated_database_engine) == [
        (dialogue.NOW.date(), 1)
    ]


@pytest.mark.parametrize("failure", ["cache_read", "api_error", "storage"])
def test_dialogue_error_isolated(
    api_client, provider, migrated_database_engine, monkeypatch, failure
):
    plain = due(api_client).json()

    dialogue.output(provider, dialogue.sentence())

    def fail(session, *args):
        if failure == "api_error":
            raise ApiError(status_code=409, code="card_ineligible", message="fixture")
        session.execute(text("SELECT 1/0"))

    monkeypatch.setattr(
        routes, "store_generated" if failure == "storage" else "cached_contexts", fail
    )
    response = due(api_client, include_dialogues=True)
    assert response.status_code == 200, response.text
    assert response.json() == {
        **plain,
        "dialogues": {
            "prompt_version": "dialogue-v2",
            "code": "dialogue_unavailable",
            "items": [],
            "deferred_card_ids": [],
        },
    }
    dispatched = failure == "storage"
    assert len(provider.calls) == int(dispatched)
    assert dialogue.usage(migrated_database_engine) == (
        [(dialogue.NOW.date(), 1)] if dispatched else []
    )
    assert not dialogue.cache_times(migrated_database_engine)


def test_post_deadline(api_client, provider):
    start = time.monotonic()
    dialogue.output(provider, dialogue.sentence())
    dialogue.post(api_client, CARD).raise_for_status()
    ((_, options),) = provider.calls
    assert start + 25 <= options["deadline"] <= time.monotonic() + 25


def test_due_usage_lock_timeout(api_client, provider, migrated_database_engine):
    engine = migrated_database_engine
    dialogue.seed_quota(engine, 10)
    plain = due(api_client).json()
    configure(api_client, due_dialogue_budget_seconds=1)
    with ThreadPoolExecutor(1) as pool, engine.begin() as blocker:
        blocker.execute(
            text("SELECT * FROM dialogue_generation_usage FOR UPDATE")
        ).one()
        response = pool.submit(due, api_client, include_dialogues=True).result(
            timeout=3
        )
    assert response.status_code == 200
    page = response.json()
    assert page.pop("dialogues")["code"] == "dialogue_unavailable"
    assert page == plain
    assert not provider.calls and not dialogue.cache_times(engine)
    assert dialogue.usage(engine) == [(dialogue.NOW.date(), 10)]


def test_competing_partial_reservations(api_client, migrated_database_engine):
    engine = migrated_database_engine
    dialogue.seed_quota(engine, 27)
    start = Barrier(2)

    def take_two():
        with Session(engine) as session, session.begin():
            owner = session.scalar(
                text("SELECT owner_id FROM dialogue_generation_usage")
            )
            start.wait(timeout=5)
            return routes.reserve_partial_quota(session, owner, dialogue.NOW.date(), 2)

    with ThreadPoolExecutor(2) as pool:
        futures = [pool.submit(take_two) for _ in range(2)]
        assert sorted(f.result() for f in futures) == [(1, 0), (2, 1)]
    assert dialogue.usage(engine) == [(dialogue.NOW.date(), 30)]
