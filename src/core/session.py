"""会话状态管理 - 支持历史记录 + skill 暂停/恢复"""
from contextvars import ContextVar
import json
import os
import re
import tempfile
import threading
import weakref
from pathlib import Path
from src.utils import get_logger

logger = get_logger("sjagent.session")

HISTORY_DIR = Path(__file__).parent.parent.parent / "data" / "sessions"
CURRENT_SESSION_ID = ContextVar("current_session_id", default="default")
SESSION_ID_PATTERN = re.compile(r"^[A-Za-z0-9_-]{1,80}$")
_SESSION_LOCKS_GUARD = threading.Lock()
_SESSION_LOCKS = weakref.WeakValueDictionary()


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


class SessionManager:
    """
    会话管理器。

    数据结构：
    {
        "history": [{"role": "user/assistant", "content": "..."}],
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
        self.data = self._load()

    def _load(self) -> dict:
        if self.file.exists():
            try:
                with open(self.file, "r", encoding="utf-8") as f:
                    raw = json.load(f)
                # 兼容旧格式（纯 list）
                if isinstance(raw, list):
                    return {"history": raw, "pending": None}
                return raw
            except Exception:
                pass
        return {"history": [], "pending": None, "meta": {}}

    def _save(self):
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

    def get_history(self, max_turns: int = 10) -> list[dict]:
        """获取历史对话"""
        return self.data["history"][-(max_turns * 2):]

    def save_turn(self, user_input: str, assistant_reply: str):
        """保存一轮对话"""
        self.data["history"].append({"role": "user", "content": user_input})
        self.data["history"].append({"role": "assistant", "content": assistant_reply})
        # 裁剪
        if len(self.data["history"]) > 20 * 2:
            self.data["history"] = self.data["history"][-(20 * 2):]
        self._save()

    # ---- Skill 暂停/恢复 ----

    def has_pending(self) -> bool:
        """是否有未完成的 skill"""
        return self.data.get("pending") is not None

    def get_pending_intent(self) -> str | None:
        """获取未完成 skill 的意图"""
        pending = self.data.get("pending")
        return pending["intent"] if pending else None

    def get_state(self) -> dict | None:
        """获取未完成 skill 的状态"""
        pending = self.data.get("pending")
        return pending["state"] if pending else None

    def save_pending(self, intent: str, state: dict):
        """保存待恢复的 skill 状态"""
        self.data["pending"] = {"intent": intent, "state": state}
        self._save()

    def clear_pending(self):
        """清除待恢复状态"""
        self.data["pending"] = None
        self._save()

    # ---- Structured metadata ----

    def get_meta(self, key: str, default=None):
        """获取结构化会话元数据"""
        return self.data.get("meta", {}).get(key, default)

    def set_meta(self, key: str, value):
        """保存结构化会话元数据"""
        self.data.setdefault("meta", {})[key] = value
        self._save()

    # ---- 受限通道多轮完整对话历史（按策略隔离，至少 10 轮滑动窗口）----

    def get_channel_history(self, policy: str, max_turns: int = 10) -> list[dict]:
        """获取指定通道策略下最近 max_turns 轮完整对话历史（含工具调用与脱敏结果摘要）。"""
        limit = max(1, int(max_turns or 10))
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
        max_stored_turns: int = 20,
    ) -> None:
        """原子保存一轮受限通道的完整对话（用户提问 + 工具调用与脱敏返回摘要 + 助手回复）。"""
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
            "assistant": str(assistant_reply or ""),
        })
        keep = max(10, int(max_stored_turns or 20))
        if len(turns) > keep:
            histories[policy] = turns[-keep:]
        self._save()
