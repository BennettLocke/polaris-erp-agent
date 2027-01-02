"""北极星智能体总控台核心模块：动态元数据、脱敏审计日志、持久化急停开关与今日用量统计。"""

from __future__ import annotations

from contextlib import closing, contextmanager
from datetime import datetime, timedelta, timezone
import hashlib
import json
import os
from pathlib import Path
import re
import sqlite3
import tempfile
import threading
import time
from typing import Any

from src.utils import get_logger, redact_credentials

logger = get_logger("sjagent.agent_console")

CONSOLE_DATA_DIR = Path(__file__).resolve().parent.parent.parent / "data" / "agent_console"
MAX_AUDIT_ROWS = 2000
MAX_QUESTION_SUMMARY_CHARS = 160
MAX_REPLY_SUMMARY_CHARS = 220
WECOM_HEARTBEAT_STALE_SECONDS = 180

_CONTROLS_LOCK = threading.RLock()
_AUDIT_LOCK = threading.RLock()
_WECOM_STATUS_LOCK = threading.RLock()

# Canonical channel metadata (labels only; live runtime states are probed dynamically).
CHANNEL_LABELS: dict[str, str] = {
    "mcp": "远程 MCP 通道",
    "wecom": "企微官方机器人",
    "external_inbound": "智能体客户端",
    "web_chat": "网站对话框",
}

CONTROL_DEFINITIONS: tuple[dict[str, str], ...] = (
    {
        "channel": "web_chat",
        "label": "网站对话框",
        "description": "暂停网站普通对话和流式对话，独立的图片识别入口仍可使用。",
        "policy": "web_admin",
        "endpoint": "/api/agent/chat",
    },
    {
        "channel": "mcp",
        "label": "远程 MCP 通道",
        "description": "暂停后立即拦截 /mcp 外部 AI 与语音助手的工具调用请求。",
        "policy": "mcp_readonly",
        "endpoint": "/mcp",
    },
    {
        "channel": "wecom",
        "label": "企微内部私聊 / 回复",
        "description": "暂停后，企微私聊和内部群将停止自动回复。",
        "policy": "internal_readonly",
        "endpoint": "WeCom WS",
    },
    {
        "channel": "external_inbound",
        "label": "对外自动通道",
        "description": "暂停后立即拦截 /api/channel/inbound（智能体客户端与对外自动客服通道）请求。",
        "policy": "external_customer / qianniu_cs / external_admin",
        "endpoint": "/api/channel/inbound",
    },
)
VALID_CONTROL_CHANNELS = frozenset(item["channel"] for item in CONTROL_DEFINITIONS)

POLICY_META: dict[str, dict[str, str]] = {
    "internal_readonly": {"label": "企微内部只读", "scope": "内部群 / 内部单聊"},
    "external_admin": {"label": "外部管理只读", "scope": "受控外部管理通道"},
    "external_customer": {"label": "对外客户公开", "scope": "外部客户公开咨询"},
    "qianniu_cs": {"label": "千牛客服公开", "scope": "千牛桌面客服助手"},
    "mcp_readonly": {"label": "远程 MCP 只读", "scope": "小爱 / 外部 AI 语音只读"},
}
POLICY_ORDER: tuple[str, ...] = (
    "internal_readonly",
    "external_admin",
    "external_customer",
    "qianniu_cs",
    "mcp_readonly",
)

_SENSITIVE_ENV_VARS = (
    "POLARIS_MCP_TOKEN",
    "WECOM_BOT_SECRET",
    "WECOM_INTERNAL_PUSH_TOKEN",
    "SJAGENT_AGENT_READ_TOKEN",
    "AGENT_READ_TOKEN",
    "ANTHROPIC_API_KEY",
    "OPENAI_API_KEY",
    "DEEPSEEK_API_KEY",
    "DASHSCOPE_API_KEY",
    "MIMO_API_KEY",
    "FEISHU_APP_SECRET",
    "ERP_API_KEY",
    "SJAGENT_CORE_DB_PASSWORD",
    "WECHAT_MINIAPP_SECRET",
    "OSS_ACCESS_KEY_SECRET",
    "VOLC_ASR_API_KEY",
    "VOLC_TTS_API_KEY",
    "SJAGENT_SECRET_KEY",
    "SJAGENT_ADMIN_QUERY_TOKEN",
    "ADMIN_PASSWORD",
    "DB_PASSWORD",
)
_INLINE_SECRET_RE = re.compile(
    r"(\b(?:bearer)\s+)[A-Za-z0-9._~+/=-]{8,}"
    r"|((?<![a-z0-9])(?:[a-z0-9_-]+[_-])?(?:api[_-]?key|secret|password|passwd|access[_-]?token|token)[\"']?\s*[:=]\s*[\"']?)[^\s\"',;}&]+"
    r"|\b(?:sk|gho|ghp|ghu|ghs)[_-][A-Za-z0-9_-]{8,}\b",
    re.IGNORECASE,
)
_CN_PHONE_RE = re.compile(r"(?<!\d)(?:\+?86[ -]?)?(1[3-9]\d)[ -]?\d{4}[ -]?(\d{4})(?!\d)")


def _shanghai_now() -> datetime:
    try:
        from zoneinfo import ZoneInfo
        tz = ZoneInfo("Asia/Shanghai")
    except Exception:
        tz = timezone(timedelta(hours=8))
    return datetime.now(tz)


def _data_dir() -> Path:
    override = os.getenv("POLARIS_CONSOLE_DATA_DIR", "").strip()
    root = Path(override) if override else CONSOLE_DATA_DIR
    root.mkdir(parents=True, exist_ok=True)
    return root


def controls_file() -> Path:
    return _data_dir() / "channel_controls.json"


def audit_db_path() -> Path:
    return _data_dir() / "audit.sqlite3"


def wecom_status_file() -> Path:
    """Resolve non-secret WeCom heartbeat status file path (env-overridable)."""
    override = (
        os.getenv("POLARIS_WECOM_STATUS_FILE", "").strip()
        or os.getenv("WECOM_STATUS_FILE", "").strip()
    )
    if override:
        return Path(override)
    return _data_dir() / "wecom_status.json"


def wecom_heartbeat_stale_seconds() -> int:
    raw = os.getenv("POLARIS_WECOM_HEARTBEAT_STALE_SECONDS", "").strip()
    try:
        val = int(raw) if raw else WECOM_HEARTBEAT_STALE_SECONDS
        return max(10, val)
    except ValueError:
        return WECOM_HEARTBEAT_STALE_SECONDS


