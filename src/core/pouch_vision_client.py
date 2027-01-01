"""HTTP boundary only. The ERP must never import the model runtime."""
import logging
import os
import threading

import requests

logger = logging.getLogger(__name__)
_lock = threading.Lock()
_running = False
_pending = None


def _post(path, **kwargs):
    base = os.getenv("POUCH_VISION_URL", "http://127.0.0.1:18790").rstrip("/")
    token = os.getenv("POUCH_SCAN_TOKEN", "").strip()
    with requests.Session() as session:
        session.trust_env = False
        if path == "/api/reindex":
            # The standalone V2 endpoint builds synchronously and is unsafe to
            # call concurrently during deployment or a systemd rollback.
            health = session.get(base + "/health", timeout=kwargs["timeout"], allow_redirects=False)
            health.raise_for_status()
            if "reindex" not in health.json():
                raise RuntimeError("Legacy synchronous reindex")
        response = session.post(
            base + path,
            headers={"X-Scan-Token": token} if token else {},
            allow_redirects=False,
            **kwargs,
        )
        response.raise_for_status()
        if not 200 <= response.status_code < 300:
            raise ValueError("Unexpected pouch vision redirect")
        return response.json()


def search_pouch_by_image(image_bytes: bytes, *, top_k: int = 5, include_unlisted: bool = False) -> dict:
    """Return ranked SKU and SPU lists. Recognition/transport failures propagate."""
    if not image_bytes or not 1 <= top_k <= 10:
        raise ValueError("Expected image bytes and top_k between 1 and 10")
    data = _post(
        "/api/search",
        files={"file": ("photo.jpg", image_bytes, "application/octet-stream")},
        params={"top_k": top_k, "include_unlisted": str(include_unlisted).lower()},
        timeout=(1, 30),
    )
    if not isinstance(data, dict) or data.get("ok") is not True or not isinstance(data.get("results"), list):
        raise ValueError("Invalid pouch vision response")
    # During the 114 cutover the V2 process may still serve SKU results only.
    data.setdefault("spu_results", [])
    if not isinstance(data["spu_results"], list):
        raise TypeError("Invalid pouch vision SPU results")
    return data


def _drain():
    global _running, _pending
    while True:
        with _lock:
            if _pending is None:
                _running = False
                return
            reason, _pending = _pending, None
        try:
            if not _post("/api/reindex", timeout=(0.3, 1)).get("ok"):
                raise ValueError("Reindex rejected")
        except Exception as exc:  # noqa: BLE001 - never propagate a notifier failure to a committed write
            logger.warning("Pouch reindex notification failed (%s, %s)", reason, type(exc).__name__)


def notify_pouch_index_changed(reason: str = "catalog") -> None:
    """Best effort after commit. Keep one sender and one pending change per process."""
    global _running, _pending
    with _lock:
        _pending = reason or "catalog"
        if _running:
            return
        try:
            threading.Thread(target=_drain, name="pouch-notify", daemon=True).start()
            _running = True
        except Exception as exc:  # noqa: BLE001 - never propagate a notifier failure to a committed write
            logger.warning("Cannot start pouch notifier (%s)", type(exc).__name__)
