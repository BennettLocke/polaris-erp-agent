"""Process-local, bounded caches and numeric timings for selection tools."""

from collections import OrderedDict
from contextlib import contextmanager
from threading import Lock
from time import monotonic

from . import ai_models


class ResultCache:
    def __init__(self, capacity, max_bytes, ttl=1800):
        self.capacity = capacity
        self.max_bytes = max_bytes
        self.ttl = ttl
        self._entries = OrderedDict()
        self._pending = set()
        self._size = 0
        self._lock = Lock()

    def _discard_oldest(self):
        _, (_, value) = self._entries.popitem(last=False)
        self._size -= len(value)

    @contextmanager
    def lookup(self, key):
        # Reserve a miss atomically. Never hold the cache lock during provider I/O.
        with self._lock:
            now = monotonic()
            while self._entries and next(iter(self._entries.values()))[0] <= now:
                self._discard_oldest()
            if key in self._pending:
                raise ai_models.Conflict("正在处理相同图片，请稍后再试")
            entry = self._entries.get(key)
            if entry is None:
                self._pending.add(key)
        try:
            yield entry[1] if entry else None
        finally:
            if entry is None:
                with self._lock:
                    self._pending.remove(key)

    def store(self, key, value):
        if len(value) > self.max_bytes:
            return
        with self._lock:
            while (
                len(self._entries) >= self.capacity
                or self._size + len(value) > self.max_bytes
            ):
                self._discard_oldest()
            self._entries[key] = (monotonic() + self.ttl, value)
            self._size += len(value)


class Timing:
    def __init__(self, auth_start=None, *, publishing=False):
        self.values = {
            "auth": 0,
            "decode": 0,
            "upload": 0,
            "infer": 0,
            "download": 0,
            "cache_hit": 0,
            "read_body": 0,
            "validate": 0,
            "req_url": 0,
            "put": 0,
            "queue": 0,
        }
        if publishing:
            self.values = dict.fromkeys(("auth", "read_body", "validate", "oss", "erp", "local",
                                         "lock_wait", "lock_hold"), 0)
        if auth_start is not None:
            self.values["auth"] = int((monotonic() - auth_start) * 1000)

    @contextmanager
    def measure(self, stage):
        start = monotonic()
        try:
            yield
        finally:
            self.values[stage] += int((monotonic() - start) * 1000)

    def header(self):
        return ",".join(f"{k}={v}" for k, v in self.values.items())
