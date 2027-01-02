"""Independent WeCom browser and anonymous miniapp capabilities."""

import hmac
import json
import os
import re
import secrets

from flask import Blueprint, g, jsonify, redirect, request, send_from_directory

from design_orders import sharing
from design_orders.archive import Rejected
from src.engine.native_db import set_native_operator_user_id
from src.services.business import get_auth_service
from src.services.business.auth import is_internal_user

from . import sidebar_auth as auth
from . import sidebar_sales as sales
from .mini_designs import store

sidebar = Blueprint("sidebar", __name__, url_prefix="/wecom-sidebar")
sales_preview = Blueprint("sales_preview", __name__)
COOKIE = {"secure": True, "httponly": True, "samesite": "Lax", "path": "/wecom-sidebar"}
SESSION = "sj_sidebar"
STATE = "sj_sidebar_state"


def ok(**data):
    return jsonify(data=data, code=0)


def error(msg, status=403):
    return jsonify(code=status, msg=msg), status


def enabled():
    return os.getenv("WECOM_SIDEBAR_SALES_CARD_ENABLED", "").lower() in {"1", "true", "yes", "on"}


@sidebar.after_request
@sales_preview.after_request
def private(response):
    response.headers.update(
        {
            "Cache-Control": "private, no-store",
            "Referrer-Policy": "no-referrer",
            "X-Content-Type-Options": "nosniff",
        }
    )
    return response


@sidebar.errorhandler(auth.Unavailable)
def unavailable(exc):
    return error("企微服务暂不可用，请稍后重试", 503)


@sidebar.errorhandler(Rejected)
def rejected(exc):
    return error(str(exc), exc.status)


def employee(uid):
    rows = get_auth_service().db.query(
        """SELECT id,role,is_admin,is_active,approval_status
                                         FROM auth_user WHERE wecom_userid=%s""",
        (uid,),
    )
    return rows[0] if rows else None


def active(user):
    return user["is_active"] == 1 and user["approval_status"] == "approved" and is_internal_user(user)


@sidebar.before_request
def authenticate():
    if request.endpoint == "sidebar.callback":
        return
    sid = request.cookies.get(SESSION)
    session = auth.lookup("session", sid)
    if not session or session["app"] != list(auth.config()[:2]):
        if request.endpoint != "sidebar.entry":
            return error("登录已过期，请重新打开侧边栏", 401)
        state = auth.remember("oauth", True, 300)
        response = redirect(auth.authorize_url(state))
        response.set_cookie(STATE, state, max_age=300, **COOKIE)
        return response
    g.uid, g.csrf = session["uid"], session["csrf"]
    g.user = employee(g.uid)
    if g.user:
        if not active(g.user):
            return error("员工账号已停用或无权访问")
        request.native_user = g.user
        set_native_operator_user_id(g.user["id"])
    elif request.endpoint not in {"sidebar.entry", "sidebar.bootstrap"}:
        return error("请先绑定企微 UserId")
    if request.method == "POST":
        if not hmac.compare_digest(request.headers.get("X-Sidebar-CSRF", "").encode(), g.csrf.encode()):
            return error("请求校验失败")
        if (
            not request.content_length
            or request.content_length > 8192
            or not isinstance(request.get_json(silent=True), dict)
        ):
            return error("请求格式错误", 400)
        g.body = request.get_json()


@sidebar.get("", strict_slashes=False)
def entry():
    from . import ADMIN_DIST_DIR

    return send_from_directory(ADMIN_DIST_DIR, "wecom-sidebar.html")


@sidebar.get("/oauth/callback")
def callback():
    state = request.args.get("state")
    code = request.args.get("code")
    if (
        not code
        or not state
        or state != request.cookies.get(STATE)
        or not auth.lookup("oauth", state, consume=True)
    ):
        return error("登录校验失败，请重新打开侧边栏")
    identity = auth.call("auth/getuserinfo", {"code": code})
    uid = identity.get("userid") or identity.get("UserId")
    if not uid:
        return error("仅限企业内部成员访问")
    user = employee(uid)
    if user and not active(user):
        return error("员工账号已停用或无权访问")
    session = {"uid": uid, "csrf": secrets.token_urlsafe(32), "app": auth.config()[:2]}
    response = redirect("/wecom-sidebar")
    response.delete_cookie(STATE, **COOKIE)
    response.set_cookie(SESSION, auth.remember("session", session, 28800), max_age=28800, **COOKIE)
    return response


@sidebar.get("/api/bootstrap")
def bootstrap():
    if not g.user:
        return ok(unbound=True, userId=g.uid)
    return ok(
        csrf=g.csrf,
        appId=os.getenv("WECHAT_MINIAPP_APPID"),
        salesEnabled=enabled(),
        designs=get_auth_service().has_permission("设计发布", g.user),
    )


@sidebar.post("/api/sign")
def sign():
    try:
        return ok(**auth.signatures(g.body.get("url"), g.body.get("retry") is True))
    except ValueError:
        return error("签名地址无效", 400)


