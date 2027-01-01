"""会话状态管理 - 支持历史记录 + skill 暂停/恢复"""
import json
import math
import os
import re
import stat
import tempfile
import threading
import weakref
from contextvars import ContextVar
from pathlib import Path
from time import monotonic, time

from src.core.config import get_config
from src.utils import get_logger

logger = get_logger("sjagent.session")

HISTORY_DIR = Path(__file__).parent.parent.parent / "data" / "sessions"
CURRENT_SESSION_ID = ContextVar("current_session_id", default="default")
SESSION_ID_PATTERN = re.compile(r"^[A-Za-z0-9_-]{1,80}$")
_SESSION_LOCKS_GUARD = threading.Lock()
_SESSION_LOCKS = weakref.WeakValueDictionary()
_CONTEXT_KEYS = ("last_order", "last_extraction", "last_sales_query_customer")
EXPIRED_PENDING_REPLY = "上次待办已过期，本次未执行。请核对已有记录，如需继续请重新发起。"


def session_operation_lock(session_id: str):
    """Serialize a session's confirmation, cancellation and pending updates."""
    key = normalize_session_id(session_id)
    with _SESSION_LOCKS_GUARD:
        lock = _SESSION_LOCKS.get(key)
        if lock is None:
            lock = threading.RLock()
            _SESSION_LOCKS[key] = lock
        return lock


def normalize_session_id(session_id: str) -> str:
    """Return a safe session id that cannot escape HISTORY_DIR."""
    value = str(session_id or "default").strip() or "default"
    if not SESSION_ID_PATTERN.fullmatch(value):
        raise ValueError("session_id 只能包含字母、数字、下划线和中划线")
    return value


def set_current_session_id(session_id: str):
    """记录当前请求的 session_id，供 workflow 写入结构化元数据。"""
    try:
        return CURRENT_SESSION_ID.set(normalize_session_id(session_id))
    except ValueError:
        return CURRENT_SESSION_ID.set("default")


def get_current_session_id() -> str:
    """获取当前请求 session_id。"""
    return CURRENT_SESSION_ID.get()


_cleanup_guard = threading.Lock()
_next_cleanup = 0.0


def _expired_session(data, cutoff: float) -> bool:
    """Only known session formats, never an incomplete or unrecognized file."""
    if isinstance(data, list):
        return all(isinstance(msg, dict) and msg.get("role") in ("user", "assistant") for msg in data)
    if not isinstance(data, dict) or data.get("pending") is not None:
        return False
    return isinstance(data.get("history"), list) and all(
        stamp < cutoff for stamp in data.get("activity", {}).values()
    )


def _cleanup_sessions(root: Path, current: str, cutoff: float):
    try:
        if root.is_symlink():
            return
        for path in root.glob("*.json"):
            if path.stem == current or not SESSION_ID_PATTERN.fullmatch(path.stem):
                continue
            lock = session_operation_lock(path.stem)
            if not lock.acquire(blocking=False):
                continue
            try:
                info = path.lstat()
                if not stat.S_ISREG(info.st_mode) or info.st_mtime >= cutoff:
                    continue
                with path.open(encoding="utf-8") as stream:
                    if not _expired_session(json.load(stream), cutoff):
                        continue
                # Atomic saves replace the inode. Skip any replacement during the read.
                latest = path.lstat()
                if os.path.samestat(info, latest) and latest.st_mtime_ns == info.st_mtime_ns:
                    path.unlink()
            except Exception as exc:  # noqa: BLE001 - best-effort background maintenance
                logger.warning(f"跳过会话清理 {path.name}: {type(exc).__name__}")
            finally:
                lock.release()
    except Exception as exc:  # noqa: BLE001 - best-effort background maintenance
        logger.warning(f"会话目录清理失败: {type(exc).__name__}")


def _schedule_cleanup(current: str):
    """At most one background scan per process per hour."""
    global _next_cleanup
    try:
        with _cleanup_guard:
            now = monotonic()
            if now < _next_cleanup:
                return
            days = get_config().session_retention_days
            if not math.isfinite(days) or days <= 0:
                return
            _next_cleanup = now + 3600
        threading.Thread(
            target=_cleanup_sessions, args=(HISTORY_DIR, current, time() - days * 86400),
            name="session-cleanup", daemon=True,
        ).start()
    except Exception as exc:  # noqa: BLE001 - best-effort background maintenance
        logger.warning(f"无法启动会话清理: {type(exc).__name__}")