def write_wecom_status(
    *,
    ws_connected: bool,
    status: str = "",
    authorized_groups_count: int = 0,
    registered_groups_count: int = 0,
    allow_internal_dm: bool = False,
    dm_mode: str = "",
    secret_configured: bool = True,
    pid: int | None = None,
) -> Path:
    """Atomically write strictly non-secret WeCom process heartbeat with 0600 permissions."""
    now = _shanghai_now()
    clean_status = str(status or ("online" if ws_connected else "offline")).strip().lower()
    if clean_status not in {"online", "connecting", "reconnecting", "starting", "offline"}:
        clean_status = "online" if ws_connected else "offline"

    clean_dm_mode = sanitize_audit_text(
        dm_mode or ("已开启（企微内部成员）" if allow_internal_dm else "已关闭"),
        max_len=80,
    )
    payload: dict[str, Any] = {
        "status": clean_status,
        "ws_connected": bool(ws_connected),
        "updated_at": now.isoformat(timespec="seconds"),
        "updated_ts": int(now.timestamp()),
        "authorized_groups_count": max(0, int(authorized_groups_count or 0)),
        "registered_groups_count": max(0, int(registered_groups_count or 0)),
        "allow_internal_dm": bool(allow_internal_dm),
        "dm_mode": clean_dm_mode,
        "secret_configured": bool(secret_configured),
        "pid": int(pid if pid is not None else os.getpid()),
    }

    path = wecom_status_file()
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp_path: Path | None = None
    with _WECOM_STATUS_LOCK:
        try:
            with tempfile.NamedTemporaryFile(
                mode="w",
                encoding="utf-8",
                dir=path.parent,
                prefix=".wecom_status-",
                suffix=".tmp",
                delete=False,
            ) as fh:
                tmp_path = Path(fh.name)
                os.chmod(tmp_path, 0o600)
                json.dump(payload, fh, ensure_ascii=False, indent=2)
                fh.flush()
                os.fsync(fh.fileno())
            os.chmod(tmp_path, 0o600)
            os.replace(tmp_path, path)
        finally:
            if tmp_path is not None:
                tmp_path.unlink(missing_ok=True)
    return path


def read_wecom_status() -> dict[str, Any] | None:
    """Read non-secret WeCom heartbeat status file and evaluate freshness."""
    path = wecom_status_file()
    if not path.exists():
        return None
    try:
        with open(path, "r", encoding="utf-8") as fh:
            raw = json.load(fh)
        if not isinstance(raw, dict):
            return None
    except Exception as exc:
        logger.warning(f"读取企微状态文件失败: {type(exc).__name__}")
        return None

    now_ts = _shanghai_now().timestamp()
    updated_at = str(raw.get("updated_at") or "").strip()
    updated_ts: float | None = None
    if isinstance(raw.get("updated_ts"), (int, float)):
        updated_ts = float(raw["updated_ts"])
    elif updated_at:
        try:
            dt = datetime.fromisoformat(updated_at)
            if dt.tzinfo is None:
                dt = dt.replace(tzinfo=_shanghai_now().tzinfo)
            updated_ts = dt.timestamp()
        except ValueError:
            updated_ts = None

    age_seconds = max(0, int(round(now_ts - updated_ts))) if updated_ts is not None else None
    stale_limit = wecom_heartbeat_stale_seconds()
    stale = age_seconds is None or age_seconds > stale_limit
    ws_connected = bool(raw.get("ws_connected", False))
    allow_dm = bool(raw.get("allow_internal_dm", False))
    dm_mode = sanitize_audit_text(
        raw.get("dm_mode") or ("已开启（企微内部成员）" if allow_dm else "已关闭"),
        max_len=80,
    )
    return {
        "status": sanitize_audit_text(raw.get("status") or ("online" if ws_connected else "offline"), max_len=24),
        "ws_connected": ws_connected,
        "updated_at": updated_at,
        "age_seconds": age_seconds,
        "stale": stale,
        "stale_seconds": stale_limit,
        "authorized_groups_count": max(0, int(raw.get("authorized_groups_count") or 0)),
        "registered_groups_count": max(0, int(raw.get("registered_groups_count") or 0)),
        "allow_internal_dm": allow_dm,
        "dm_mode": dm_mode,
        "secret_configured": bool(raw.get("secret_configured", False)),
    }


def secret_status(env_var: str, *, min_length: int = 1) -> dict[str, Any]:
    """Return strictly non-secret configuration status (never returns any secret chars)."""
    raw = os.getenv(env_var, "").strip()
    configured = bool(raw)
    valid = configured and len(raw) >= min_length
    if not configured:
        mask = "未配置"
    elif valid:
        mask = "已配置（已脱敏）"
    else:
        mask = f"已配置（长度不足 {min_length} 位，已脱敏）"
    return {
        "configured": configured,
        "valid": valid,
        "mask": mask,
    }


def sanitize_audit_text(text: Any, *, max_len: int | None = MAX_REPLY_SUMMARY_CHARS) -> str:
    """Strictly redact tokens, credentials, and phone numbers before persisting or returning."""
    raw = str(text or "")
    if not raw:
        return ""
    cleaned = redact_credentials(raw)
    for var in _SENSITIVE_ENV_VARS:
        secret = os.getenv(var, "").strip()
        if secret and secret in cleaned:
            cleaned = cleaned.replace(secret, "[redacted]")

    def _mask_inline(match: re.Match[str]) -> str:
        if match.group(1):
            return f"{match.group(1)}[redacted]"
        if match.group(2):
            return f"{match.group(2)}[redacted]"
        return "[redacted]"

    cleaned = _INLINE_SECRET_RE.sub(_mask_inline, cleaned)
    cleaned = _CN_PHONE_RE.sub(r"\1****\2", cleaned)
    if max_len is None:
        return cleaned.strip()
    cleaned = re.sub(r"\s+", " ", cleaned).strip()
    if len(cleaned) > max_len:
        cleaned = cleaned[: max(1, max_len - 1)].rstrip() + "…"
    return cleaned


def mask_actor(channel: str, raw_id: Any) -> str:
    """Produce a deterministic, irreversible masked actor identifier for audit logs."""
    chan = re.sub(r"[^a-z0-9_-]", "", str(channel or "unknown").lower()) or "unknown"
    raw = str(raw_id or "").strip()
    if not raw:
        return f"{chan}:anon"
    digest = hashlib.sha256(f"{chan}:{raw}".encode("utf-8")).hexdigest()[:10]
    return f"{chan}:{digest}"


