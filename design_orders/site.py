"""Employee web API and isolated test entry point. No public/share routes."""
import hmac
import json
import time
from http.client import HTTPConnection, HTTPException
from datetime import datetime, timezone
from pathlib import Path

from flask import Flask, jsonify, request, send_file, send_from_directory, session
from werkzeug.exceptions import RequestEntityTooLarge

from .archive import Archive, Rejected, require, resource, sha

PREFIX = "/design-test"


def register(app, archive, staff, prefix=""):
    @app.errorhandler(Rejected)
    def rejected(exc):
        return jsonify(code=exc.code, msg=str(exc)), exc.status

    def signature(vid, rid, until):
        return hmac.digest(app.secret_key,f"{vid}:{rid}:{until}".encode(),"sha256").hex()

    def emit(version, specs, ids=None):
        require(isinstance(ids, list) and 0 < len(ids) <= 259 and
                all(isinstance(i,str) and i in specs for i in ids), "资源编号无效")
        expiry = int(time.time()) + 600
        return {i:dict(specs[i], url=f"{prefix}/api/design/file/{version}/{i}?until={expiry}&sig={signature(version,i,expiry)}",
                       expiresAt=datetime.fromtimestamp(expiry,timezone.utc).isoformat()) for i in ids}

    @app.post("/api/design/<action>")
    @app.post("/api/design/publish/<action>", defaults={"publish":True})
    @app.post("/api/mini/design/<action>", defaults={"mini":True})
    def design(action, publish=False, mini=False):
        actor, name = staff(mini)
        require(request.is_json and 0 < (request.content_length or 0) <= 65536)
        body = request.get_json(silent=True)
        require(isinstance(body, dict))
        try:
            if publish and action == "start":
                data = archive.start(actor, body)
            elif publish and action == "commit":
                data = archive.publish(actor, name, body)
            elif publish:
                raise Rejected("无此操作", "NOT_FOUND", 404)
            elif action == "list":
                data = archive.listing(body)
                for row in data["items"]:
                    vid = row["versionId"]
                    rid = row["thumbnail"]
                    row["thumbnail"] = emit(vid, archive.assets(vid), [rid])[rid]
            elif action == "detail":
                data = archive.detail(body)
                m = data["manifest"]
                m["resources"] = emit(m["versionId"], m["resources"], list(m["resources"]))
            elif action == "resources":
                vid = body["versionId"]
                data = dict(versionId=vid,resources=emit(vid,archive.assets(vid),body["resourceIds"]))
            elif action == "restore" and not mini:
                data = archive.publish(actor, name, body, restore=True)
            else:
                raise Rejected("无此操作", "NOT_FOUND", 404)
        except (TypeError, KeyError, ValueError, OverflowError):
            raise Rejected("发布字段不完整或无效") from None
        return jsonify(code=0, data=data)

    @app.post("/api/design/publish/upload/<batch>/<rid>")
    def upload(batch, rid):
        actor,_ = staff(False)
        require(request.mimetype == "image/png" and 0 < (request.content_length or 0) <= 20*1024*1024)
        return jsonify(code=0, data=archive.upload(actor, batch, rid, request.get_data(cache=False)))

    @app.get("/api/design/file/<vid>/<rid>")
    def download(vid, rid):
        staff(request.headers.get("X-SJ-Client") == "miniapp")
        until = request.args.get("until", 0, type=int)
        require(time.time() < until <= time.time()+601 and
                hmac.compare_digest(request.args.get("sig","").encode(),signature(vid,rid,until).encode()),
                "请刷新同版资源", "RESOURCE_EXPIRED", 410)
        spec = archive.assets(vid).get(rid)
        resource(spec)
        return send_file(archive.download_target(spec), mimetype=spec["mime"], conditional=False, etag=False)


def verify_admin(ticket):
    # Only ERP can validate this ticket. No website session, credentials or DB access here.
    conn = HTTPConnection("127.0.0.1", 8080, timeout=4)
    try:
        conn.request("POST", "/api/web-auth/design-verify", json.dumps({"ticket":ticket}),
                     headers={"Content-Type":"application/json"})
        response = conn.getresponse()
        if response.status in (401, 403):
            raise Rejected("请重新登录北极星" if response.status == 401 else "仅限北极星网站管理员登录",
                           "LOGIN_REQUIRED" if response.status == 401 else "FORBIDDEN", response.status)
        if response.status == 200:
            result = json.loads(response.read(8192))
            identity = result["data"]
            uid, name = identity["id"], identity["designer"]
            if result["code"] == 0 and type(uid) is int and uid > 0 and isinstance(name,str) and name.strip():
                return f"web:{uid}", name.strip()
    except (OSError, HTTPException, ValueError, KeyError, TypeError):
        pass
    finally:
        conn.close()
    raise Rejected("网站验证暂时不可用，请稍后重试", "AUTH_UNAVAILABLE", 503)


