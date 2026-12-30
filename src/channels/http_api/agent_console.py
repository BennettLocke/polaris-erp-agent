"""Admin-only HTTP API routes for the Polaris Agent Console."""

from __future__ import annotations

from flask import jsonify, request

from src.core.agent_console import (
    VALID_CONTROL_CHANNELS,
    get_capabilities_snapshot,
    get_channel_controls,
    get_channels_overview,
    get_today_usage,
    query_audit_logs,
    set_channel_control,
)
from src.utils import get_logger

logger = get_logger("sjagent.http_api.agent_console")


def _no_store(response):
    response.headers["Cache-Control"] = "no-store"
    return response


def register_agent_console(app, get_agent, get_web_user, is_web_admin):
    """Register admin-only Polaris Agent Console API routes on the Flask app."""

    def _require_admin():
        if not is_web_admin():
            return _no_store(app.make_response((jsonify(code=403, msg="仅限管理员"), 403)))
        return None

    @app.route("/api/agent-console/overview", methods=["GET"])
    def agent_console_overview():
        denied = _require_admin()
        if denied is not None:
            return denied
        try:
            data = get_channels_overview(agent=get_agent())
            return _no_store(app.make_response(jsonify(code=0, data=data)))
        except Exception as exc:
            logger.warning(f"agent_console overview failed: {type(exc).__name__}")
            return _no_store(app.make_response((jsonify(code=500, msg="读取总控台总览失败"), 500)))

    @app.route("/api/agent-console/capabilities", methods=["GET"])
    def agent_console_capabilities():
        denied = _require_admin()
        if denied is not None:
            return denied
        try:
            data = get_capabilities_snapshot(agent=get_agent())
            return _no_store(app.make_response(jsonify(code=0, data=data)))
        except Exception as exc:
            logger.warning(f"agent_console capabilities failed: {type(exc).__name__}")
            return _no_store(app.make_response((jsonify(code=500, msg="读取大脑能力与权限失败"), 500)))

    @app.route("/api/agent-console/audit", methods=["GET"])
    def agent_console_audit():
        denied = _require_admin()
        if denied is not None:
            return denied
        channel = request.args.get("channel", "all")
        status = request.args.get("status", "all")
        try:
            limit = int(request.args.get("limit", "50"))
        except (TypeError, ValueError):
            limit = 50
        data = query_audit_logs(channel=channel, status=status, limit=limit)
        return _no_store(app.make_response(jsonify(code=0, data=data)))

    @app.route("/api/agent-console/controls", methods=["GET", "POST"])
    def agent_console_controls():
        denied = _require_admin()
        if denied is not None:
            return denied
        if request.method == "GET":
            return _no_store(app.make_response(jsonify(code=0, data={
                "controls": get_channel_controls(),
                "usage": get_today_usage(),
            })))
        payload = request.get_json(silent=True)
        if not isinstance(payload, dict):
            return _no_store(app.make_response((jsonify(code=400, msg="请求体格式无效"), 400)))
        channel = str(payload.get("channel") or "").strip()
        if channel not in VALID_CONTROL_CHANNELS:
            return _no_store(app.make_response((jsonify(code=400, msg="不支持的通道标识"), 400)))
        paused = payload.get("paused")
        if not isinstance(paused, bool):
            return _no_store(app.make_response((jsonify(code=400, msg="paused 必须为布尔值"), 400)))
        reason = str(payload.get("reason") or "").strip()
        user = get_web_user() or {}
        operator = str(
            user.get("display_name")
            or user.get("username")
            or f"admin#{user.get('native_user_id') or user.get('id') or '0'}"
        )
        try:
            updated = set_channel_control(channel, paused, operator=operator, reason=reason)
            return _no_store(app.make_response(jsonify(code=0, data={
                **updated,
                "usage": get_today_usage(),
            })))
        except ValueError as exc:
            return _no_store(app.make_response((jsonify(code=400, msg=str(exc)), 400)))
        except Exception as exc:
            logger.warning(f"agent_console control update failed: {type(exc).__name__}")
            return _no_store(app.make_response((jsonify(code=500, msg="保存急停状态失败"), 500)))

    @app.route("/api/agent-console/usage", methods=["GET"])
    def agent_console_usage():
        denied = _require_admin()
        if denied is not None:
            return denied
        return _no_store(app.make_response(jsonify(code=0, data=get_today_usage())))
