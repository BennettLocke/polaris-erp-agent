from flask import Blueprint, current_app, jsonify, request
from itsdangerous import BadData, URLSafeTimedSerializer

from src.engine.native_db import get_native_db_client
from src.services.business import bag_makers as service

bag_makers = Blueprint("bag_makers", __name__, url_prefix="/api/admin/bag-makers")


@bag_makers.post("/<action>")
def handle(action):
    from src.channels import http_api

    user = http_api._current_web_user()
    body = request.get_json(silent=True)
    if not isinstance(body, dict):
        return jsonify(code=400, msg="请求格式无效"), 400
    actor = int(user.get("native_user_id") or user["id"])
    signer = URLSafeTimedSerializer(current_app.secret_key, salt=f"bag-makers:{actor}")
    try:
        with get_native_db_client().transaction() as cur:
            if action == "cards":
                result = service.cards(cur)
            elif action in ("save", "undo"):
                result = service.edit(cur, actor, body, action == "undo")
            elif action == "preview":
                result = service.batch(cur, actor)
                result["token"] = signer.dumps(
                    dict(versions=result.pop("versions"), lines=result["lines"])
                )
                result["catalog"] = service.cards(cur)
            elif action == "apply" and isinstance(body.get("token"), str):
                try:
                    preview = signer.loads(body["token"], max_age=900)
                except BadData:
                    raise ValueError("预览已失效，请重新打开汇总") from None
                result = service.batch(cur, actor, preview)
                result.pop("versions")
            else:
                raise ValueError("请先预览并确认操作")
        return jsonify(code=0, data=result), 200, {"Cache-Control": "private, no-store"}
    except ValueError as exc:
        return jsonify(code=400, msg=str(exc)), 400
    except Exception:
        current_app.logger.exception("Bag maker operation failed")
        return jsonify(code=503, msg="操作失败，请刷新核对后重试"), 503