def create(root, public, origin):
    root = Path(root).resolve()
    app = Flask(__name__, static_folder=None)
    app.config.update(SECRET_KEY=(root/"session.key").read_bytes(), SESSION_COOKIE_NAME="sj_proof_test",
                      SESSION_COOKIE_SECURE=origin.startswith("https:"), SESSION_COOKIE_SAMESITE="Strict",
                      SESSION_COOKIE_PATH=PREFIX+"/" if origin.startswith("https:") else "/",
                      PERMANENT_SESSION_LIFETIME=8*3600, MAX_CONTENT_LENGTH=20*1024*1024)
    archive = Archive(root)
    prefix = PREFIX if origin.startswith("https:") else ""
    mini_tokens = {token:(uid, name) for uid, name, _, token in
                   (line.split(":") for line in (root/"accounts").read_text(encoding="utf8").splitlines())}

    @app.before_request
    def isolate():
        if request.method == "POST":
            require(request.headers.get("Origin", origin) == origin, "请从测试站访问", "FORBIDDEN", 403)
            if request.path.startswith("/api/mini/"):
                require("X-SJ-Token" in request.headers, "仅限测试员工", "FORBIDDEN", 403)

    @app.after_request
    def headers(r):
        r.headers["Cache-Control"] = "private, no-store"
        r.headers["X-Content-Type-Options"] = "nosniff"
        r.headers["Referrer-Policy"] = "no-referrer"
        r.headers["Content-Security-Policy"] = ("default-src 'none'; script-src 'self'; connect-src 'self' blob: data:; "
            "img-src 'self' data: blob:; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'; "
            "form-action 'self'; worker-src 'none'")
        return r

    @app.errorhandler(RequestEntityTooLarge)
    def large(_):
        return jsonify(code="ASSET_INCOMPLETE",msg="资源过大"),413

    def staff(mini):
        if mini:
            require(request.headers.get("X-SJ-Client") == "miniapp", "仅限测试员工", "FORBIDDEN", 403)
            key = sha(request.headers.get("X-SJ-Token","").encode())
            actor = next((v for t,v in mini_tokens.items() if hmac.compare_digest(t,key)), None)
            require(actor and actor[0]=="proof-admin", "只读令牌无效", "LOGIN_REQUIRED", 401)
            return actor
        ticket = session.get("admin_ticket")
        require(ticket, "请用北极星网站管理员账号登录", "LOGIN_REQUIRED", 401)
        try:
            return verify_admin(ticket)
        except Rejected as exc:
            if exc.status in (401,403):
                session.clear()
            raise

    @app.post("/api/web-auth/login")
    def login():
        session.clear()
        body = request.get_json(silent=True) if 0 < (request.content_length or 0) <= 4096 else None
        ticket = body.get("ticket") if isinstance(body,dict) else None
        require(isinstance(ticket,str) and 0 < len(ticket) <= 1024 and ticket.isascii(),
                "请打开肆计设计软件或刷新网页，使用北极星网站管理员账号登录", "LOGIN_REQUIRED", 401)
        _, name = verify_admin(ticket)
        session.permanent = True
        session["admin_ticket"] = ticket
        return jsonify(code=0,data=dict(designer=name))

    @app.post("/api/web-auth/logout")
    def logout():
        require(request.is_json)
        session.clear()
        return jsonify(code=0,data={})

    @app.get("/api/product/models/proof-library")
    def catalog():
        _,name = staff(False)
        data = archive.catalog()
        items = [dict(i,bagSource=data.get("templates",{}).get(str(i["assetId"]),{}).get("bag",{}).get("source"))
                 for i in data["items"]]
        response = jsonify(code=0,data={k:data[k] for k in ("profile","renderRevision","catalogVersion")}|dict(items=items,designer=name))
        response.set_etag(sha(response.get_data()))
        return response.make_conditional(request)

    @app.get("/api/product/models/proof-library/<digest>")
    def catalog_model(digest):
        staff(False)
        catalog = archive.catalog()
        item = next((i for i in catalog["items"] if i["enabled"] and i["sha256"] == digest), None)
        require(item, "请重新选盒", "NOT_FOUND", 404)
        template = catalog["templates"][str(item["assetId"])] if "templates" in catalog else catalog
        spec = template["files"]["model"]
        resource(spec["sha256"] == digest and archive.valid(spec))
        return send_file(archive.files/digest, mimetype=spec["mime"], conditional=False, etag=False)

    @app.get("/")
    def index():
        return send_from_directory(public, "index.html")

    @app.get("/assets/<name>")
    def assets(name):
        return send_from_directory(Path(public)/"assets",name)

    @app.get("/health")
    def health():
        archive.catalog()
        return jsonify(service="design-test", ready=True)

    register(app,archive,staff,prefix)
    return app