# ---------------------------------------------------------------------------
# Persistent Kill-Switch Controls
# ---------------------------------------------------------------------------

def _read_controls_raw() -> dict[str, dict[str, Any]]:
    path = controls_file()
    if not path.exists():
        return {}
    try:
        with open(path, "r", encoding="utf-8") as fh:
            data = json.load(fh)
        if isinstance(data, dict):
            return {
                str(k): v for k, v in data.items()
                if k in VALID_CONTROL_CHANNELS and isinstance(v, dict)
            }
    except Exception as exc:
        logger.warning(f"读取通道急停配置失败: {type(exc).__name__}")
    return {}


def _write_controls_raw(payload: dict[str, dict[str, Any]]) -> None:
    path = controls_file()
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp_path: Path | None = None
    try:
        with tempfile.NamedTemporaryFile(
            mode="w",
            encoding="utf-8",
            dir=path.parent,
            prefix=".channel_controls-",
            suffix=".tmp",
            delete=False,
        ) as fh:
            tmp_path = Path(fh.name)
            json.dump(payload, fh, ensure_ascii=False, indent=2)
            fh.flush()
            os.fsync(fh.fileno())
        os.replace(tmp_path, path)
    finally:
        if tmp_path is not None:
            tmp_path.unlink(missing_ok=True)


def is_channel_paused(channel: str) -> bool:
    """Check persistent kill-switch state directly from disk (multi-worker safe)."""
    if channel not in VALID_CONTROL_CHANNELS:
        return False
    raw = _read_controls_raw()
    entry = raw.get(channel)
    return bool(entry.get("paused", False)) if isinstance(entry, dict) else False


def get_channel_controls() -> list[dict[str, Any]]:
    """Return full list of kill-switch channel states."""
    raw = _read_controls_raw()
    result: list[dict[str, Any]] = []
    for item in CONTROL_DEFINITIONS:
        chan = item["channel"]
        saved = raw.get(chan) or {}
        result.append({
            **item,
            "paused": bool(saved.get("paused", False)),
            "updated_at": str(saved.get("updated_at") or ""),
            "updated_by": sanitize_audit_text(saved.get("updated_by") or "", max_len=40),
            "reason": sanitize_audit_text(saved.get("reason") or "", max_len=120),
        })
    return result


def set_channel_control(
    channel: str,
    paused: bool,
    *,
    operator: str = "",
    reason: str = "",
) -> dict[str, Any]:
    """Persistently pause or resume a single channel."""
    clean_channel = str(channel or "").strip()
    if clean_channel not in VALID_CONTROL_CHANNELS:
        raise ValueError(f"不支持的控制通道: {clean_channel}")
    now_iso = _shanghai_now().isoformat(timespec="seconds")
    clean_operator = sanitize_audit_text(operator or "admin", max_len=40) or "admin"
    clean_reason = sanitize_audit_text(reason or "", max_len=120)
    with _CONTROLS_LOCK:
        raw = _read_controls_raw()
        raw[clean_channel] = {
            "paused": bool(paused),
            "updated_at": now_iso,
            "updated_by": clean_operator,
            "reason": clean_reason,
        }
        _write_controls_raw(raw)
    logger.info(
        f"channel_control channel={clean_channel} paused={bool(paused)} operator={clean_operator}"
    )
    controls = get_channel_controls()
    current = next(c for c in controls if c["channel"] == clean_channel)
    return {"control": current, "controls": controls}


# ---------------------------------------------------------------------------
# Structured Audit & Usage Store (SQLite WAL, bounded retention, fail-safe)
# ---------------------------------------------------------------------------

def _connect_audit() -> sqlite3.Connection:
    db_file = audit_db_path()
    conn = sqlite3.connect(str(db_file), timeout=5.0)
    conn.row_factory = sqlite3.Row
    # SQLite can return BUSY immediately when two processes first switch to WAL.
    for attempt in range(6):
        try:
            conn.execute("PRAGMA journal_mode=WAL")
            break
        except sqlite3.OperationalError as exc:
            if "locked" not in str(exc) or attempt == 5:
                conn.close()
                raise
            time.sleep(0.02 * (attempt + 1))
    conn.execute(
        """
        CREATE TABLE IF NOT EXISTS agent_audit_log (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            created_at TEXT NOT NULL,
            biz_date TEXT NOT NULL,
            channel TEXT NOT NULL,
            sub_channel TEXT NOT NULL DEFAULT '',
            policy TEXT NOT NULL DEFAULT '',
            actor_masked TEXT NOT NULL DEFAULT '',
            question_summary TEXT NOT NULL DEFAULT '',
            tools_called_json TEXT NOT NULL DEFAULT '[]',
            blocked_tools_json TEXT NOT NULL DEFAULT '[]',
            denied INTEGER NOT NULL DEFAULT 0,
            status TEXT NOT NULL DEFAULT 'ok',
            reason TEXT NOT NULL DEFAULT '',
            elapsed_ms INTEGER NOT NULL DEFAULT 0,
            reply_summary TEXT NOT NULL DEFAULT ''
        )
        """
    )
    conn.execute(
        "CREATE INDEX IF NOT EXISTS idx_audit_biz_channel ON agent_audit_log (biz_date, channel)"
    )
    conn.execute(
        "CREATE INDEX IF NOT EXISTS idx_audit_channel_id ON agent_audit_log (channel, id DESC)"
    )
    columns = ("thread_key", "sender_id", "sender_name", "chat_title", "question", "reply")

    def missing():
        return set(columns) - {row["name"] for row in conn.execute("PRAGMA table_info(agent_audit_log)")}

    if missing():
        # Gunicorn and the independent WeCom process may upgrade simultaneously.
        with conn:
            conn.execute("BEGIN IMMEDIATE")
            for column in sorted(missing()):
                conn.execute(f"ALTER TABLE agent_audit_log ADD COLUMN {column} TEXT")
    conn.execute("CREATE INDEX IF NOT EXISTS idx_audit_thread ON agent_audit_log(thread_key, created_at, id)")
    conn.execute("CREATE TABLE IF NOT EXISTS agent_thread_alias (thread_key TEXT PRIMARY KEY, alias TEXT NOT NULL)")
    return conn


