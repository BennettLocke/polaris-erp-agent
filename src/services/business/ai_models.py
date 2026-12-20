"""Admin-managed design assistant connections, separate from the ERP's active LLM."""

import os
import re
from datetime import datetime, timedelta
from pathlib import Path

import requests
from cryptography.fernet import Fernet, InvalidToken

PROVIDERS = {"ark": ("vision",), "mediakit": ("ocr", "upscale")}
SAMPLE_URL = (
    "https://asset.ark-doc-resources.cn/images/advanced-usage/planet_comparison.png"
)
ARK_URL = "https://ark.cn-beijing.volces.com/api/v3/responses"
MEDIA_URLS = {
    "ocr": "https://mediakit.cn-beijing.volces.com/api/v1/tools-sync/image-ocr",
    "upscale": "https://mediakit.cn-beijing.volces.com/api/v1/tools-sync/enhance-image",
}
MESSAGES = {
    "passed": "测试通过",
    "auth": "密钥无效或没有服务权限，请核对所属平台及开通状态",
    "input": "服务拒绝请求，请核对模型 ID、图像能力及服务开通状态",
    "quota": "服务限流或余额不足，请检查控制台",
    "timeout": "请求超时，结果待核对，请先查看控制台用量",
    "network": "连接服务失败，请稍后再试",
    "response": "未获取到有效结果，请检查控制台任务记录",
    "upstream": "服务暂不可用，请稍后再试",
    "running": "正在测试",
    "unknown": "未收到测试结果，请先核对用量",
    "saved": "已保存",
    "cleared": "已清除",
}


class Conflict(ValueError):
    pass


class KeyUnavailable(RuntimeError):
    pass


def _vault():
    try:
        path = Path(
            os.environ.get("SJAGENT_AI_MASTER_KEY_FILE") or "/etc/sjagent/ai-models.key"
        )
        return Fernet(path.read_bytes().strip())
    except (OSError, ValueError) as exc:
        raise KeyUnavailable("服务端密钥保护未就绪，请联系管理员") from exc


def _open(row):
    try:
        value = _vault().decrypt(row["encrypted_key"]).decode("ascii")
    except (InvalidToken, UnicodeError) as exc:
        raise KeyUnavailable("凭证无法解密，请先核对服务器主密钥") from exc
    prefix = row["provider"] + ":"
    if not value.startswith(prefix):
        raise KeyUnavailable("凭证归属错误，请重新配置")
    return value[len(prefix) :]


def _row(cur, provider, revision):
    if provider not in PROVIDERS:
        raise ValueError("不支持的服务")
    cur.execute(
        "SELECT * FROM ai_model_connection WHERE provider=%s FOR UPDATE", (provider,)
    )
    row = cur.fetchone()
    if not row:
        raise KeyUnavailable("模型配置尚未初始化")
    if type(revision) is not int or revision != row["revision"]:
        raise Conflict("配置已变化，请刷新后再操作")
    return row


def _event(cur, actor, provider, revision, operation, outcome):
    cur.execute(
        """INSERT INTO ai_model_event
        (provider,revision,operation,outcome,actor_id,actor_name,created_at)
        VALUES (%s,%s,%s,%s,%s,%s,%s)""",
        (
            provider,
            revision,
            operation,
            outcome,
            actor["id"],
            actor["name"][:160],
            datetime.now(),
        ),
    )
    return cur.lastrowid


def _latest(cur, provider, revision, operation):
    cur.execute(
        """SELECT outcome,created_at FROM ai_model_event
           WHERE provider=%s AND revision=%s AND operation=%s ORDER BY id DESC LIMIT 1""",
        (provider, revision, operation),
    )
    row = cur.fetchone()
    if (
        row
        and row["outcome"] == "running"
        and row["created_at"] < datetime.now() - timedelta(seconds=90)
    ):
        row["outcome"] = "unknown"
    return row


def _public_event(event):
    return {
        **event,
        "created_at": str(event["created_at"]).split(".")[0],
        "message": MESSAGES[event["outcome"]],
    }


def snapshot(db):
    with db.transaction() as cur:
        cur.execute("""SELECT provider,revision,model_id,updated_at,encrypted_key IS NOT NULL AS configured
                     FROM ai_model_connection""")
        connections = {}
        for row in cur.fetchall():
            name = row["provider"]
            if name not in PROVIDERS:
                continue
            tests = {}
            for tool in PROVIDERS[name]:
                latest = _latest(cur, name, row["revision"], tool)
                if latest:
                    tests[tool] = _public_event(latest)
            connections[name] = {
                "model_id": row["model_id"],
                "revision": row["revision"],
                "configured": bool(row["configured"]),
                "tests": tests,
                "updated_at": str(row["updated_at"] or "").split(".")[0],
            }
        if connections.keys() != PROVIDERS.keys():
            raise KeyUnavailable("模型配置尚未初始化")
        cur.execute("""SELECT provider,operation,outcome,actor_name,created_at
                     FROM ai_model_event ORDER BY id DESC LIMIT 10""")
        events = cur.fetchall()
    for event in events:
        if event["outcome"] == "running" and event[
            "created_at"
        ] < datetime.now() - timedelta(seconds=90):
            event["outcome"] = "unknown"
    return {"connections": connections, "events": [_public_event(e) for e in events]}


