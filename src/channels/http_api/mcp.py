"""Finite Streamable HTTP responses for synchronous Flask/Gunicorn workers."""

import hashlib
import hmac
import json
import logging
import os
import re
import secrets
import time

from flask import Response, jsonify, request

from src.core.agent_console import audit_channel_errors, is_channel_paused, record_audit_event
from src.core.channel_policy import MCP
from src.core.session import SessionManager, session_operation_lock
from src.utils import get_logger, redact_credentials

logger = get_logger("sjagent.mcp")
VERSIONS = ("2025-11-25", "2025-06-18", "2025-03-26")
TOOLS = {
    "query_inventory": "查库存、还剩多少、有多少现货，礼盒、泡袋、茶盒，百鑫仓库或店里；保留语音原文。",
    "query_orders_and_shipping": "查销货单、进货单、最近礼盒进货入库、待发货、未打单、快递发货状态、UV、丝印或包茶加工进度。",
    "query_customer_and_designs": "查脱敏客户基本信息、历史订单概要、设计单版本与分享稿记录。",
    "ask_polaris": "问北极星，查肆计包装业务规则、留边、泡袋、加工服务、标准售价及其他综合只读问题。",
}
INPUT = {
    "type": "object",
    "properties": {"query": {"type": "string", "minLength": 1, "maxLength": 2000, "description": "完整问题原文"}},
    "required": ["query"],
    "additionalProperties": False,
}


def _access_filter(record):
    # Werkzeug logs the raw request line after the Flask request context exits.
    message = record.getMessage()
    masked = redact_credentials(re.sub(r"(/mcp)\?\S+", r"\1?[redacted]", message))
    if masked != message:
        record.msg = masked
        record.args = ()
    return True


def _error(status, code, message, rpc_id=None):
    return jsonify(jsonrpc="2.0", id=rpc_id, error={"code": code, "message": message}), status


def _result(rpc_id, result):
    payload = {"jsonrpc": "2.0", "id": rpc_id, "result": result}
    if request.accept_mimetypes.best_match(["application/json", "text/event-stream"]) == "text/event-stream":
        data = json.dumps(payload, ensure_ascii=False)
        return Response(f"event: message\ndata: {data}\n\n", mimetype="text/event-stream")
    return jsonify(payload)


def _call(agent, sid, owner, params, rpc_id):
    name, args = params.get("name"), params.get("arguments")
    if not isinstance(name, str) or name not in TOOLS or not isinstance(args, dict) or set(args) != {"query"}:
        return _error(200, -32602, "Invalid tool or arguments", rpc_id)
    query = args["query"]
    if not isinstance(query, str) or not query.strip() or len(query) > 2000:
        return _error(200, -32602, "Invalid query", rpc_id)
    event = dict(channel="mcp", sub_channel=name, policy=MCP, actor_id=f"{owner}:{sid}", question=query.strip())
    if agent is None:
        record_audit_event(**event, reason="error")
        return _error(503, -32603, "Service unavailable", rpc_id)
    start = time.monotonic()
    with audit_channel_errors(start, **event):
        result = agent.run_channel(redact_credentials(query.strip()), session_id=sid, user_id=owner, channel_policy=MCP)
    elapsed_ms = int((time.monotonic() - start) * 1000)
    logger.info(
        f"channel=mcp user={owner} tool={name} denied={result.denied} "
        f"reads={len(result.tools_called)} blocked={len(result.blocked_tools)} "
        f"elapsed_ms={elapsed_ms}"
    )
    record_audit_event(
        **event,
        reply=result.reply,
        tools_called=result.tools_called,
        blocked_tools=result.blocked_tools,
        denied=result.denied,
        reason=result.reason,
        elapsed_ms=elapsed_ms,
    )
    return _result(rpc_id, {"content": [{"type": "text", "text": redact_credentials(result.reply)}],
                            "isError": result.denied or result.reason == "error"})