THREAD_LABELS = {
    "wecom_dm": "企微员工",
    "wecom_group": "企微内部群",
    "web_chat": "网站对话框",
    "mcp": "远程 MCP",
    "external_inbound": "智能体客户端",
}


def _thread_channel(channel, sub_channel):
    if channel == "wecom":
        return "wecom_group" if sub_channel == "wecom_group" else "wecom_dm"
    return channel


def _object_id(value):
    """Keep ordinary IDs editable. Mask sensitive IDs without merging similar phone numbers."""
    raw = str(value or "").strip()
    clean = sanitize_audit_text(raw, max_len=512)
    if clean != raw or any(part in (".", "..") for part in raw.split("/")):
        return "masked-" + hashlib.sha256(raw.encode()).hexdigest()[:20]
    return clean


def _row_key(row):
    channel = _thread_channel(row["channel"], row["sub_channel"])
    if row["thread_key"]:
        _, _, target = row["thread_key"].partition(":")
        return f"{channel}:{_object_id(target)}"
    if channel == "wecom_dm" and row["sender_id"]:
        return f'{channel}:{_object_id(row["sender_id"])}'
    # Pre-migration actors are irreversible and may include the group speaker or MCP tool.
    # Never guess their real identity or merge all anonymous rows.
    actor = row["actor_masked"]
    if not actor or actor.endswith(":anon"):
        actor = str(row["id"])
    return f"{channel}:历史:{_object_id(actor)}"


def _aliases(conn):
    return {row["thread_key"]: sanitize_audit_text(row["alias"], max_len=48)
            for row in conn.execute("SELECT thread_key, alias FROM agent_thread_alias")}


def set_thread_alias(key: str, alias: str):
    channel, _, target = key.partition(":")
    if channel not in THREAD_LABELS or not target.strip() or len(key) > 600 or len(alias) > 48:
        raise ValueError("无效会话或备注名过长")
    if key != sanitize_audit_text(key, max_len=600):
        raise ValueError("无效会话标识")
    name = sanitize_audit_text(alias, max_len=48)
    with closing(_connect_audit()) as conn, conn:
        if name:
            conn.execute("""
                INSERT INTO agent_thread_alias(thread_key, alias) VALUES (?, ?)
                ON CONFLICT(thread_key) DO UPDATE SET alias = excluded.alias
            """, (key, name))
        else:
            conn.execute("DELETE FROM agent_thread_alias WHERE thread_key = ?", (key,))
    return {"thread_key": key, "alias": name}


def query_threads(channel="all", search="", page=1, limit=30):
    page, limit = max(1, page), max(1, min(limit, 100))
    # The bounded audit store has at most MAX_AUDIT_ROWS turns. Fetch only metadata
    # so historical and newly written rows can use the same grouping and search rules.
    with closing(_connect_audit()) as conn:
        aliases = _aliases(conn)
        rows = conn.execute("""
            SELECT id, channel, sub_channel, actor_masked, thread_key, created_at,
                   sender_id, sender_name, chat_title, question_summary, reply_summary
            FROM agent_audit_log ORDER BY created_at DESC, id DESC
        """).fetchall()
    grouped = {}
    opening = {}
    for row in rows:
        kind = _thread_channel(row["channel"], row["sub_channel"])
        if channel not in ("all", kind, row["channel"]):
            continue
        key = _row_key(row)
        if key not in grouped:
            label = THREAD_LABELS.get(kind, "历史会话")
            target = key.partition(":")[2]
            grouped[key] = {
                "thread_key": key, "channel": kind, "channel_label": label,
                "target_id": target, "alias": aliases.get(key, ""),
                "message_count": 0, "last_active": row["created_at"],
                "summary": sanitize_audit_text(row["reply_summary"] or row["question_summary"], max_len=80),
                "display_name": "",
            }
        entry = grouped[key]
        entry["message_count"] += 1
        if kind in ("mcp", "web_chat") and row["thread_key"] and row["question_summary"]:
            opening[key] = row["question_summary"]
        if not entry["display_name"]:
            name = row["chat_title"] if kind == "wecom_group" else row["sender_name"]
            entry["display_name"] = sanitize_audit_text(name, max_len=80)
    items = []
    for item in grouped.values():
        target = item["target_id"]
        suffix = target if len(target) <= 20 else target[-8:]
        prefix = "历史 · " if target.startswith("历史:") else ""
        fallback = f'{prefix}{item["channel_label"]} · {suffix}'
        original = item["display_name"] or sanitize_audit_text(opening.get(item["thread_key"]), max_len=32)
        item["display_name"] = item["alias"] or original or fallback
        if search.strip().casefold() in " ".join((
            original, item["display_name"], item["channel_label"], target, item["summary"]
        )).casefold():
            items.append(item)
    start = (page - 1) * limit
    return {"items": items[start:start + limit], "total": len(items), "page": page, "limit": limit}


def _read_tools(raw):
    try:
        names = json.loads(raw or "[]")
    except (ValueError, TypeError):
        return []
    return [sanitize_audit_text(name, max_len=64) for name in names] if isinstance(names, list) else []


def thread_messages(key):
    with closing(_connect_audit()) as conn:
        aliases = _aliases(conn)
        # Legacy and redacted keys must be derived on read. Use the index for ordinary turns.
        if ":masked-" in key or ":历史:" in key:
            rows = conn.execute("SELECT * FROM agent_audit_log ORDER BY created_at, id").fetchall()
        else:
            rows = conn.execute("""
                SELECT * FROM agent_audit_log
                WHERE thread_key = ? OR thread_key IS NULL OR thread_key = ''
                ORDER BY created_at, id
            """, (key,)).fetchall()
    items = []
    for row in rows:
        if _row_key(row) != key:
            continue
        sender = _object_id(row["sender_id"])
        name = sanitize_audit_text(row["sender_name"], max_len=80)
        alias = aliases.get(f"wecom_dm:{sender}", "") if row["channel"] == "wecom" else ""
        items.append({
            "id": row["id"], "created_at": row["created_at"],
            "sender_id": sender, "sender_name": name, "sender_alias": alias,
            "sender_display_name": alias or name or sender,
            "question": sanitize_audit_text(row["question"] or row["question_summary"], max_len=None),
            "reply": sanitize_audit_text(row["reply"] or row["reply_summary"], max_len=None),
            "tools_called": _read_tools(row["tools_called_json"]),
            "blocked_tools": _read_tools(row["blocked_tools_json"]),
            "elapsed_ms": row["elapsed_ms"], "denied": bool(row["denied"]),
            "status": sanitize_audit_text(row["status"]), "reason": sanitize_audit_text(row["reason"]),
            "policy": sanitize_audit_text(row["policy"]), "sub_channel": sanitize_audit_text(row["sub_channel"]),
        })
    return {"items": items, "total": len(items)}