class SessionManager:
    """
    会话管理器。

    数据结构：
    {
        "history": [{"role": "user/assistant", "content": "..."}],
        "activity": {"default": 0, "pending": 0, "<policy>": 0},  # Unix 秒
        "pending": {
            "intent": "order",
            "state": {...}  # skill 暂停时保存的状态
        }
    }
    """

    def __init__(self, session_id: str = "default"):
        self.session_id = normalize_session_id(session_id)
        HISTORY_DIR.mkdir(parents=True, exist_ok=True)
        self.file = (HISTORY_DIR / f"{self.session_id}.json").resolve()
        history_root = HISTORY_DIR.resolve()
        if history_root not in self.file.parents:
            raise ValueError("session_id 路径无效")
        with session_operation_lock(self.session_id):
            self.data = self._load()
        _schedule_cleanup(self.session_id)

    def _load(self) -> dict:
        if self.file.exists():
            try:
                with open(self.file, "r", encoding="utf-8") as f:
                    raw = json.load(f)
                    modified = os.fstat(f.fileno()).st_mtime
                # 兼容旧格式（纯 list）
                if isinstance(raw, list):
                    raw = {"history": raw, "pending": None}
                # 在首次写回前固定旧文件的时间，避免其他策略或元数据更新为旧对话续期。
                activity = raw.setdefault("activity", {})
                meta = raw.get("meta") or {}
                if raw.get("history") or any(key in meta for key in _CONTEXT_KEYS):
                    activity.setdefault("default", modified)
                if raw.get("pending") is not None:
                    activity.setdefault("pending", modified)
                for policy in meta.get("channel_history") or {}:
                    activity.setdefault(policy, modified)
                return raw
            except Exception:
                pass
        return {"history": [], "pending": None, "meta": {}}

    def _save(self):
        with session_operation_lock(self.session_id):
            self._atomic_save()

    def _atomic_save(self):
        temporary = None
        try:
            with tempfile.NamedTemporaryFile(mode="w", encoding="utf-8", dir=self.file.parent,
                                             prefix=f".{self.session_id}-", suffix=".tmp", delete=False) as f:
                temporary = Path(f.name)
                json.dump(self.data, f, ensure_ascii=False, indent=2)
                f.flush()
                os.fsync(f.fileno())
            os.replace(temporary, self.file)
        except Exception as e:
            logger.warning(f"保存会话失败: {e}")
            raise
        finally:
            if temporary is not None:
                temporary.unlink(missing_ok=True)

    # ---- 历史记录 ----

    def _idle(self, scope: str) -> bool:
        hours = get_config().idle_reset_hours
        last = self.data.get("activity", {}).get(scope)
        return hours > 0 and last is not None and time() - last > hours * 3600

    def _reset_history(self, scope: str):
        if not self._idle(scope):
            return
        meta = self.data.get("meta", {})
        if scope == "default":
            self.data["history"] = []
            for key in _CONTEXT_KEYS:
                meta.pop(key, None)
        else:
            meta.get("channel_history", {}).pop(scope, None)
        self.data["activity"].pop(scope)

    def get_history(self, max_turns: int | None = None, *, include_wecom_admin: bool = False) -> list[dict]:
        """获取历史对话"""
        self._reset_history("default")
        limit = max(1, int(max_turns or get_config().max_history_turns))
        return [
            {"role": entry["role"], "content": entry["content"]} if entry.get("wecom_admin") else entry
            for entry in self.data["history"][-(limit * 2):]
            if include_wecom_admin or not entry.get("wecom_admin")
        ]

    def save_turn(self, user_input: str, assistant_reply: str, *, wecom_admin: bool = False):
        """保存一轮对话"""
        self._reset_history("default")
        flags = {"wecom_admin": True} if wecom_admin else {}
        self.data["history"].append({"role": "user", "content": user_input, **flags})
        self.data["history"].append({"role": "assistant", "content": assistant_reply, **flags})
        self.data["history"] = self.data["history"][-(get_config().max_history_turns * 2):]
        self.data.setdefault("activity", {})["default"] = time()
        self.data.pop("pending_expired", None)
        self._save()

    # ---- Skill 暂停/恢复 ----

    def has_pending(self) -> bool:
        """是否有未完成的 skill"""
        # 只在读取待办时判定，其他只读策略既不会清除待办，也不能为其续期。
        if self.data.get("pending") is not None and self._idle("pending"):
            with session_operation_lock(self.session_id):
                self.data = self._load()
                if self.data.get("pending") is not None and self._idle("pending"):
                    intent = self.data["pending"].get("intent")
                    self.data["pending_expired"] = True
                    self.clear_pending()
                    logger.warning(f"闲置待办已过期，未执行 session={self.session_id} intent={intent}")
        return self.data.get("pending") is not None

    def expired_confirmation(self, text: str) -> bool:
        from src.core.channel_policy import is_explicit_confirmation

        return not self.has_pending() and self.data.get("pending_expired", False) and is_explicit_confirmation(text)

    def get_pending_intent(self) -> str | None:
        """获取未完成 skill 的意图"""
        pending = self.data.get("pending") if self.has_pending() else None
        return pending["intent"] if pending else None

    def get_state(self) -> dict | None:
        """获取未完成 skill 的状态"""
        pending = self.data.get("pending") if self.has_pending() else None
        return pending["state"] if pending else None

    def save_pending(self, intent: str, state: dict):
        """保存待恢复的 skill 状态"""
        self.data.setdefault("activity", {})["pending"] = time()
        self.data.pop("pending_expired", None)
        self.data["pending"] = {"intent": intent, "state": state}
        self._save()

    def clear_pending(self):
        """清除待恢复状态"""
        self.data.get("activity", {}).pop("pending", None)
        self.data["pending"] = None
        self._save()

    # ---- Structured metadata ----

    def get_meta(self, key: str, default=None):
        """获取结构化会话元数据"""
        if key in _CONTEXT_KEYS:
            self._reset_history("default")
        return self.data.get("meta", {}).get(key, default)

    def set_meta(self, key: str, value):
        """保存结构化会话元数据"""
        if key in _CONTEXT_KEYS:
            self._reset_history("default")
            # 有些追问只保存提取结果和待办，尚无首轮对话。
            self.data.setdefault("activity", {}).setdefault("default", time())
        self.data.setdefault("meta", {})[key] = value
        self._save()

    # ---- 受限通道多轮完整对话历史（按策略隔离）----

    def get_channel_history(self, policy: str, max_turns: int | None = None) -> list[dict]:
        """获取指定通道策略下最近 max_turns 轮完整对话历史（含工具调用与脱敏结果摘要）。"""
        self._reset_history(policy)
        limit = max(1, int(max_turns or get_config().max_history_turns))
        histories = self.data.get("meta", {}).get("channel_history")
        if not isinstance(histories, dict):
            return []
        turns = histories.get(policy)
        if not isinstance(turns, list):
            return []
        return list(turns[-limit:])

    def save_channel_turn(
        self,
        policy: str,
        user_input: str,
        assistant_reply: str,
        *,
        tool_steps: list[list[dict]] | None = None,
        input_type: str = "",
        max_stored_turns: int | None = None,
    ) -> None:
        """原子保存一轮受限通道的完整对话（用户提问 + 工具调用与脱敏返回摘要 + 助手回复）。"""
        self._reset_history(policy)
        self.data.setdefault("activity", {})[policy] = time()
        meta = self.data.setdefault("meta", {})
        histories = meta.setdefault("channel_history", {})
        if not isinstance(histories, dict):
            histories = {}
            meta["channel_history"] = histories
        turns = histories.setdefault(policy, [])
        if not isinstance(turns, list):
            turns = []
            histories[policy] = turns
        turns.append({
            "user": str(user_input or ""),
            "tool_steps": tool_steps or [],
            **({"input_type": input_type} if input_type else {}),
            "assistant": str(assistant_reply or ""),
        })
        keep = max(1, int(max_stored_turns or get_config().max_history_turns))
        if len(turns) > keep:
            histories[policy] = turns[-keep:]
        self._save()
