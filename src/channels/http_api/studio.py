"""Desktop-only credentials. They are never website or miniapp sessions."""
import hashlib
import hmac
import re
import secrets
import time
import uuid
from collections import OrderedDict
from threading import Lock

from flask import Blueprint, jsonify, request

from src.services.business import get_auth_service

studio = Blueprint("studio", __name__, url_prefix="/api/studio")
ACCESS_LIFE = 15 * 60
REMEMBER_LIFE = 30 * 86400
VERSION = "0.1.0"
_attempts = OrderedDict()
_lock = Lock()


def gift_box_category(row):
    # Keep the admin products-page.tsx categoryProductType precedence.
    kind = (row["product_type"] or "").strip().lower()
    if kind:
        return kind in ("gift_box", "box")
    name = row["name"] or ""
    return "盒" in name and not any(word in name for word in ("泡袋", "纸箱", "标签", "辅料", "内衬"))


def category_ids(skus, details, enabled):
    from src.services.business.model_proof import decode
    found = set()
    for sku in skus:
        row = details.get(sku["id"], {})
        values = decode(row.get("category_ids"), [])
        found.add(row.get("primary_category_id"))
        if isinstance(values, list):
            for value in values:
                if type(value) is int or (isinstance(value, str) and re.fullmatch(r"[0-9]{1,20}", value)):
                    found.add(int(value))
    return [key for key in enabled if key in found]


def admit_login(account):
    # Keep failed-login throttling bounded, including behind a shared reverse proxy.
    key = digest(account.strip().casefold())
    now = time.monotonic()
    with _lock:
        first, count = _attempts.pop(key, (now, 0))
        if now - first >= 60:
            first, count = now, 0
        _attempts[key] = (first, count + 1)
        if len(_attempts) > 4096:
            _attempts.popitem(last=False)
        return count < 10


def digest(value):
    return hashlib.sha256(value.encode("utf-8")).hexdigest()


def reply(status=200, msg="", **data):
    response = jsonify(code=0 if status == 200 else status, msg=msg, data=data)
    response.headers["Cache-Control"] = "no-store"
    return response, status


def operator(user):
    return dict(id=int(user["id"]), name=user.get("display_name") or user["username"],
                role=user.get("role") or "staff")


def activity(cursor, record, user, action, filename=""):
    cursor.execute(
        """INSERT INTO studio_activity
        (id,session_id,user_id,operator_name,device_id,action,filename,version,created_at)
        VALUES (%s,%s,%s,%s,%s,%s,%s,%s,%s)""",
        (uuid.uuid4().hex, record["id"], user["id"], operator(user)["name"][:128],
         record["device_id"], action, filename, request.headers.get("X-Studio-Version", "")[:32], int(time.time())),
    )


def issue(auth, user, device, computer, remember, old=None):
    now = int(time.time())
    access = secrets.token_urlsafe(32)
    refresh = secrets.token_urlsafe(48)
    record = old or {"id": uuid.uuid4().hex, "device_id": device}
    expiry = now + (REMEMBER_LIFE if remember else 86400)
    with auth.db.transaction() as cursor:
        if old:
            cursor.execute("""UPDATE studio_session SET access_digest=%s, refresh_digest=%s,
                           last_seen=%s, expires_at=%s
                           WHERE id=%s AND refresh_digest=%s AND revoked IS NULL AND expires_at>%s""",
                           (digest(access), digest(refresh), now, expiry, old["id"], old["refresh_digest"], now))
            if cursor.rowcount != 1:
                return reply(401, "登录状态已变更，请重新登录")
        else:
            cursor.execute("""UPDATE studio_session SET revoked=%s
                              WHERE user_id=%s AND device_id=%s AND revoked IS NULL""", (now, user["id"], device))
            cursor.execute("""INSERT INTO studio_session
              (id,user_id,device_id,device_name,access_digest,refresh_digest,credential_stamp,last_seen,expires_at)
              VALUES (%s,%s,%s,%s,%s,%s,%s,%s,%s)""",
                           (record["id"], user["id"], device, computer, digest(access), digest(refresh),
                            digest(user["password_hash"]), now, expiry))
            activity(cursor, record, user, "login")
    return reply(user=operator(user), access=access, refresh=refresh, expires_in=ACCESS_LIFE,
                 expires_at=expiry, session=record["id"])