def configure(db, provider, body, actor):
    with db.transaction() as cur:
        row = _row(cur, provider, body.get("revision"))
        action = body.get("action")
        encrypted = row["encrypted_key"]
        if action == "clear" and body.get("confirm_clear") is True:
            if not encrypted:
                raise ValueError("尚未配置密钥")
            encrypted = None
            model = row["model_id"]
            outcome = "cleared"
        elif action == "save":
            model = body.get("model_id", row["model_id"])
            if not isinstance(model, str) or (
                model
                and (
                    provider != "ark"
                    or not re.fullmatch(r"(?:doubao-|ep-)[a-zA-Z0-9._-]{1,120}", model)
                )
            ):
                raise ValueError(
                    "请填写以 doubao- 或 ep- 开头的视觉模型 ID 或接入点 ID"
                )
            key = body.get("api_key", "")
            if not isinstance(key, str) or (
                key and not re.fullmatch(r"[!-~]{8,1024}", key)
            ):
                raise ValueError("请检查密钥长度及是否包含空格")
            if key:
                encrypted = _vault().encrypt((provider + ":" + key).encode("ascii"))
            elif model == row["model_id"]:
                raise ValueError("没有需要保存的修改")
            if provider == "ark" and encrypted and not model:
                raise ValueError("请填写已开通的视觉模型 ID 或接入点 ID")
            outcome = "saved"
        else:
            raise ValueError("请选择保存或明确确认清除密钥")
        cur.execute(
            """UPDATE ai_model_connection SET encrypted_key=%s,model_id=%s,
                      updated_by=%s,updated_at=%s,revision=revision+1 WHERE provider=%s""",
            (encrypted, model, actor["id"], datetime.now(), provider),
        )
        _event(cur, actor, provider, row["revision"] + 1, action, outcome)


def _probe(tool, model, key):
    # Never forward credentials to a configurable host or follow redirects.
    if tool == "vision":
        url = ARK_URL
        body = {
            "model": model,
            "input": [
                {
                    "role": "user",
                    "content": [
                        {"type": "input_image", "image_url": SAMPLE_URL},
                        {
                            "type": "input_text",
                            "text": "用一句话描述这张图片，最多20字。",
                        },
                    ],
                }
            ],
            "max_output_tokens": 512,
        }
    else:
        url = MEDIA_URLS[tool]
        body = {"image_url": SAMPLE_URL}
        if tool == "upscale":
            body["multiple"] = 2
    try:
        r = requests.post(
            url,
            json=body,
            headers={"Authorization": "Bearer " + key},
            timeout=(5, 35),
            allow_redirects=False,
        )
        if r.status_code != 200:
            return {
                400: "input",
                401: "auth",
                402: "quota",
                403: "auth",
                404: "input",
                422: "input",
                429: "quota",
            }.get(r.status_code, "upstream")
        data = r.json()
    except requests.Timeout:
        return "timeout"
    except ValueError:
        return "response"
    except requests.RequestException:
        return "network"
    if not isinstance(data, dict):
        return "response"
    if tool == "vision":
        messages = data.get("output")
        ok = (
            data.get("status") == "completed"
            and isinstance(messages, list)
            and any(
                isinstance(chunk, dict)
                and chunk.get("type") == "output_text"
                and isinstance(chunk.get("text"), str)
                and chunk["text"].strip()
                for msg in messages
                if isinstance(msg, dict) and isinstance(msg.get("content"), list)
                for chunk in msg["content"]
            )
        )
    else:
        result = data.get("result")
        if data.get("success") is not True or not isinstance(result, dict):
            return "response"
        if tool == "ocr":
            blocks = result.get("ocr_result")
            ok = isinstance(blocks, list) and any(
                isinstance(b, dict)
                and isinstance(b.get("content"), str)
                and b["content"].strip()
                for b in blocks
            )
        else:
            ok = isinstance(result.get("image_url"), str) and result[
                "image_url"
            ].startswith("https://")
    return "passed" if ok else "response"


def probe(db, provider, body, actor):
    tool = body.get("tool")
    if tool not in PROVIDERS.get(provider, ()) or body.get("confirm_cost") is not True:
        raise ValueError("请先确认测试用途及可能产生的费用")
    with db.transaction() as cur:
        row = _row(cur, provider, body.get("revision"))
        if not row["encrypted_key"] or (provider == "ark" and not row["model_id"]):
            raise ValueError("请先完成配置")
        last = _latest(cur, provider, row["revision"], tool)
        if last and last["outcome"] == "running":
            raise Conflict("该服务正在测试，请稍后刷新")
        key = _open(row)
        event_id = _event(cur, actor, provider, row["revision"], tool, "running")
    # Commit the in-flight marker before calling the vendor; do not hold the SQL lock.
    outcome = _probe(tool, row["model_id"], key)
    with db.transaction() as cur:
        cur.execute(
            "UPDATE ai_model_event SET outcome=%s WHERE id=%s AND outcome='running'",
            (outcome, event_id),
        )
    return {"outcome": outcome, "message": MESSAGES[outcome]}
