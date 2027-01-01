"""FastAPI service for pouch visual search V2 (/opt/pouch-vision)."""
from __future__ import annotations

import os
import resource
import secrets
import threading
from contextlib import asynccontextmanager
from pathlib import Path

from fastapi import FastAPI, Header, HTTPException, Query, Request, UploadFile
from fastapi.responses import HTMLResponse, JSONResponse

from .catalog import CatalogUnavailable
from .scheduler import ReindexScheduler

BASE_DIR = Path(__file__).parent
INDEX_HTML = (BASE_DIR / "index.html").read_text(encoding="utf-8")
ACCESS_TOKEN = os.environ.get("POUCH_SCAN_TOKEN", "").strip()
MAX_UPLOAD_BYTES = 15 * 1024 * 1024


def create_engine():
    from .engine import PouchVisionEngine

    return PouchVisionEngine()


@asynccontextmanager
async def lifespan(application):
    engine = create_engine()
    scheduler = ReindexScheduler(engine.build_index, float(os.getenv("POUCH_REINDEX_DEBOUNCE_SECONDS", "10")))
    application.state.engine = engine
    application.state.scheduler = scheduler
    try:
        yield
    finally:
        scheduler.close()


app = FastAPI(title="Polaris Pouch Visual Search V2", docs_url=None, redoc_url=None,
              openapi_url=None, lifespan=lifespan)
_search_lock = threading.Lock()


def _check_token(k: str | None, x_scan_token: str | None) -> None:
    if not ACCESS_TOKEN:
        return
    supplied = (k or x_scan_token or "").strip()
    if not supplied or not secrets.compare_digest(supplied.encode(), ACCESS_TOKEN.encode()):
        raise HTTPException(status_code=403, detail="访问口令无效或缺失，请使用完整测试链接访问")


@app.get("/health")
def health() -> dict:
    engine = app.state.engine
    rss_kb = resource.getrusage(resource.RUSAGE_SELF).ru_maxrss
    return {
        "ok": True,
        "version": "v2-dual-int8",
        "model": engine.model_summary,
        **engine.stats(),
        "reindex": app.state.scheduler.status(),
        "max_rss_mb": round(rss_kb / 1024.0, 1),
    }


@app.get("/", response_class=HTMLResponse)
def page(k: str | None = Query(default=None), x_scan_token: str | None = Header(default=None)):
    _check_token(k, x_scan_token)
    return HTMLResponse(
        INDEX_HTML,
        headers={"Cache-Control": "no-store", "X-Robots-Tag": "noindex, nofollow"},
    )


@app.post("/api/search")
def search(
    file: UploadFile,
    top_k: int = Query(default=5, ge=1, le=10),
    include_unlisted: bool = Query(default=False),
    k: str | None = Query(default=None),
    x_scan_token: str | None = Header(default=None),
):
    _check_token(k, x_scan_token)
    try:
        # Bound peak image memory, independently of the background build.
        with _search_lock:
            raw = file.file.read(MAX_UPLOAD_BYTES + 1)
            if not raw:
                raise HTTPException(status_code=400, detail="未收到图片内容")
            if len(raw) > MAX_UPLOAD_BYTES:
                raise HTTPException(status_code=413, detail="图片不能超过 15 MB")
            result = app.state.engine.search(raw, top_k=top_k, include_unlisted=include_unlisted)
    except HTTPException:
        raise
    except CatalogUnavailable as exc:
        raise HTTPException(status_code=503, detail="无法核验商品状态，请稍后重试") from exc
    except Exception as exc:
        raise HTTPException(status_code=400, detail="图片解析或识别失败") from exc
    return JSONResponse(result, headers={"Cache-Control": "no-store"})


@app.post("/api/reindex")
def reindex(
    request: Request,
    k: str | None = Query(default=None),
    x_scan_token: str | None = Header(default=None),
):
    client_host = request.client.host if request.client else ""
    forwarded = any(name in request.headers for name in ("x-forwarded-for", "x-real-ip", "forwarded"))
    if forwarded or client_host not in ("127.0.0.1", "::1"):
        _check_token(k, x_scan_token)
    return JSONResponse({"ok": True, **app.state.scheduler.request()}, headers={"Cache-Control": "no-store"})