@contextmanager
def audit_channel_errors(started, **event):
    """Preserve channel-specific error handling without losing the failed turn."""
    try:
        yield
    except Exception:
        record_audit_event(**event, reason="error", elapsed_ms=int((time.monotonic() - started) * 1000))
        raise


def record_audit_event(
    *,
    channel: str,
    policy: str = "",
    actor_id: Any = "",
    target_id: str = "",
    sender_id: str = "",
    sender_name: str = "",
    chat_title: str = "",
    question: Any = "",
    reply: Any = "",
    tools_called: tuple[str, ...] | list[str] = (),
    blocked_tools: tuple[str, ...] | list[str] = (),
    denied: bool = False,
    status: str | None = None,
    reason: str = "",
    elapsed_ms: int = 0,
    sub_channel: str = "",
) -> bool:
    """Record a strictly sanitized structured audit row. Never raises on failure."""
    try:
        clean_channel = str(channel or "unknown").strip().lower()
        if clean_channel not in CHANNEL_LABELS:
            clean_sub = sub_channel or clean_channel
            clean_channel = "external_inbound"
        else:
            clean_sub = str(sub_channel or "").strip()

        clean_reason = sanitize_audit_text(reason, max_len=48)
        derived_status = status
        if not derived_status:
            if clean_reason == "kill_switch":
                derived_status = "blocked"
            elif clean_reason == "error":
                derived_status = "error"
            elif denied:
                derived_status = "denied"
            else:
                derived_status = "ok"

        safe_tools = [
            re.sub(r"[^A-Za-z0-9_.-]", "", sanitize_audit_text(t, max_len=64))[:64]
            for t in (tools_called or ())
            if str(t).strip()
        ][:20]
        safe_blocked = [
            re.sub(r"[^A-Za-z0-9_.-]", "", sanitize_audit_text(t, max_len=64))[:64]
            for t in (blocked_tools or ())
            if str(t).strip()
        ][:20]

        kind = _thread_channel(clean_channel, clean_sub)
        target = _object_id(target_id or (sender_id if kind == "wecom_dm" else "") or actor_id)
        key = f"{kind}:{target}" if target else None
        now = _shanghai_now()
        created_at = now.isoformat(timespec="seconds")
        biz_date = now.strftime("%Y-%m-%d")
        actor = mask_actor(sanitize_audit_text(clean_sub, max_len=48) or clean_channel, actor_id)
        q_summary = sanitize_audit_text(question, max_len=MAX_QUESTION_SUMMARY_CHARS)
        r_summary = sanitize_audit_text(reply, max_len=MAX_REPLY_SUMMARY_CHARS)
        safe_elapsed = max(0, int(elapsed_ms or 0))

        with _AUDIT_LOCK:
            with closing(_connect_audit()) as conn:
                conn.execute(
                    """
                    INSERT INTO agent_audit_log (
                        created_at, biz_date, channel, sub_channel, policy,
                        actor_masked, question_summary, tools_called_json,
                        blocked_tools_json, denied, status, reason,
                        elapsed_ms, reply_summary, thread_key, sender_id, sender_name,
                        chat_title, question, reply
                    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                    """,
                    (
                        created_at,
                        biz_date,
                        clean_channel,
                        sanitize_audit_text(clean_sub, max_len=48),
                        sanitize_audit_text(policy, max_len=48),
                        actor,
                        q_summary,
                        json.dumps(safe_tools, ensure_ascii=False),
                        json.dumps(safe_blocked, ensure_ascii=False),
                        1 if (denied or derived_status in ("denied", "blocked")) else 0,
                        sanitize_audit_text(derived_status, max_len=32),
                        clean_reason,
                        safe_elapsed,
                        r_summary,
                        key,
                        _object_id(sender_id),
                        sanitize_audit_text(sender_name, max_len=80),
                        sanitize_audit_text(chat_title, max_len=80),
                        sanitize_audit_text(question, max_len=None),
                        sanitize_audit_text(reply, max_len=None),
                    ),
                )
                count_row = conn.execute("SELECT COUNT(*) AS c FROM agent_audit_log").fetchone()
                total = int(count_row["c"]) if count_row else 0
                if total > MAX_AUDIT_ROWS:
                    conn.execute(
                        """
                        DELETE FROM agent_audit_log
                        WHERE id NOT IN (
                            SELECT id FROM agent_audit_log ORDER BY id DESC LIMIT ?
                        )
                        """,
                        (MAX_AUDIT_ROWS,),
                    )
                conn.commit()
        return True
    except Exception as exc:
        logger.warning(f"audit_log write degraded: {type(exc).__name__}")
        return False


def query_audit_logs(
    *,
    channel: str = "all",
    status: str = "all",
    limit: int = 50,
) -> dict[str, Any]:
    """Query sanitized audit logs with optional channel/status filters."""
    safe_limit = max(1, min(int(limit or 50), 200))
    clean_channel = str(channel or "all").strip().lower()
    clean_status = str(status or "all").strip().lower()

    where_clauses: list[str] = []
    params: list[Any] = []
    if clean_channel and clean_channel != "all":
        where_clauses.append("channel = ?")
        params.append(clean_channel)
    if clean_status == "denied":
        where_clauses.append("(denied = 1 OR status IN ('denied', 'blocked'))")
    elif clean_status in ("ok", "blocked", "error"):
        where_clauses.append("status = ?")
        params.append(clean_status)

    where_sql = f"WHERE {' AND '.join(where_clauses)}" if where_clauses else ""

    try:
        with closing(_connect_audit()) as conn:
            total_row = conn.execute(
                f"SELECT COUNT(*) AS c FROM agent_audit_log {where_sql}",
                params,
            ).fetchone()
            rows = conn.execute(
                f"""
                SELECT id, created_at, biz_date, channel, sub_channel, policy,
                       actor_masked, question_summary, tools_called_json,
                       blocked_tools_json, denied, status, reason,
                       elapsed_ms, reply_summary
                FROM agent_audit_log
                {where_sql}
                ORDER BY id DESC
                LIMIT ?
                """,
                [*params, safe_limit],
            ).fetchall()
    except Exception as exc:
        logger.warning(f"audit_log query failed: {type(exc).__name__}")
        return {"items": [], "total": 0, "limit": safe_limit}

    items: list[dict[str, Any]] = []
    for row in rows:
        ch = str(row["channel"] or "")
        items.append({
            "id": int(row["id"]),
            "created_at": str(row["created_at"] or ""),
            "biz_date": str(row["biz_date"] or ""),
            "channel": ch,
            "channel_label": CHANNEL_LABELS.get(ch, ch),
            "sub_channel": sanitize_audit_text(row["sub_channel"]),
            "policy": sanitize_audit_text(row["policy"]),
            "actor_masked": sanitize_audit_text(row["actor_masked"]),
            "question_summary": sanitize_audit_text(row["question_summary"]),
            "tools_called": _read_tools(row["tools_called_json"]),
            "blocked_tools": _read_tools(row["blocked_tools_json"]),
            "denied": bool(row["denied"]),
            "status": str(row["status"] or "ok"),
            "reason": sanitize_audit_text(row["reason"]),
            "elapsed_ms": int(row["elapsed_ms"] or 0),
            "reply_summary": sanitize_audit_text(row["reply_summary"]),
        })

    return {
        "items": items,
        "total": int(total_row["c"]) if total_row else len(items),
        "limit": safe_limit,
    }