def _dispatch(get_agent, key, owner):
    version = request.headers.get("MCP-Protocol-Version")
    if version is not None and version not in VERSIONS:
        return _error(400, -32600, "Unsupported protocol version")
    if request.method in ("GET", "HEAD", "OPTIONS"):
        return jsonify(error="method_not_allowed"), 405, {"Allow": "POST, DELETE"}

    session = request.headers.get("Mcp-Session-Id")
    if request.method == "POST":
        if request.mimetype != "application/json":
            return _error(415, -32600, "Expected application/json")
        if request.headers.get("Accept") and not request.accept_mimetypes.best_match(
            ["application/json", "text/event-stream"]
        ):
            return _error(406, -32600, "Unsupported response format")
        if request.content_length is None or request.content_length > 65536:
            return _error(413, -32600, "Request size invalid")
        try:
            body = request.get_json()
        except Exception:
            return _error(400, -32700, "Parse error")
        if not isinstance(body, dict) or body.get("jsonrpc") != "2.0":
            return _error(400, -32600, "Invalid request")
        method, params, rpc_id = body.get("method"), body.get("params", {}), body.get("id")
        notification = "id" not in body
        if (not isinstance(method, str) or not method or not isinstance(params, dict)
                or (not notification and type(rpc_id) not in (str, int))
                or notification != method.startswith("notifications/")):
            return _error(400, -32600, "Invalid request")
        if method == "initialize":
            wanted = params.get("protocolVersion")
            if session is not None or not isinstance(wanted, str):
                return _error(400, -32602, "Invalid initialization", rpc_id)
            negotiated = wanted if wanted in VERSIONS else VERSIONS[0]
            session = secrets.token_urlsafe(32)
            response = _result(rpc_id, {
                "protocolVersion": negotiated, "capabilities": {"tools": {"listChanged": False}},
                "serverInfo": {"name": "polaris", "version": "1.0.0"},
            })
            response.headers["Mcp-Session-Id"] = session
            SessionManager(_sid(key, owner, session)).set_meta("protocol", negotiated)
            return response

    if not session:
        return _error(400, -32600, "Session required")
    if not re.fullmatch(r"[a-zA-Z0-9_-]{43}", session):
        return _error(404, -32600, "Unknown session")
    sid = _sid(key, owner, session)
    with session_operation_lock(sid):
        history = SessionManager(sid)
        protocol = history.get_meta("protocol")
        if not protocol:
            return _error(404, -32600, "Unknown session")
        if version is not None and version != protocol:
            return _error(400, -32600, "Protocol version mismatch")
        if request.method == "DELETE":
            history.file.unlink(missing_ok=True)
            return "", 204
        if notification:
            if method == "notifications/initialized":
                history.set_meta("initialized", True)
            return "", 202
        if method == "ping":
            return _result(rpc_id, {})
        if not history.get_meta("initialized"):
            return _error(400, -32600, "Initialization incomplete", rpc_id)
        if method == "tools/list":
            return _result(rpc_id, {"tools": [
                {"name": name, "description": description, "inputSchema": INPUT,
                 "annotations": {"readOnlyHint": True, "destructiveHint": False}}
                for name, description in TOOLS.items()
            ]})
        if method == "tools/call":
            return _call(get_agent(), sid, owner, params, rpc_id)
        return _error(200, -32601, "Method not found", rpc_id)


def _sid(key, owner, session):
    # Opaque session namespace, shared via the existing history directory across workers.
    return "ch_mcp_" + hmac.new(key, f"{owner}:{session}".encode(), hashlib.sha256).hexdigest()


def _handle(get_agent):
    if os.getenv("POLARIS_MCP_ENABLED", "").strip().lower() not in ("1", "true"):
        return jsonify(error="forbidden"), 403
    origin = request.headers.get("Origin")
    if origin is not None and origin not in (request.host_url.rstrip("/"), f"https://{request.host}"):
        return jsonify(error="forbidden"), 403
    key = os.getenv("POLARIS_MCP_TOKEN", "").strip().encode()
    header = request.headers.get("Authorization")
    tokens = request.args.getlist("token")
    if header is not None:
        scheme, _, supplied = header.partition(" ")
        supplied = supplied.strip() if scheme.lower() == "bearer" else ""
    else:
        supplied = tokens[0] if len(tokens) == 1 else ""
    if len(key) < 32 or not hmac.compare_digest(key, supplied.encode()):
        return jsonify(error="unauthorized"), 401, {"WWW-Authenticate": "Bearer"}
    owner = os.getenv("POLARIS_MCP_USER", "").strip()
    if not re.fullmatch(r"[\w.-]{1,64}", owner) or supplied in owner:
        owner = "mcp_owner"
    if is_channel_paused("mcp"):
        body = request.get_json(silent=True) if request.method == "POST" else None
        rpc_id = body.get("id") if isinstance(body, dict) and type(body.get("id")) in (str, int) else None
        method = str(body.get("method") or request.method) if isinstance(body, dict) else request.method
        params = body.get("params") if isinstance(body, dict) and isinstance(body.get("params"), dict) else {}
        tool_name = str(params.get("name") or method)
        args = params.get("arguments") if isinstance(params.get("arguments"), dict) else {}
        query_preview = str(args.get("query") or method)
        record_audit_event(
            channel="mcp",
            sub_channel=tool_name,
            policy=MCP,
            actor_id=f"{owner}:{_sid(key, owner, request.headers.get('Mcp-Session-Id', ''))}",
            question=query_preview,
            reply="远程 MCP 通道已由管理员急停暂停。",
            denied=True,
            status="blocked",
            reason="kill_switch",
            elapsed_ms=0,
        )
        return _error(503, -32001, "MCP channel paused by administrator", rpc_id)
    try:
        return _dispatch(get_agent, key, owner)
    except Exception:
        logger.error("MCP request failed")
        return _error(500, -32603, "Internal error")


def register_mcp(app, get_agent):
    for name in ("werkzeug", "gunicorn.access"):
        logging.getLogger(name).addFilter(_access_filter)

    @app.route("/mcp", methods=["POST", "GET", "DELETE", "OPTIONS"])
    def mcp():
        response = app.make_response(_handle(get_agent))
        response.headers["Cache-Control"] = "no-store"
        return response
