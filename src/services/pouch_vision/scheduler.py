"""One trailing-edge debounce window and at most one queued follow-up."""
import logging
import threading
import time

logger = logging.getLogger(__name__)


class ReindexScheduler:
    def __init__(self, build, debounce_seconds: float):
        self._build = build
        self._delay = max(0.0, debounce_seconds)
        self._condition = threading.Condition()
        self._due = None
        self._running = False
        self._stopped = False
        self._last = None
        self._thread = threading.Thread(target=self._run, name="pouch-reindex", daemon=True)
        self._thread.start()

    def request(self):
        with self._condition:
            self._due = time.monotonic() + self._delay
            self._condition.notify()
            return self.status()

    def status(self):
        with self._condition:
            return {
                "pending": self._due is not None,
                "running": self._running,
                "dirty": self._running and self._due is not None,
                "last": self._last,
            }

    def close(self):
        with self._condition:
            self._stopped = True
            self._condition.notify()
        self._thread.join(timeout=1)

    def _run(self):
        while True:
            with self._condition:
                if self._stopped:
                    return
                if self._due is None:
                    self._condition.wait()
                    continue
                remaining = self._due - time.monotonic()
                if remaining > 0:
                    self._condition.wait(remaining)
                    continue
                self._running = True
                self._due = None
            try:
                result = self._build()
            except Exception as exc:
                logger.exception("Pouch reindex failed")
                result = {"ok": False, "error": type(exc).__name__}
            with self._condition:
                self._last = result
                self._running = False
