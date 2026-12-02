"""PostgreSQL constraints on review dialogue storage."""

import os
from datetime import UTC, date, datetime, timedelta

import pytest
from sqlalchemy import MetaData, Table, text

from tests.integration.test_learning_cards import (
    assert_integrity_error,
    insert_card,
    insert_deck,
    insert_user,
    valid_card_values,
)

pytestmark = [
    pytest.mark.integration,
    pytest.mark.skipif(
        os.getenv("RUN_POSTGRES_INTEGRATION_TESTS") != "1",
        reason="requires disposable PostgreSQL",
    ),
]


def create_owned_card(engine):
    owner = insert_user(engine)
    deck = insert_deck(engine, owner_id=owner)
    cards = Table("learning_cards", MetaData(), autoload_with=engine)
    return owner, insert_card(
        engine, cards, valid_card_values(deck_id=deck, owner_id=owner)
    )


def test_cache_constraints_and_card_delete(migrated_database_engine):
    engine = migrated_database_engine
    owner, card = create_owned_card(engine)
    cache = Table("review_dialogue_cache", MetaData(), autoload_with=engine)
    generated = datetime(2026, 12, 2, tzinfo=UTC)
    expires = generated + timedelta(days=7)
    entry = cache.insert().values(
        owner_id=owner,
        card_id=card,
        prompt_version="v1",
        model="test",
        payload={},
        generated_at=generated,
        expires_at=expires,
    )
    assert_integrity_error(
        engine, entry.values(owner_id=insert_user(engine)), sqlstate="23503"
    )
    for offset in (-1, 1):
        assert_integrity_error(
            engine,
            entry.values(expires_at=expires + timedelta(microseconds=offset)),
            sqlstate="23514",
        )
    with engine.begin() as conn:
        conn.execute(entry)
    assert_integrity_error(engine, entry, sqlstate="23505")
    with engine.begin() as conn:
        conn.execute(entry.values(prompt_version="v2"))
        conn.execute(
            cache.update()
            .where(cache.c.prompt_version == "v1")
            .values(invalidated_at=generated)
        )
        conn.execute(entry)
        assert (
            conn.execute(
                text("DELETE FROM learning_cards WHERE id = :id"), {"id": card}
            ).rowcount
            == 1
        )
        assert conn.execute(cache.select()).all() == []


def test_usage_counts_per_owner_and_date(migrated_database_engine):
    engine = migrated_database_engine
    owner = insert_user(engine)
    usage = Table("dialogue_generation_usage", MetaData(), autoload_with=engine)
    day = date(2026, 12, 2)
    entry = usage.insert().values(owner_id=owner, usage_date=day)
    with engine.begin() as conn:
        assert conn.scalar(entry.returning(usage.c.generated_count)) == 0
        conn.execute(entry.values(usage_date=day + timedelta(days=1)))
        conn.execute(entry.values(owner_id=insert_user(engine)))
    assert_integrity_error(engine, entry, sqlstate="23505")
    assert_integrity_error(
        engine, usage.update().values(generated_count=-1), sqlstate="23514"
    )
