"""Account-scoped, short-lived bag image jobs; no giftbox export dependency."""
from __future__ import annotations

from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass, field
from pathlib import Path
import re
import shutil
import tempfile
from threading import Event, Lock, Thread
import time
from typing import BinaryIO
import uuid

from .bag_image_export import BagImageExportResult, BagImageExportService

STEPS = [("queued", "等待打包"), ("prepare", "读取泡袋资料"), ("images", "读取商品图片"),
         ("archive", "打包压缩包"), ("completed", "已完成")]


@dataclass(frozen=True)
class BagImageDownload:
    filename: str
    stream: BinaryIO


@dataclass
class BagImageJob:
    job_id: str
    owner: int
    product_id: int
    request_id: str
    manifest_token: str
    status: str = "pending"
    current_step: str = "queued"
    progress: int = 0
    message: str = "已加入泡袋图片导出队列"
    filename: str = ""
    error: str = ""
    created_at: float = field(default_factory=time.time)
    updated_at: float = field(default_factory=time.time)
    completed_at: float = 0
    path: Path | None = None

    def snapshot(self):
        current = next((i for i, step in enumerate(STEPS) if step[0] == self.current_step), 0)
        steps = []
        for index, (key, label) in enumerate(STEPS):
            state = "completed" if self.status == "completed" or index < current else "pending"
            if index == current and self.status != "completed":
                state = "failed" if self.status == "failed" else "running"
            steps.append({"key": key, "label": label, "status": state})
        result = {key: getattr(self, key) for key in ("job_id", "product_id", "status", "progress", "message",
                  "filename", "error", "created_at", "updated_at", "completed_at")}
        result.update(steps=steps, include_main_image=True)
        if isinstance(self.product_id, list):
            result['product_ids'] = self.product_id
            result['product_id'] = self.product_id[0]
        if self.status == "completed":
            result["download_url"] = f"/api/product/bag-image-export/jobs/{self.job_id}/download"
        return result