def get_today_usage(biz_date: str | None = None) -> dict[str, Any]:
    """Compute real today usage statistics grouped by channel from SQLite audit log."""
    today = str(biz_date or _shanghai_now().strftime("%Y-%m-%d"))
    by_channel_map: dict[str, dict[str, Any]] = {
        ch: {
            "channel": ch,
            "label": label,
            "total_calls": 0,
            "denied_or_failed": 0,
            "blocked_count": 0,
            "error_count": 0,
            "avg_elapsed_ms": 0,
        }
        for ch, label in CHANNEL_LABELS.items()
    }

    total_calls = 0
    total_denied_or_failed = 0
    total_blocked = 0
    total_error = 0
    weighted_elapsed = 0

    try:
        with closing(_connect_audit()) as conn:
            rows = conn.execute(
                """
                SELECT
                    channel,
                    COUNT(*) AS total_calls,
                    SUM(CASE WHEN denied = 1 OR status IN ('denied', 'blocked', 'error') THEN 1 ELSE 0 END) AS denied_or_failed,
                    SUM(CASE WHEN status = 'blocked' THEN 1 ELSE 0 END) AS blocked_count,
                    SUM(CASE WHEN status = 'error' THEN 1 ELSE 0 END) AS error_count,
                    COALESCE(AVG(elapsed_ms), 0) AS avg_elapsed_ms,
                    COALESCE(SUM(elapsed_ms), 0) AS sum_elapsed_ms
                FROM agent_audit_log
                WHERE biz_date = ?
                GROUP BY channel
                """,
                (today,),
            ).fetchall()
        for row in rows:
            ch = str(row["channel"] or "external_inbound")
            if ch not in by_channel_map:
                by_channel_map[ch] = {
                    "channel": ch,
                    "label": CHANNEL_LABELS.get(ch, ch),
                    "total_calls": 0,
                    "denied_or_failed": 0,
                    "blocked_count": 0,
                    "error_count": 0,
                    "avg_elapsed_ms": 0,
                }
            c_total = int(row["total_calls"] or 0)
            c_df = int(row["denied_or_failed"] or 0)
            c_blk = int(row["blocked_count"] or 0)
            c_err = int(row["error_count"] or 0)
            c_avg = int(round(float(row["avg_elapsed_ms"] or 0)))
            by_channel_map[ch].update(
                total_calls=c_total,
                denied_or_failed=c_df,
                blocked_count=c_blk,
                error_count=c_err,
                avg_elapsed_ms=c_avg,
            )
            total_calls += c_total
            total_denied_or_failed += c_df
            total_blocked += c_blk
            total_error += c_err
            weighted_elapsed += int(row["sum_elapsed_ms"] or 0)
    except Exception as exc:
        logger.warning(f"usage query failed: {type(exc).__name__}")

    avg_elapsed_ms = int(round(weighted_elapsed / total_calls)) if total_calls > 0 else 0
    return {
        "today_date": today,
        "summary": {
            "total_calls": total_calls,
            "denied_or_failed": total_denied_or_failed,
            "blocked_count": total_blocked,
            "error_count": total_error,
            "avg_elapsed_ms": avg_elapsed_ms,
        },
        "by_channel": list(by_channel_map.values()),
    }


# ---------------------------------------------------------------------------
# Dynamic Runtime Introspection (Zero Hardcoded Static Tables)
# ---------------------------------------------------------------------------

def _get_skill_engine_skills(agent: Any = None) -> list[dict[str, Any]]:
    engine = getattr(agent, "engine", None)
    if engine is not None and hasattr(engine, "list_skills"):
        return engine.list_skills()
    from src.core.skill_engine import SkillEngine
    return SkillEngine().list_skills()


