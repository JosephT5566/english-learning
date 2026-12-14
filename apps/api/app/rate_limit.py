"""In-memory token buckets for authenticated API calls."""

import time
from collections.abc import Callable
from math import ceil
from threading import Lock

from app.config import Settings

SEARCH = "search"
MCP_READ_TOOLS = "mcp_read_tools"


class RateLimiter:
    """Retain up to two buckets per verified owner for the process lifetime.

    The small login allowlist (GOOGLE_ALLOWED_EMAILS) bounds the number of owners.
    """

    def __init__(
        self, settings: Settings, *, clock: Callable[[], float] = time.monotonic
    ) -> None:
        self._budgets = {
            SEARCH: (
                settings.search_rate_limit_per_user,
                settings.search_rate_limit_window_seconds,
            ),
            MCP_READ_TOOLS: (
                settings.mcp_tool_rate_limit_per_user,
                settings.mcp_tool_rate_limit_window_seconds,
            ),
        }
        self._clock = clock
        self._buckets: dict[tuple[int, str], tuple[float, float]] = {}
        # Sync handlers and tools share this limiter across worker threads.
        self._lock = Lock()

    def check(self, owner_id: int, budget: str) -> int | None:
        """Spend one token or return the rounded-up seconds until it refills."""
        capacity, window = self._budgets[budget]
        if capacity == 0:
            return None

        key = (owner_id, budget)
        # Scale the balance by the window so refill avoids a rounded division.
        full_balance = capacity * window
        with self._lock:
            now = self._clock()
            balance, updated_at = self._buckets.get(key, (full_balance, now))
            balance = min(full_balance, balance + (now - updated_at) * capacity)
            if balance < window:
                return max(1, ceil((window - balance) / capacity))
            self._buckets[key] = (balance - window, now)
        return None