@studio.post("/auth/login")
@studio.post("/auth/refresh")
@studio.post("/auth/me")
@studio.post("/auth/logout")
@studio.post("/devices")
@studio.post("/devices/revoke")
@studio.post("/activity")
@studio.route("/products", methods=["GET", "POST"])
@studio.post("/version")
@studio.route("/customers", methods=["GET", "POST"])
@studio.get("/customers/<customer_id>")
@studio.post("/design/upscale")
@studio.post("/design/ocr")
@studio.post("/designs/upload")
@studio.post("/designs/prepare")
@studio.post("/designs/approve-order")
@studio.post("/designs/publish")
@studio.get("/designs/history")
@studio.get("/designs/versions/<version_id>")
@studio.get("/designs/file/<version_id>/<resource_id>")
def desktop(**params):
    route = request.path.removeprefix("/api/studio/")
    media = route in ("design/upscale", "design/ocr")
    auth_start = time.monotonic()
    extended = route.startswith(("customers", "designs/"))
    body = {}
    if not media and not extended and request.method == "POST":
        body = request.get_json(silent=True) if 0 < (request.content_length or 0) <= 8192 else None
        if not isinstance(body, dict):
            return reply(400, "请求格式错误")
    device = request.headers.get("X-Studio-Device", "")
    if not re.fullmatch("[0-9a-f]{32}", device):
        return reply(401 if media else 400, "设备标识无效")
    auth = get_auth_service()
    if route == "auth/login":
        if not all(isinstance(body.get(k), str) and body[k] for k in ("username","password","device_name")):
            return reply(400, "请输入账号、密码和设备名称")
        if not admit_login(body["username"]):
            return reply(429, "登录尝试过于频繁，请稍后重试")
        result = auth.login_web_user(username=body["username"], password=body["password"])
        if result["code"]:
            return reply(result["_http_status"], result["msg"])
        user = auth.current_web_user(result["data"]["session_user_id"])
        if not user or not auth.web_user_can_access_admin(user):
            return reply(403, "没有工作台权限")
        with _lock:
            _attempts.pop(digest(body["username"].strip().casefold()), None)
        return issue(auth, user, device, body["device_name"][:80], body.get("remember") is True)

    renewal = route == "auth/refresh"
    authz = request.headers.get("Authorization", "")
    if not re.fullmatch(r"Bearer [A-Za-z0-9_-]{42,70}", authz):
        return reply(401, "请登录工作台")
    column = "refresh_digest" if renewal else "access_digest"
    now = int(time.time())
    rows = auth.db.query(f"""SELECT * FROM studio_session WHERE {column}=%s AND device_id=%s
                             AND revoked IS NULL AND expires_at>%s""", (digest(authz[7:]), device, now))
    if not rows:
        return reply(401, "请重新登录工作台")
    session = rows[0]
    user = auth.current_web_user(session["user_id"])
    if (not user or not auth.web_user_can_access_admin(user) or
            not hmac.compare_digest(session["credential_stamp"], digest(user["password_hash"]))):
        auth.db.execute("UPDATE studio_session SET revoked=%s WHERE id=%s", (now, session["id"]))
        return reply(401 if media else 403, "账号状态或密码已变更，请重新登录")
    if renewal:
        return issue(auth, user, device, session["device_name"],
                     session["expires_at"] - session["last_seen"] == REMEMBER_LIFE, session)
    if session["last_seen"] + ACCESS_LIFE <= now:
        return reply(401, "请续期登录")
    if media:
        if not auth.is_admin(user) and user.get("role") != "designer":
            return reply(403, "仅限管理员或设计师使用")
        from .design_ocr import studio_tool
        return studio_tool(route == "design/upscale", user, auth_start)
    if extended:
        if route == "customers" and request.method == "POST" and not auth.has_permission("开单", user):
            return reply(403, "没有开单权限")
        from .studio_publish import dispatch
        principal = operator(user)
        if route == "designs/approve-order" and auth.is_admin(user):
            principal["role"] = "admin"
        return dispatch(auth.db, principal, route, params, reply, session["id"], auth_start)
    if route == "auth/me":
        return reply(user=operator(user))
    if route == "products":
        from src.services.business import foil_swatches, model_proof
        data = model_proof.catalog(auth.db, workspace=True)
        items = [item for item in data["items"] if item.get("layout", {}).get("version", 1) <= 3]
        categories = auth.db.query("""SELECT id, parent_id, name, product_type, COALESCE(sort_order, 0) AS sort_order
                                      FROM product_category WHERE is_enabled=1
                                      ORDER BY COALESCE(sort_order, 0) DESC, id ASC""")
        enabled = {row["id"]: row for row in categories if row["id"]}
        gift_boxes = [dict(id=row["id"], parentId=row["parent_id"] or 0, name=row["name"] or f"分类#{row['id']}",
                           sortOrder=row["sort_order"]) for row in enabled.values() if gift_box_category(row)]
        ids = tuple(sku["id"] for item in items if not item.get("styleCode") for sku in item["skus"])
        if ids:
            details = {row["id"]: row for row in auth.db.query("""
                SELECT s.id, s.primary_category_id, s.category_ids, pc.id AS category_id, pc.name AS category, COALESCE(
                    (SELECT pm.url FROM product_media pm WHERE pm.spu_id=sp.id
                       AND pm.sku_id IS NULL AND pm.media_type='main_image' AND pm.is_active=1
                       ORDER BY pm.sort_order, pm.id DESC LIMIT 1), s.main_image_url) AS image
                FROM product_sku s
                JOIN product_spu sp ON sp.id=s.spu_id
                LEFT JOIN product_category pc ON pc.id=COALESCE(sp.default_category_id, s.primary_category_id)
                WHERE s.id IN (""" + ",".join(["%s"] * len(ids)) + ")", ids)}
            for item in items:
                if item.get("styleCode"):
                    continue
                detail = details.get(item["skus"][0]["id"], {})
                # Only pass through colors for the currently listed variants.
                colors = item.get("skuColors", {})
                item["skuColors"] = {str(s["id"]): colors[str(s["id"])] for s in item["skus"]
                                     if str(s["id"]) in colors}
                item["category"] = detail.get("category") or "未分类"
                if item.get("modelFamily") != "pouch":
                    primary = detail.get("category_id")
                    item["categoryId"] = primary if primary in enabled else None
                    item["categoryIds"] = category_ids(item["skus"], details, enabled)
                image = (detail.get("image") or "").split("?", 1)[0]
                if image.startswith("https://img.513sjbz.com/"):
                    item["thumbnail"] = image + "?x-oss-process=image/resize,m_lfit,w_112,h_112/format,jpg"
        return reply(items=items, profile=data["profile"], renderRevision=data["renderRevision"],
                     makingProjects=data["makingProjects"], giftBoxCategories=gift_boxes,
                     foilSwatches=foil_swatches.swatches(auth.db))
    if route == "version":
        return reply(version=VERSION, channel="internal", editor="0.27.0")
    if route == "devices":
        devices = auth.db.query("""SELECT id,device_name,last_seen FROM studio_session
                                  WHERE user_id=%s AND revoked IS NULL AND expires_at>%s
                                  ORDER BY last_seen DESC""", (user["id"], now))
        return reply(devices=devices)
    if route in ("devices/revoke", "auth/logout"):
        target = session["id"] if route == "auth/logout" else body.get("session")
        if not isinstance(target, str) or not re.fullmatch("[0-9a-f]{32}", target):
            return reply(400, "请选择设备")
        with auth.db.transaction() as cursor:
            cursor.execute("UPDATE studio_session SET revoked=%s WHERE id=%s AND user_id=%s AND revoked IS NULL",
                           (now, target, user["id"]))
            if cursor.rowcount:
                activity(cursor, session, user, "logout" if target == session["id"] else "revoke")
        return reply()
    if route == "activity":
        filename = body.get("filename", "")
        if body.get("action") not in ("open", "save") or not isinstance(filename,str) or not re.fullmatch(r"[^/\\\x00-\x1f]{1,255}",filename):
            return reply(400, "操作或文件名无效")
        with auth.db.transaction() as cursor:
            activity(cursor, session, user, body["action"], filename)
        return reply()
    return reply(404)
