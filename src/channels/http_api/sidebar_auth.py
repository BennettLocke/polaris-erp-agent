"""WeCom sidebar only. No bot credentials, ERP cookies or miniapp sessions."""

import hashlib
import json
import os
import secrets
import sqlite3
import time
from contextlib import closing, contextmanager
from pathlib import Path
from urllib.parse import urlencode, urlsplit

import requests


class Unavailable(Exception):
    pass


def config():
    corp = os.getenv("WECOM_CORP_ID")
    agent = os.getenv("WECOM_SIDEBAR_AGENT_ID", "1000032")
    secret = os.getenv("WECOM_SIDEBAR_SECRET")
    if not corp or not secret or not agent.isdigit():
        raise Unavailable
    return corp, agent, secret


def hosts():
    return [
        host.strip() for host in os.getenv("WECOM_SIDEBAR_HOSTS", "ai.513sjbz.com").split(",") if host.strip()
    ]


def origin():
    return "https://" + hosts()[0]


def authorize_url(state):
    corp, agent, _ = config()
    params = {
        "appid": corp,
        "agentid": agent,
        "response_type": "code",
        "scope": "snsapi_base",
        "redirect_uri": origin() + "/wecom-sidebar/oauth/callback",
        "state": state,
    }
    return "https://open.weixin.qq.com/connect/oauth2/authorize?" + urlencode(params) + "#wechat_redirect"


def digest(value):
    return hashlib.sha256(value.encode()).hexdigest()


@contextmanager
def locked(name):
    root = Path(os.getenv("WECOM_SIDEBAR_STATE_DIR", "data/sessions/wecom-sidebar"))
    root.mkdir(mode=0o700, parents=True, exist_ok=True)
    with closing(sqlite3.connect(root / (name + ".sqlite3"), timeout=12)) as db, db:
        db.execute("BEGIN IMMEDIATE")
        db.execute("CREATE TABLE IF NOT EXISTS cache (k TEXT PRIMARY KEY, value TEXT, until INTEGER)")
        db.execute("CREATE INDEX IF NOT EXISTS expiry ON cache(until)")
        db.execute("DELETE FROM cache WHERE until<=?", (int(time.time()),))
        yield db


def read(db, key):
    row = db.execute("SELECT value FROM cache WHERE k=?", (key,)).fetchone()
    return json.loads(row[0]) if row else None


def save(db, key, data, ttl):
    db.execute("INSERT OR REPLACE INTO cache VALUES(?,?,?)", (key, json.dumps(data), int(time.time()) + ttl))


def remember(kind, data, ttl):
    token = secrets.token_urlsafe(32)
    with locked("browser") as db:
        save(db, kind + digest(token), data, ttl)
    return token


def lookup(kind, token, consume=False):
    if not isinstance(token, str) or len(token) != 43:
        return None
    key = kind + digest(token)
    with locked("browser") as db:
        data = read(db, key)
        if consume:
            db.execute("DELETE FROM cache WHERE k=?", (key,))
        return data


def limited(ip):
    key = digest(ip or "unknown") + str(int(time.time()) // 60)
    with locked("limits") as db:
        count = read(db, key) or 0
        save(db, key, count + 1, 65)
    return count >= 60


def _request(path, params, body=None):
    try:
        response = requests.request(
            "GET" if body is None else "POST",
            "https://qyapi.weixin.qq.com/cgi-bin/" + path,
            params=params,
            json=body,
            timeout=(2, 4),
            allow_redirects=False,
        )
        response.raise_for_status()
        result = response.json()
        if isinstance(result, dict):
            return result
    except (requests.RequestException, ValueError):
        pass
    # Never propagate requests exceptions containing credentials or OAuth codes.
    raise Unavailable


def cached(kind, stale=None):
    corp, agent, secret = config()
    key = json.dumps([corp, agent, kind])
    # Separate files allow a ticket refresh to acquire the token lock.
    with locked(kind) as db:
        value = read(db, key)
        if value and value != stale:
            return value
        if kind == "token":
            data = _request("gettoken", {"corpid": corp, "corpsecret": secret})
        elif kind == "corp":
            data = call("get_jsapi_ticket")
        else:
            data = call("ticket/get", {"type": "agent_config"})
        value = data.get("access_token" if kind == "token" else "ticket")
        if not value or data.get("errcode") or not isinstance(data.get("expires_in"), int):
            raise Unavailable
        save(db, key, value, int(data["expires_in"]) - 300)
        return value


def call(path, params=None, body=None):
    token = cached("token")
    for attempt in range(2):
        result = _request(path, dict(params or {}, access_token=token), body)
        if not result.get("errcode"):
            return result
        if attempt == 0 and result["errcode"] in (40014, 42001, 40001):
            token = cached("token", token)
        else:
            raise Unavailable


def signatures(url, retry=False):
    if not isinstance(url, str) or len(url) > 4096 or any(ord(c) <= 32 or c == "\\" for c in url):
        raise ValueError
    url = url.split("#", 1)[0]
    parsed = urlsplit(url)
    if (
        parsed.scheme != "https"
        or parsed.netloc not in hosts()
        or parsed.path not in ("/wecom-sidebar", "/wecom-sidebar/")
    ):
        raise ValueError
    corp, agent, _ = config()
    result = {"corpId": corp, "agentId": agent}
    for kind in ("corp", "agent"):
        ticket = cached(kind)
        if retry:
            ticket = cached(kind, ticket)
        nonce, now = secrets.token_hex(16), int(time.time())
        raw = f"jsapi_ticket={ticket}&noncestr={nonce}&timestamp={now}&url={url}"
        result[kind] = {
            "nonceStr": nonce,
            "timestamp": now,
            "signature": hashlib.sha1(raw.encode()).hexdigest(),
        }
    return result


def suggestion(uid, body):
    try:
        if body.get("chatId"):
            group = call("externalcontact/groupchat/get", body={"chat_id": body["chatId"]})["group_chat"]
            if any(m.get("type") == 1 and m.get("userid") == uid for m in group["member_list"]):
                return group.get("name") or ""
        elif body.get("externalUserId"):
            data = call("externalcontact/get", {"external_userid": body["externalUserId"]})
            for follow in data["follow_user"]:
                if follow.get("userid") == uid:
                    return follow.get("remark") or ""
    except (Unavailable, KeyError, TypeError, AttributeError):
        pass
    return ""