@sidebar.post("/api/suggestion")
def suggest():
    return ok(keyword=auth.suggestion(g.uid, g.body))


def reference(kind, data):
    return auth.remember(kind + g.csrf + str(g.user["id"]), data, 600)


def dereference(kind):
    return auth.lookup(kind + g.csrf + str(g.user["id"]), g.body.get("ref"))


def search():
    return request.args.get("q", "").strip()[:80], max(1, min(100000, request.args.get("page", 1, type=int)))


@sidebar.get("/api/designs")
def designs():
    if not get_auth_service().has_permission("设计发布", g.user):
        return error("此账号没有设计发布权限")
    keyword, page = search()
    archive = store()
    result = archive.listing(
        {"status": "published", "keyword": keyword, "page": page, "pageSize": 20}, grouped=True
    )
    items = []
    with archive.connection() as c:
        for row in result["items"]:
            if any(m["status"] != "published" for m in row.get("members", [row])):
                continue
            versions = row.get("versionIds") or [row["versionId"]]
            manifests = [
                json.loads(r[0])
                for r in c.execute(
                    """SELECT v.manifest FROM json_each(?) ids
                JOIN design_version v ON v.id=ids.value ORDER BY ids.key""",
                    (json.dumps(versions),),
                )
            ]
            ref = reference("design", [row["orderId"], versions])
            items.append(
                {
                    "ref": ref,
                    "customer": sales.label(row["customer"]),
                    "title": sales.label(sharing.display_title(manifests[0])),
                    "count": len(versions),
                    "updated": row["updatedAt"],
                    "coverUrl": sharing.cover_url(c, manifests) or sales.cover(None),
                }
            )
    return ok(items=items, more=page * 20 < result["total"])


@sidebar.post("/api/design-shares")
def design_share():
    if not get_auth_service().has_permission("设计发布", g.user):
        return error("此账号没有设计发布权限")
    target = dereference("design")
    if not target:
        return error("请刷新设计稿列表", 410)
    oid, versions = target
    result = sharing.create(
        store(),
        "sidebar:" + str(g.user["id"]),
        oid,
        {"versionId": versions[0], "versionIds": versions[1:], "wholeBatch": len(versions) > 1},
    )
    return ok(
        token=result["token"], shareId=result["shareId"], coverUrl=result["coverUrl"] or sales.cover(None)
    )


@sidebar.post("/api/design-shares/<sid>/revoke")
def revoke_design(sid):
    if not get_auth_service().has_permission("设计发布", g.user):
        return error("此账号没有设计发布权限")
    archive = store()
    actor = "sidebar:" + str(g.user["id"])
    with archive.connection() as c:
        row = c.execute("SELECT order_id,created_by FROM design_share WHERE id=?", (sid,)).fetchone()
    if not row or (row[1] != actor and not get_auth_service().is_admin(g.user)):
        return error("分享不存在", 404)
    sharing.revoke(archive, actor, row[0], sid)
    return ok()


def owner():
    return None if get_auth_service().is_admin(g.user) else g.user["id"]


@sidebar.get("/api/sales")
def orders():
    rows = sales.listing(get_auth_service().db, owner(), *search())
    return ok(
        more=len(rows) > 20,
        items=[
            {
                "ref": reference("order", r["id"]),
                "customer": sales.label(r["customer_name_snapshot"]),
                "title": sales.label(r["title_snapshot"]),
                "updated": str(r["sales_at"]),
                "count": r["line_count"],
                "total": str(r["receivable_amount"]),
                "coverUrl": sales.cover(r["main_image_url"]),
            }
            for r in rows[:20]
        ],
    )


@sidebar.post("/api/sales-shares")
def sales_share():
    if not enabled():
        return error("待小程序新版发布后启用发卡")
    order = dereference("order")
    result = order and sales.issue(get_auth_service().db, order, owner(), g.user["id"])
    return ok(**result) if result else error("请刷新订单列表", 410)


@sidebar.post("/api/sales-shares/<number>/revoke")
def revoke_sales(number):
    affected = get_auth_service().db.execute(
        """UPDATE sales_order_share SET revoked_at=NOW()
        WHERE public_no=%s AND revoked_at IS NULL AND (issued_by=%s OR %s=1)""",
        (number, g.user["id"], int(owner() is None)),
    )
    return ok() if affected else error("分享不存在", 404)


@sales_preview.post("/api/mini/sales-share/resolve")
def resolve():
    peer = request.remote_addr
    if peer in {"127.0.0.1", "::1"}:
        peer = request.headers.get("X-Real-IP") or peer
    if auth.limited(peer):
        return error("请求过于频繁，请稍后重试", 429)
    body = request.get_json(silent=True) if 0 < (request.content_length or 0) <= 1024 else None
    token = body.get("token") if isinstance(body, dict) else None
    if not isinstance(token, str) or not re.fullmatch("[A-Za-z0-9_-]{43}", token):
        return error("分享无效", 404)
    data, msg = sales.resolve(get_auth_service().db, token)
    return ok(**data) if data else error(msg, 410)
