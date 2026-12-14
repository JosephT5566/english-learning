"""Process-local storage for owner-scoped query embeddings."""

import time
from collections import OrderedDict
from collections.abc import Callable
from hashlib import sha256
from threading import Lock

from app.config import Settings
from app.embeddings import QUERY_TASK_TYPE
from app.semantic_text import DIMENSIONS, MODEL_VERSION

CacheKey = tuple[int, str, str, int, str]


def _cache_key(owner_id: int, query: str) -> CacheKey:
    return (
        owner_id,
        sha256(query.encode()).hexdigest(),
        MODEL_VERSION,
        DIMENSIONS,
        QUERY_TASK_TYPE,
    )


class QueryEmbeddingCache:
    """Bounded LRU shared by worker threads in one Uvicorn process.

    One lock guards in-memory changes. Expiry cleanup and owner purge scan
    the bounded dictionary. No provider call or I/O runs under the lock.
    """

    def __init__(
        self, settings: Settings, *, clock: Callable[[], float] = time.monotonic
    ) -> None:
        self._max_entries = settings.query_embedding_cache_max_entries
        self._ttl_seconds = settings.query_embedding_cache_ttl_seconds
        self._clock = clock
        self._lock = Lock()
        self._entries: OrderedDict[CacheKey, tuple[float, tuple[float, ...]]] = (
            OrderedDict()
        )

    @property
    def enabled(self) -> bool:
        return self._max_entries > 0

    def _drop_expired(self, now: float) -> None:
        expired = [
            key for key, (deadline, _) in self._entries.items() if deadline <= now
        ]
        for key in expired:
            del self._entries[key]

    def get(self, owner_id: int, query: str) -> list[float] | None:
        if not self.enabled:
            return None
        key = _cache_key(owner_id, query)
        with self._lock:
            self._drop_expired(self._clock())
            entry = self._entries.get(key)
            if entry is None:
                return None
            _, vector = entry
            self._entries.move_to_end(key)
        return list(vector)

    def put(self, owner_id: int, query: str, vector: list[float]) -> None:
        """Store a vector already validated by the embedding provider."""
        if not self.enabled:
            return
        key = _cache_key(owner_id, query)
        stored_vector = tuple(vector)
        with self._lock:
            now = self._clock()
            self._drop_expired(now)
            self._entries[key] = now + self._ttl_seconds, stored_vector
            self._entries.move_to_end(key)
            if len(self._entries) > self._max_entries:
                self._entries.popitem(last=False)

    def purge_owner(self, owner_id: int) -> None:
        if not self.enabled:
            return
        with self._lock:
            for key in [key for key in self._entries if key[0] == owner_id]:
                del self._entries[key]