def get_capabilities_snapshot(agent: Any = None) -> dict[str, Any]:
    """Dynamically introspect ToolRegistry, SkillEngine, and channel_policy at runtime."""
    from src.core import channel_policy
    from src.core.tools import register_all_tools
    from src.core.tools.registry import ToolRegistry

    register_all_tools()
    core_tools = ToolRegistry.list_tool_metadata()
    core_by_name = {item["name"]: item for item in core_tools}

    # Dynamically collect policy keys & allowed sets directly from channel_policy.POLICIES
    raw_policies = channel_policy.POLICIES
    ordered_policy_keys = [k for k in POLICY_ORDER if k in raw_policies]
    for key in raw_policies:
        if key not in ordered_policy_keys:
            ordered_policy_keys.append(key)

    # Dynamically gather schema descriptions from get_policy_tool_schemas for all policies
    policy_tool_descriptions: dict[str, str] = {}
    restricted_tool_union: list[str] = []
    seen_restricted: set[str] = set()
    for policy_key in ordered_policy_keys:
        for schema in channel_policy.get_policy_tool_schemas(policy_key):
            fn = schema.get("function") if isinstance(schema, dict) else None
            if not isinstance(fn, dict):
                continue
            t_name = str(fn.get("name") or "").strip()
            t_desc = str(fn.get("description") or "").strip()
            if t_name and t_name not in policy_tool_descriptions and t_desc:
                policy_tool_descriptions[t_name] = t_desc
            if t_name and t_name not in seen_restricted:
                seen_restricted.add(t_name)
                restricted_tool_union.append(t_name)
        for t_name in sorted(raw_policies[policy_key]):
            if t_name not in seen_restricted:
                seen_restricted.add(t_name)
                restricted_tool_union.append(t_name)

    # Channel-only facades belong to the policy matrix, not the registry listing.
    for item in core_tools:
        name = item["name"]
        item["scope"] = "both" if name in seen_restricted else "core"
        item["restricted_policies"] = [p for p in ordered_policy_keys if name in raw_policies[p]]
    facade_count = len(seen_restricted - core_by_name.keys())

    # Dynamically compute write tools that are physically excluded from every restricted policy
    write_tools = [t["name"] for t in core_tools if t["access"] == "controlled_write"]
    total_tool_universe = len(core_tools) + facade_count

    policies_summary: list[dict[str, Any]] = []
    for policy_key in ordered_policy_keys:
        allowed_set = raw_policies[policy_key]
        meta = POLICY_META.get(policy_key, {"label": policy_key, "scope": "自定义受限策略"})
        policies_summary.append({
            "key": policy_key,
            "label": meta["label"],
            "scope": meta["scope"],
            "is_customer": channel_policy.is_customer_policy(policy_key),
            "allowed_tools": sorted(allowed_set),
            "allowed_count": len(allowed_set),
            "blocked_count": max(0, total_tool_universe - len(allowed_set)),
        })

    matrix_rows: list[dict[str, Any]] = []
    for t_name in restricted_tool_union:
        core_item = core_by_name.get(t_name)
        desc = (
            policy_tool_descriptions.get(t_name)
            or (core_item["description"] if core_item else "")
            or t_name
        )
        # Keep concise single-sentence description for matrix scanning
        short_desc = desc.split("。", 1)[0] + ("。" if "。" in desc else "")
        matrix_rows.append({
            "tool": t_name,
            "description": short_desc[:90],
            "access": "readonly",
            "allowed_by": {p: (t_name in raw_policies[p]) for p in ordered_policy_keys},
        })

    skills = _get_skill_engine_skills(agent)

    # Knowledge boundaries (without exposing sensitive absolute filesystem paths)
    wiki_configured = bool(os.getenv("SJWIKI_DIR", "").strip())
    wiki_readable = False
    try:
        from src.knowledge.sjwiki import read_wiki_index
        idx = read_wiki_index()
        wiki_readable = bool(isinstance(idx, dict) and idx.get("ok"))
    except Exception:
        wiki_readable = False

    return {
        "tools": core_tools,
        "tool_stats": {
            "total": len(core_tools),
            "readonly": sum(1 for t in core_tools if t["access"] == "readonly"),
            "controlled_write": sum(1 for t in core_tools if t["access"] == "controlled_write"),
            "core_registered": len(core_tools),
            "channel_facade": facade_count,
        },
        "skills": skills,
        "skill_stats": {
            "total": len(skills),
            "readonly": sum(1 for s in skills if s["access"] == "readonly"),
            "controlled_write": sum(1 for s in skills if s["access"] == "controlled_write"),
        },
        "policy_matrix": {
            "policies": policies_summary,
            "rows": matrix_rows,
            "write_tools_blocked": {
                "count": len(write_tools),
                "sample": write_tools[:8],
                "allowed_by": {p: False for p in ordered_policy_keys},
            },
        },
        "knowledge_boundaries": {
            "internal_wiki_configured": wiki_configured,
            "internal_wiki_readable": wiki_readable,
            "internal_policies": [
                p for p in ordered_policy_keys if "read_wiki_doc" in raw_policies[p]
            ],
            "public_only_policies": [
                p for p in ordered_policy_keys if channel_policy.is_customer_policy(p)
            ],
        },
    }


