"""Deterministic per-owner token bucket and settings tests."""

from concurrent.futures import ThreadPoolExecutor
from threading import Barrier

import pytest

from app.config import ConfigurationError, Settings, load_settings

SEARCH = "search"
MCP_READ_TOOLS = "mcp_read_tools"
CAPACITIES = ("SEARCH_RATE_LIMIT_PER_USER", "MCP_TOOL_RATE_LIMIT_PER_USER")
WINDOWS = ("SEARCH_RATE_LIMIT_WINDOW_SECONDS", "MCP_TOOL_RATE_LIMIT_WINDOW_SECONDS")
DEFAULTS = dict(zip((*CAPACITIES, *WINDOWS), (30, 60, 60, 60), strict=True))


@pytest.fixture(autouse=True)
def isolate_settings(monkeypatch, tmp_path):
    monkeypatch.chdir(tmp_path)
    monkeypatch.setenv("APP_ENV", "test")
    for name in DEFAULTS:
        monkeypatch.delenv(name, raising=False)


def make_limiter(clock, **overrides):
    from app.rate_limit import RateLimiter

    return RateLimiter(Settings(_env_file=None, **overrides), clock=clock)


def consume(limiter, count, *, owner=1, budget=SEARCH):
    for _ in range(count):
        assert limiter.check(owner, budget) is None


def test_fresh_bucket_allows_exactly_capacity():
    limiter = make_limiter(lambda: 0.0)
    consume(limiter, 30)
    assert limiter.check(1, SEARCH) == 2


def test_half_window_refills_floor_of_half_capacity():
    now = [0.0]
    limiter = make_limiter(lambda: now[0], search_rate_limit_per_user=5)
    consume(limiter, 5)

    now[0] = 30.0
    consume(limiter, 2)
    assert limiter.check(1, SEARCH) == 6


def test_refill_caps_tokens_after_long_idle():
    now = [0.0]
    limiter = make_limiter(lambda: now[0])
    consume(limiter, 30)

    now[0] = 600.0
    consume(limiter, 30)
    assert limiter.check(1, SEARCH) == 2


def test_retry_after_rounds_up_and_stays_positive():
    now = [0.0]
    limiter = make_limiter(lambda: now[0])
    consume(limiter, 30)

    for time, retry_after in [(0.0, 2), (0.25, 2), (1.75, 1)]:
        now[0] = time
        result = limiter.check(1, SEARCH)
        assert type(result) is int
        assert result == retry_after

    now[0] = 2.0
    assert limiter.check(1, SEARCH) is None
    assert limiter.check(1, SEARCH) == 2


def test_owner_buckets_are_independent():
    limiter = make_limiter(lambda: 0.0, search_rate_limit_per_user=1)
    consume(limiter, 1)
    assert limiter.check(1, SEARCH) == 60
    consume(limiter, 1, owner=2)
    assert limiter.check(2, SEARCH) == 60


def test_budget_names_are_independent():
    limiter = make_limiter(lambda: 0.0)
    consume(limiter, 30)
    assert limiter.check(1, SEARCH) == 2
    consume(limiter, 60, budget=MCP_READ_TOOLS)
    assert limiter.check(1, MCP_READ_TOOLS) == 1
    assert limiter.check(1, SEARCH) == 2


@pytest.mark.parametrize(
    "budget,setting", list(zip((SEARCH, MCP_READ_TOOLS), CAPACITIES, strict=True))
)
def test_disabled_budget_never_records_buckets(budget, setting):
    limiter = make_limiter(lambda: 0.0, **{setting.lower(): 0})
    for owner in (1, 2):
        consume(limiter, 100, owner=owner, budget=budget)
    assert not limiter._buckets


def test_concurrent_checks_cannot_overspend():
    limiter = make_limiter(lambda: 0.0)
    start = Barrier(8, timeout=5)

    def check_attempts():
        start.wait()
        return [limiter.check(1, SEARCH) for _ in range(20)]

    with ThreadPoolExecutor(max_workers=8) as executor:
        workers = [executor.submit(check_attempts) for _ in range(8)]
        results = [result for worker in workers for result in worker.result()]

    assert results.count(None) == 30
    assert results.count(2) == 130


@pytest.mark.parametrize("name,default", DEFAULTS.items())
def test_rate_limit_setting_defaults(name, default):
    assert getattr(load_settings(), name.lower()) == default


@pytest.mark.parametrize("name", CAPACITIES)
def test_rate_limit_capacity_accepts_zero(monkeypatch, name):
    monkeypatch.setenv(name, "0")
    assert getattr(load_settings(), name.lower()) == 0


@pytest.mark.parametrize(
    "name,value",
    [
        *((name, value) for name in CAPACITIES for value in ("-1", "10001", "1.5")),
        *((name, value) for name in WINDOWS for value in ("0", "86401", "1.5")),
    ],
)
def test_invalid_rate_limit_setting_reports_only_its_name(monkeypatch, name, value):
    monkeypatch.setenv(name, value)
    with pytest.raises(ConfigurationError) as error:
        load_settings()

    assert str(error.value) == (
        f"Invalid configuration for {name}; check its type and allowed value."
    )
