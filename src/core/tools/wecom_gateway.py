"""WeCom CLI gateway. No QR bootstrap, token files, or bot WebSocket operations."""
import hashlib
import json
import os
import secrets
import time

import httpx

BASE = "https://qyapi.weixin.qq.com"
EXPIRED = "企微待办授权已到期，请在企微智能机器人权限页重新勾选确认后重试，切勿重建机器人。"
_status = {"state": "unknown"}


def authorization_status():
    """Last observation in this process. Never makes a network request."""
    return _status.copy()


class Unavailable(Exception):
    pass


def _check(code):
    if str(code) in {"850003", "853004"}:
        _status.update(state="expired", code=str(code), checked_at=int(time.time()))
        raise Unavailable(EXPIRED)
    if code not in (None, 0, "0"):
        raise Unavailable("企微接口拒绝请求，请核对原机器人的待办和通讯录权限。")


class Gateway:
    def __init__(self):
        self.token = None
        self.end = time.monotonic() + 12

    def _post(self, path, data):
        remaining = self.end - time.monotonic()
        if remaining <= 0:
            raise TimeoutError
        headers = {"Authorization": f"Bearer {self.token}"} if self.token else {}
        response = httpx.post(BASE + path, json=data, headers=headers,
                              timeout=min(remaining, 4), trust_env=False)
        body = response.json()
        _check(body.get("errcode"))
        response.raise_for_status()
        return body

    def call(self, path, data):
        if not self.token:
            bot = os.getenv("WECOM_BOT_ID", "").strip()
            secret = os.getenv("WECOM_BOT_SECRET", "").strip()
            if not bot or not secret:
                raise Unavailable("未配置企微机器人凭证，请联系管理员。")
            now = int(time.time())
            nonce = f"cli_{int(time.time()*1000)}_{secrets.token_hex(4)}"
            signature = hashlib.sha256(f"{secret}{bot}{now}{nonce}".encode()).hexdigest()
            auth = self._post("/cgi-bin/aibot/cli/get_cli_config", {
                "bot_id": bot, "time": now, "nonce": nonce, "signature": signature, "bind_source": 1,
            })
            self.token = auth["token"]
            if not self.token:
                raise Unavailable("企微机器人鉴权失败，请核对原机器人配置。")
        outer = self._post("/cli/" + path, {"payload": json.dumps(data, ensure_ascii=False)})
        inner = json.loads(outer["results_json"])
        _check((inner.get("error") or {}).get("code"))
        result = json.loads(inner["result"])
        _check(result.get("errcode"))
        for item in result.get("items", []):
            _check(item.get("errcode"))
        if path.startswith("todo/"):
            _status.update(state="authorized", code="0", checked_at=int(time.time()))
        return result
