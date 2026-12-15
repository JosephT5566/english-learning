"""Behavior and configuration of the per-owner query embedding cache."""

import pytest

from app.config import ConfigurationError, Settings, load_settings
from app.semantic_text import DIMENSIONS

VECTOR = [0.123456789123] + [0.0] * (DIMENSIONS - 1)
QUERY = "test query"
TTL = "QUERY_EMBEDDING_CACHE_TTL_SECONDS"
MAX_ENTRIES = "QUERY_EMBEDDING_CACHE_MAX_ENTRIES"


@pytest.fixture(autouse=True)
def isolated_settings(monkeypatch):
    monkeypatch.setitem(Settings.model_config, "env_file", None)
    monkeypatch.setenv("APP_ENV", "test")
    for name in (TTL, MAX_ENTRIES):
        monkeypatch.delenv(name, raising=False)


@pytest.fixture
def cache_module():
    # Defer the import so configuration tests can run on the unchanged code too.
    from app import embedding_cache

    return embedding_cache


@pytest.fixture
def make_cache(cache_module):
    def make(*, clock=lambda: 0.0, **overrides):
        settings = Settings(**overrides)
        return cache_module.QueryEmbeddingCache(settings, clock=clock)

    return make


def test_lru_capacity_is_shared_across_owners_and_hit_refreshes_recency(make_cache):
    cache = make_cache(query_embedding_cache_max_entries=2)
    cache.put(1, QUERY, VECTOR)
    cache.put(2, QUERY, VECTOR)
    assert cache.get(1, QUERY) == VECTOR

    cache.put(3, QUERY, VECTOR)

    assert cache.get(2, QUERY) is None
    assert cache.get(1, QUERY) == VECTOR
    assert cache.get(3, QUERY) == VECTOR


def test_ttl_expires_at_write_deadline_even_after_a_hit(make_cache):
    now = [10.0]
    cache = make_cache(query_embedding_cache_ttl_seconds=3, clock=lambda: now[0])
    cache.put(1, QUERY, VECTOR)

    now[0] = 12.999
    assert cache.get(1, QUERY) == VECTOR
    now[0] = 13.0
    assert cache.get(1, QUERY) is None


def test_get_reclaims_expired_entries_for_other_owners(make_cache):
    now = [10.0]
    cache = make_cache(query_embedding_cache_ttl_seconds=3, clock=lambda: now[0])
    cache.put(1, QUERY, VECTOR)
    now[0] = 13.0

    assert cache.get(2, QUERY) is None
    assert len(cache._entries) == 0


def test_put_reclaims_expired_entry_before_evicting_live_lru(make_cache):
    now = [10.0]
    cache = make_cache(
        query_embedding_cache_max_entries=2,
        query_embedding_cache_ttl_seconds=3,
        clock=lambda: now[0],
    )
    cache.put(1, QUERY, VECTOR)
    now[0] = 11.0
    cache.put(2, QUERY, VECTOR)
    assert cache.get(1, QUERY) == VECTOR
    now[0] = 13.0

    cache.put(3, QUERY, VECTOR)

    assert len(cache._entries) == 2
    assert cache.get(2, QUERY) == VECTOR
    assert cache.get(3, QUERY) == VECTOR
    assert cache.get(1, QUERY) is None


def test_key_isolates_owners_and_keeps_normalized_queries_distinct(make_cache):
    cache = make_cache()
    cache.put(1, QUERY, VECTOR)

    assert cache.get(1, QUERY) == VECTOR
    assert cache.get(2, QUERY) is None
    assert cache.get(1, "Test query") is None
    assert cache.get(1, "test  query") is None


@pytest.mark.parametrize(
    ("component", "value"),
    [
        ("MODEL_VERSION", "another-model"),
        ("DIMENSIONS", 1024),
        ("QUERY_TASK_TYPE", "RETRIEVAL_DOCUMENT"),
    ],
)
def test_key_includes_model_dimensions_and_task_type(
    make_cache, cache_module, monkeypatch, component, value
):
    cache = make_cache()
    cache.put(1, QUERY, VECTOR)
    assert cache.get(1, QUERY) == VECTOR

    monkeypatch.setattr(cache_module, component, value)

    assert cache.get(1, QUERY) is None


def test_zero_capacity_disables_storage(make_cache):
    cache = make_cache(query_embedding_cache_max_entries=0)
    cache.put(1, QUERY, VECTOR)
    assert len(cache._entries) == 0
    assert cache.get(1, QUERY) is None


def test_purge_removes_only_the_requested_owner(make_cache):
    cache = make_cache()
    cache.put(1, QUERY, VECTOR)
    cache.put(1, "another query", VECTOR)
    cache.put(2, QUERY, VECTOR)

    cache.purge_owner(1)

    assert cache.get(1, QUERY) is None
    assert cache.get(1, "another query") is None
    assert cache.get(2, QUERY) == VECTOR


def test_cache_preserves_precision_and_copies_vectors_on_write_and_read(make_cache):
    cache = make_cache()
    supplied = VECTOR.copy()
    cache.put(1, QUERY, supplied)
    supplied[0] = 2.0

    returned = cache.get(1, QUERY)
    assert isinstance(returned, list)
    assert returned == VECTOR
    returned[0] = 3.0
    assert cache.get(1, QUERY) == VECTOR


def test_settings_defaults():
    settings = load_settings()
    assert settings.query_embedding_cache_ttl_seconds == 86400
    assert settings.query_embedding_cache_max_entries == 1000


@pytest.mark.parametrize(("ttl", "max_entries"), [(1, 0), (604800, 100000)])
def test_settings_accept_inclusive_bounds(monkeypatch, ttl, max_entries):
    monkeypatch.setenv(TTL, str(ttl))
    monkeypatch.setenv(MAX_ENTRIES, str(max_entries))

    settings = load_settings()

    assert settings.query_embedding_cache_ttl_seconds == ttl
    assert settings.query_embedding_cache_max_entries == max_entries


@pytest.mark.parametrize(
    ("name", "value"),
    [
        (TTL, "-9"),
        (TTL, "0"),
        (TTL, "604801"),
        (TTL, "1.5"),
        (MAX_ENTRIES, "-1"),
        (MAX_ENTRIES, "100001"),
        (MAX_ENTRIES, "1.5"),
    ],
)
def test_settings_reject_invalid_values_at_startup(monkeypatch, name, value):
    monkeypatch.setenv(name, value)

    with pytest.raises(ConfigurationError) as error:
        load_settings()

    assert str(error.value) == (
        f"Invalid configuration for {name}; check its type and allowed value."
    )
