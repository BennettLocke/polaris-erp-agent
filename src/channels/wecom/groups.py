"""One locked JSON row shared by web workers and the single WS process."""

import json
import os
import re

from src.engine.native_db import get_native_db_client

KEY = "wecom_groups_v1"


def valid(chat):
    return isinstance(chat, str) and bool(
        re.fullmatch(r"[\w.@+=/-]{1,160}", chat, re.ASCII)
    )


def configured():
    ids = {
        s.strip()
        for s in os.getenv("WECOM_ALLOWED_CHAT_IDS", "").split(",")
        if s.strip()
    }
    if not all(map(valid, ids)):
        raise ValueError("Invalid WECOM_ALLOWED_CHAT_IDS")
    return ids


def apply(state, action, chat, chat_title=""):
    env = configured()
    registered = set(state.get("registered", []))
    added = set(state.get("added", []))
    removed = set(state.get("removed", []))
    if action != "list" and not valid(chat):
        raise ValueError("无效群 ID")
    external = set(state.get("external", []))
    if action == "external":
        external.add(chat)
        state["external"] = sorted(external)
    elif action in {"event", "mention"}:
        registered.add(chat)
        if chat_title:
            state["titles"] = {**state.get("titles", {}), chat: chat_title}
        if (
            action == "mention"
            and not env
            and not added
            and not removed
            and os.getenv("WECOM_AUTO_LOCK_FIRST_GROUP", "0") == "1"
        ):
            added.add(chat)
    elif action == "allow":
        added.add(chat)
        removed.discard(chat)
    elif action == "remove":
        added.discard(chat)
        removed.add(chat)
    elif action not in {"list", "check"}:
        raise ValueError("无效操作")
    allowed = (env | added) - removed - external
    if action not in {"list", "check"}:
        state.update(
            registered=sorted(registered), added=sorted(added), removed=sorted(removed)
        )
    return {
        "registered": sorted(registered),
        "allowed": sorted(allowed),
        "authorized": chat in allowed,
        "is_external": chat in external,
        "chat_title": state.get("titles", {}).get(chat, ""),
    }


def groups(action="list", chat=None, operator=None, *, chat_title=""):
    db = get_native_db_client()
    if action in {"list", "check"}:
        rows = db.query(
            "SELECT setting_value FROM system_setting WHERE setting_key=%s", (KEY,)
        )
        return apply(json.loads(rows[0]["setting_value"]) if rows else {}, action, chat)
    with db.transaction() as cur:
        cur.execute(
            """INSERT INTO system_setting(setting_key,setting_value,created_at,updated_at)
                    VALUES (%s,'{}',NOW(),NOW())
                    ON DUPLICATE KEY UPDATE setting_key=setting_key""",
            (KEY,),
        )
        cur.execute(
            "SELECT setting_value FROM system_setting WHERE setting_key=%s FOR UPDATE",
            (KEY,),
        )
        state = json.loads(cur.fetchone()["setting_value"])
        before = state.copy()
        result = apply(state, action, chat, chat_title)
        if before != state:
            cur.execute(
                """UPDATE system_setting SET setting_value=%s,updated_at=NOW(),
                        updated_by_user_id=%s WHERE setting_key=%s""",
                (json.dumps(state), operator, KEY),
            )
        return result