class BagImageExportJobManager:
    def __init__(self, *, service_factory=BagImageExportService, ttl_seconds=1800, max_active_jobs=8):
        self.service_factory = service_factory
        self.ttl_seconds = max(1, int(ttl_seconds))
        self.max_active_jobs = max(1, int(max_active_jobs))
        self._temporary = tempfile.TemporaryDirectory(prefix="sjagent-bag-images-")
        self.root = Path(self._temporary.name)
        self._executor = ThreadPoolExecutor(max_workers=2, thread_name_prefix="bag-image-export")
        self._lock = Lock()
        self._jobs = {}
        self._stop = Event()
        self._janitor = Thread(target=self._clean_periodically, name="bag-image-cleanup", daemon=True)
        self._janitor.start()

    def close(self):
        self._stop.set()
        self._janitor.join()
        self._executor.shutdown(wait=True)
        self._temporary.cleanup()

    def _clean_periodically(self):
        while not self._stop.wait(min(60, self.ttl_seconds)):
            self._cleanup()

    def _cleanup(self):
        now = time.time()
        with self._lock:
            finished = sorted((job for job in self._jobs.values() if job.status in {"completed", "failed"}), key=lambda job: job.updated_at)
            total = sum(job.path.stat().st_size for job in finished if job.path and job.path.is_file())
            remaining = len(finished)
            for job in finished:
                expired = now - (job.completed_at or job.updated_at) > self.ttl_seconds
                if expired or remaining > 20 or total > 1024 * 1024 * 1024:
                    if job.path and job.path.is_file():
                        total -= job.path.stat().st_size
                    self._jobs.pop(job.job_id, None)
                    shutil.rmtree(self.root / job.job_id, ignore_errors=True)
                    remaining -= 1

    def start(self, owner, product_id, manifest_token, request_id):
        if not re.fullmatch(r"[A-Za-z0-9_-]{8,64}", str(request_id or "")):
            raise ValueError("缺少有效的导出请求标识")
        if not isinstance(manifest_token, str) or not manifest_token:
            raise ValueError("请先打开泡袋图片预览再导出")
        owner = int(owner)
        product_id = list(product_id) if isinstance(product_id, list) else int(product_id)
        self._cleanup()
        with self._lock:
            for existing in self._jobs.values():
                if existing.owner == owner and existing.request_id == request_id:
                    if existing.product_id != product_id or existing.manifest_token != manifest_token:
                        raise ValueError("导出请求标识已用于其他图片，请重新打开导出窗口")
                    return existing.snapshot()
        manifest = self.service_factory().preview(product_id)
        if manifest["manifest_token"] != manifest_token:
            raise ValueError("商品图片已变更，请重新打开导出窗口核对")
        with self._lock:
            # Recheck under the insertion lock: simultaneous clicks are one task.
            for existing in self._jobs.values():
                if existing.owner == owner and existing.request_id == request_id:
                    if existing.product_id != product_id or existing.manifest_token != manifest_token:
                        raise ValueError("导出请求标识已使用，请重新打开导出窗口")
                    return existing.snapshot()
            if sum(job.status in {"pending", "running"} for job in self._jobs.values()) >= self.max_active_jobs:
                raise ValueError("导出队列已满，请等待当前任务完成后再试")
            job = BagImageJob("bix-" + uuid.uuid4().hex, owner, product_id, request_id, manifest_token)
            self._jobs[job.job_id] = job
        try:
            self._executor.submit(self._run, job.job_id)
        except Exception:
            with self._lock:
                self._jobs.pop(job.job_id, None)
            raise
        return self.get(owner, job.job_id)

    def get(self, owner, job_id):
        self._cleanup()
        with self._lock:
            job = self._jobs.get(str(job_id))
            return job.snapshot() if job and job.owner == int(owner) else None

    def list_snapshots(self, owner, ids):
        snapshots = [self.get(owner, job_id) for job_id in dict.fromkeys(ids)]
        return [snapshot for snapshot in snapshots if snapshot is not None]

    def download(self, owner, job_id):
        self._cleanup()
        with self._lock:
            job = self._jobs.get(str(job_id))
            if (not job or job.owner != int(owner) or job.status != "completed"
                    or not job.path or not job.path.is_file()):
                return None
            return BagImageExportResult(job.filename, job.path)

    def open_download(self, owner, job_id):
        self._cleanup()
        with self._lock:
            job = self._jobs.get(str(job_id))
            if not job or job.owner != int(owner) or job.status != "completed" or not job.path:
                return None
            try:
                return BagImageDownload(job.filename, job.path.open("rb"))
            except FileNotFoundError:
                return None

    def _update(self, job_id, **fields):
        with self._lock:
            job = self._jobs.get(job_id)
            if job:
                for key, value in fields.items():
                    setattr(job, key, value)
                job.updated_at = time.time()

    def _run(self, job_id):
        job = self._jobs[job_id]
        self._update(job_id, status="running", current_step="prepare", progress=5, message="正在读取泡袋图片资料")
        try:
            result = self.service_factory().export_zip(job.product_id, self.root / job_id,
                manifest_token=job.manifest_token,
                progress_callback=lambda step, progress, message: self._update(job_id,
                    current_step=step, progress=progress, message=message))
            self._update(job_id, status="completed", current_step="completed", progress=100,
                         message="泡袋图片压缩包已完成", filename=result.filename, path=result.path, completed_at=time.time())
        except Exception as error:
            shutil.rmtree(self.root / job_id, ignore_errors=True)
            self._update(job_id, status="failed", error=str(error) if isinstance(error, (ValueError, LookupError)) else "泡袋图片打包失败，请稍后重试",
                         message="泡袋图片打包失败", completed_at=time.time())


_manager = None
_manager_lock = Lock()


def get_bag_image_export_job_manager():
    global _manager
    with _manager_lock:
        if _manager is None:
            _manager = BagImageExportJobManager()
        return _manager