def get_channels_overview(agent: Any = None) -> dict[str, Any]:
    """Assemble live runtime status of all channels, kill switches, and today's usage."""
    from src.channels.http_api import mcp as mcp_module
    from src.core import channel_policy

    controls = get_channel_controls()
    control_map = {c["channel"]: c for c in controls}
    usage = get_today_usage()

    # 1. WeCom official bot (prefer zero-secret heartbeat file from standalone sjagent-wecom.service)
    wecom_hb = read_wecom_status()
    wecom_bot_id_set = bool(os.getenv("WECOM_BOT_ID", "").strip())
    wecom_secret_info = secret_status("WECOM_BOT_SECRET", min_length=8)
    wecom_env_configured = wecom_bot_id_set and wecom_secret_info["configured"]
    wecom_dm_all = os.getenv("WECOM_ALLOW_INTERNAL_DM", "0").strip() == "1"
    wecom_allowlist = [
        item.strip()
        for item in os.getenv("WECOM_ALLOWED_USER_IDS", "").split(",")
        if item.strip()
    ]
    if wecom_allowlist:
        wecom_dm_mode = f"仅白名单成员（{len(wecom_allowlist)} 人）"
        wecom_dm_enabled = True
    elif wecom_dm_all:
        wecom_dm_mode = "已开启（企微可见范围内部成员）"
        wecom_dm_enabled = True
    else:
        wecom_dm_mode = "已关闭"
        wecom_dm_enabled = False

    wecom_groups_info: dict[str, Any] = {
        "authorized_count": 0,
        "registered_count": 0,
        "source": "env",
    }
    try:
        from src.channels.wecom.groups import configured as env_wecom_groups, groups as query_wecom_groups
        try:
            g_data = query_wecom_groups("list")
            wecom_groups_info = {
                "authorized_count": len(g_data.get("allowed") or []),
                "registered_count": len(g_data.get("registered") or []),
                "source": "db",
            }
        except Exception:
            env_ids = env_wecom_groups()
            wecom_groups_info = {
                "authorized_count": len(env_ids),
                "registered_count": len(env_ids),
                "source": "env",
            }
    except Exception:
        pass

    wecom_paused = control_map["wecom"]["paused"]
    wecom_heartbeat_state = "none"
    wecom_heartbeat_updated_at = ""
    wecom_heartbeat_age_seconds: int | None = None
    wecom_ws_connected = False
    wecom_secret_mask = wecom_secret_info["mask"]
    wecom_configured = wecom_env_configured

    if wecom_hb is not None:
        wecom_heartbeat_updated_at = str(wecom_hb.get("updated_at") or "")
        wecom_heartbeat_age_seconds = wecom_hb.get("age_seconds")
        wecom_ws_connected = bool(wecom_hb.get("ws_connected", False))
        hb_configured = bool(wecom_hb.get("secret_configured", False))
        wecom_configured = hb_configured or wecom_env_configured
        if hb_configured:
            wecom_secret_mask = "独立进程已配置（主进程隔离）"
        wecom_dm_enabled = bool(wecom_hb.get("allow_internal_dm", False))
        wecom_dm_mode = str(wecom_hb.get("dm_mode") or ("已开启（企微内部成员）" if wecom_dm_enabled else "已关闭"))
        wecom_groups_info = {
            "authorized_count": int(wecom_hb.get("authorized_groups_count") or 0),
            "registered_count": max(
                int(wecom_hb.get("registered_groups_count") or 0),
                int(wecom_hb.get("authorized_groups_count") or 0),
            ),
            "source": "heartbeat",
        }
        if wecom_hb.get("stale"):
            wecom_heartbeat_state = "timeout"
            wecom_status = "paused" if wecom_paused else "heartbeat_timeout"
        elif wecom_ws_connected:
            wecom_heartbeat_state = "fresh"
            wecom_status = "paused" if wecom_paused else "online"
        else:
            wecom_heartbeat_state = "disconnected"
            wecom_status = "paused" if wecom_paused else "offline"
    else:
        wecom_status = "paused" if wecom_paused else ("online" if wecom_configured else "unconfigured")

    # 2. B-machine desktop & external inbound gateway
    read_token_info = secret_status("SJAGENT_AGENT_READ_TOKEN", min_length=8)
    ext_paused = control_map["external_inbound"]["paused"]
    ext_policies = [
        p for p in ("external_admin", "external_customer", "qianniu_cs")
        if p in channel_policy.POLICIES
    ]

    # 3. Website dialog (Workbench)
    skills = _get_skill_engine_skills(agent)
    web_ready = agent is not None

    # 4. Remote MCP thin channel
    mcp_enabled_env = os.getenv("POLARIS_MCP_ENABLED", "").strip().lower() in ("1", "true")
    mcp_token_info = secret_status("POLARIS_MCP_TOKEN", min_length=32)
    mcp_paused = control_map["mcp"]["paused"]
    if mcp_paused:
        mcp_status = "paused"
    elif mcp_enabled_env and mcp_token_info["valid"]:
        mcp_status = "online"
    elif mcp_enabled_env:
        mcp_status = "misconfigured"
    else:
        mcp_status = "disabled"

    mcp_tools = [
        {"name": name, "description": desc}
        for name, desc in mcp_module.TOOLS.items()
    ]

    channels = [
        {
            "key": "wecom",
            "name": "企微官方机器人",
            "status": wecom_status,
            "paused": wecom_paused,
            "policy": channel_policy.INTERNAL,
            "policy_label": POLICY_META[channel_policy.INTERNAL]["label"],
            "meta": {
                "bot_configured": wecom_configured,
                "secret_mask": wecom_secret_mask,
                "authorized_groups": wecom_groups_info["authorized_count"],
                "registered_groups": wecom_groups_info["registered_count"],
                "dm_enabled": wecom_dm_enabled,
                "dm_mode": wecom_dm_mode,
                "ws_connected": wecom_ws_connected,
                "heartbeat_state": wecom_heartbeat_state,
                "heartbeat_updated_at": wecom_heartbeat_updated_at,
                "heartbeat_age_seconds": wecom_heartbeat_age_seconds,
                "status_source": wecom_groups_info["source"],
            },
        },
        {
            "key": "external_inbound",
            "name": "智能体客户端",
            "status": "paused" if ext_paused else ("online" if read_token_info["configured"] else "standby"),
            "paused": ext_paused,
            "policy": " / ".join(ext_policies),
            "policy_label": "外部只读 / 千牛公开",
            "meta": {
                "inbound_endpoint": "/api/channel/inbound",
                "token_configured": read_token_info["configured"],
                "token_mask": read_token_info["mask"],
                "policies": ext_policies,
            },
        },
        {
            "key": "web_chat",
            "name": "网站对话框",
            "status": "paused" if control_map["web_chat"]["paused"] else ("online" if web_ready else "standby"),
            "paused": control_map["web_chat"]["paused"],
            "policy": channel_policy.WEB_ADMIN,
            "policy_label": "统一新大脑（多轮工具调用 + 受控写确认）",
            "meta": {
                "endpoint": "/api/agent/chat",
                "stream_endpoint": "/api/agent/chat/stream",
                "engine": "ChannelAgent",
                "engine_label": "ChannelAgent（统一多轮 Tool-Calling 主脑）",
                "tool_count": len(channel_policy.WEB_ADMIN_TOOLS),
                "skill_count": len(skills),
                "agent_ready": web_ready,
            },
        },
        {
            "key": "mcp",
            "name": "远程 MCP 通道（小爱 / 外部 AI）",
            "status": mcp_status,
            "paused": mcp_paused,
            "policy": channel_policy.MCP,
            "policy_label": POLICY_META[channel_policy.MCP]["label"],
            "meta": {
                "enabled_env": mcp_enabled_env,
                "endpoint": "/mcp",
                "protocol_version": mcp_module.VERSIONS[0],
                "token_configured": mcp_token_info["configured"],
                "token_valid": mcp_token_info["valid"],
                "token_mask": mcp_token_info["mask"],
                "tool_count": len(mcp_tools),
                "tools": mcp_tools,
            },
        },
    ]

    return {
        "channels": channels,
        "controls": controls,
        "usage": usage,
        "server_time": _shanghai_now().isoformat(timespec="seconds"),
    }


def wecom_staff_aliases() -> dict[str, str]:
    """Only direct-message keys identify individuals. Never use group aliases."""
    with closing(_connect_audit()) as conn:
        return {key.partition(":")[2]: alias for key, alias in _aliases(conn).items()
                if key.startswith("wecom_dm:")}


def wecom_staff_names() -> list[str]:
    """Names already observed on authenticated direct-message threads."""
    with closing(_connect_audit()) as conn:
        return [row[0] for row in conn.execute(
            "SELECT DISTINCT sender_name FROM agent_audit_log "
            "WHERE channel='wecom' AND sub_channel='wecom_dm' AND sender_name<>''"
        )]
