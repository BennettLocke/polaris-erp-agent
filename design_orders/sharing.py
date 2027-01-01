"""Version-pinned link grants for the private archive."""
import hashlib
import hmac
import json
import os
import re
import secrets
import time

from cryptography.exceptions import InvalidTag
from cryptography.hazmat.primitives.ciphers.aead import AESGCM

from . import storage
from .archive import Rejected, opaque, product_rank, require, resource
from .studio_archive import CUSTOM_BOX, PLATE, viewer_manifest
from .studio_layers import layer_ids

TOKEN_KEY_VERSION = "v1"
# Sentinel timestamp (2100-01-01T00:00:00Z) satisfying SQLite expires_at > created_at NOT NULL for permanent shares.
PERMANENT_EXPIRES_AT = 4102444800


def clean_customer_name(raw, manifest=None):
    """Return a clean customer display name without customer IDs or internal metadata."""
    candidates = [raw]
    if isinstance(manifest, dict):
        candidates.append(manifest.get("customerName"))
        candidates.append(manifest.get("customer"))
    for candidate in candidates:
        if isinstance(candidate, dict):
            candidate = candidate.get("name")
        if isinstance(candidate, str):
            cleaned = candidate.strip()
            if cleaned:
                return cleaned
    return ""


def _is_permanent(row):
    return bool(row and row["is_permanent"])


def _is_expired(row, now=None):
    if _is_permanent(row):
        return False
    current = time.time() if now is None else now
    return row["expires_at"] <= current


def _public_expires_at(row):
    return None if _is_permanent(row) else row["expires_at"]


def digest(token):
    return hashlib.sha256(token.encode("ascii")).digest()


def _master_secret(store, key_version=TOKEN_KEY_VERSION):
    version_tag = re.sub(r"[^A-Za-z0-9]", "_", str(key_version or TOKEN_KEY_VERSION)).upper()
    for env_name in (
        f"SJAGENT_DESIGN_SHARE_KEY_{version_tag}",
        "SJAGENT_DESIGN_SHARE_KEY",
        "SJAGENT_SHARE_TOKEN_KEY",
    ):
        raw = os.environ.get(env_name, "").strip()
        if raw:
            return raw.encode("utf-8")
    key_file = store.root / ".share_key"
    if not key_file.is_file():
        key_bytes = secrets.token_bytes(32)
        tmp_path = store.root / f".share_key.{secrets.token_hex(6)}.tmp"
        fd = os.open(tmp_path, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
        try:
            with os.fdopen(fd, "wb") as stream:
                stream.write(key_bytes)
                stream.flush()
                os.fsync(stream.fileno())
            # Publish only complete keys. All racing workers read the winning file.
            try:
                os.link(tmp_path, key_file)
            except FileExistsError:
                pass
        finally:
            tmp_path.unlink(missing_ok=True)
    master = key_file.read_bytes()
    require(len(master) == 32, "归档分享密钥损坏，请恢复原密钥", "INVALID_SHARE_KEY", 503)
    return master


def _aead_key(store, key_version=TOKEN_KEY_VERSION):
    master = _master_secret(store, key_version)
    return hmac.digest(master, f"design-share-token-aead:{key_version}".encode("utf-8"), "sha256")


def _claim_key(store, key_version=TOKEN_KEY_VERSION):
    master = _master_secret(store, key_version)
    return hmac.digest(master, f"design-share-first-claim:{key_version}".encode("utf-8"), "sha256")


def _token_aad(sid, oid, vid, key_version=TOKEN_KEY_VERSION):
    return f"design-share:{key_version}:{sid}:{oid}:{vid}".encode("utf-8")


def encrypt_token(store, sid, oid, vid, token, key_version=TOKEN_KEY_VERSION):
    nonce = os.urandom(12)
    ciphertext = AESGCM(_aead_key(store, key_version)).encrypt(
        nonce,
        token.encode("ascii"),
        _token_aad(sid, oid, vid, key_version),
    )
    return ciphertext, nonce, key_version


def decrypt_token(store, sid, oid, vid, ciphertext, nonce, key_version=TOKEN_KEY_VERSION):
    require(
        isinstance(ciphertext, (bytes, bytearray))
        and isinstance(nonce, (bytes, bytearray))
        and len(nonce) == 12,
        "历史分享仅存哈希摘要，无法找回原口令，请另签新分享卡",
        "LEGACY_TOKEN_UNRECOVERABLE",
        409,
    )
    ver = str(key_version or TOKEN_KEY_VERSION)
    try:
        plain = AESGCM(_aead_key(store, ver)).decrypt(
            bytes(nonce),
            bytes(ciphertext),
            _token_aad(sid, oid, vid, ver),
        )
        return plain.decode("ascii")
    except (InvalidTag, UnicodeDecodeError, ValueError):
        raise Rejected("分享口令校验失败，请另签新分享卡", "TOKEN_DECRYPT_FAILED", 500) from None


def claim_hmac(store, sid, openid):
    return hmac.digest(_claim_key(store), f"share:{sid}:openid:{openid}".encode("utf-8"), "sha256")


def _audit(c, sid, action, actor=None, detail=None, now=None):
    c.execute(
        "INSERT INTO design_share_audit(share_id,action,actor,detail,occurred_at) VALUES(?,?,?,?,?)",
        (sid, action, actor, json.dumps(detail, ensure_ascii=False, separators=(",", ":")) if detail else None,
         int(now if now is not None else time.time())),
    )


def _share_version_ids(c, sid, issued_version):
    extra = [r[0] for r in c.execute(
        "SELECT version_id FROM design_share_member WHERE share_id=? ORDER BY position", (sid,)
    )]
    return [issued_version, *extra]


def _first_claim_summary(row):
    if not row or not row["claim_status"] or row["claim_status"] == "unclaimed":
        return dict(
            status="unclaimed",
            claimedAt=None,
            authorizedAt=None,
            authorizedPartyId=None,
        )
    return dict(
        status=row["claim_status"],
        claimedAt=row["claimed_at"],
        authorizedAt=row["authorized_at"],
        authorizedPartyId=row["authorized_party_id"],
    )


def cover_url(c, snapshots):
    """Use only public, complete faces from the pinned versions, never a plate or signed URL."""
    candidates = []
    has_non_pouch = False
    for m in snapshots:
        rank = product_rank(m)
        has_non_pouch = has_non_pouch or rank < 2
        if m.get("schema") == "studio-v1":
            faces = {k: rid for k, rid in m.get("faces", {}).items()
                     if not PLATE.search(k) and rid == "face_" + k}
        else:
            mapping = m.get("faceToBoard", {})
            faces = {}
            for side in ("front", "back"):
                board = m.get("boards", {}).get(mapping.get(side), {})
                if not board.get("blank"):
                    faces[side] = board.get("flat")
        for key, rid in faces.items():
            spec = m.get("resources", {}).get(rid)
            if not spec or not spec.get("bytes") or spec.get("sha256") == (m.get("source") or {}).get("sha256"):
                continue
            name = re.sub("[-_]", "", key.lower())
            if rank == 0 and name.startswith(("pouch", "bag", "carrybag", "handbag")):
                continue
            side = re.sub("^(pouch|carrybag|handbag|bag)", "", name)
            candidates.append((rank, _face_order(side), spec))
    # Exhaust front faces across all gift boxes before considering a back or side.
    for rank, _, spec in sorted(candidates, key=lambda entry: entry[:2]):
        if rank == 2 and has_non_pouch:
            break
        if url := storage.location(c, spec):
            return url + "?x-oss-process=image/resize,m_pad,w_500,h_400,color_F5F5F5/quality,q_92/format,jpg"
    return ""


def share_cover(c, sid):
    rows = c.execute("""SELECT v.manifest FROM design_version v JOIN (
        SELECT issued_version AS vid, 0 AS position FROM design_share WHERE id=?
        UNION ALL SELECT version_id, position FROM design_share_member WHERE share_id=?
    ) versions ON versions.vid=v.id ORDER BY position""", (sid, sid))
    return cover_url(c, (json.loads(row[0]) for row in rows))


def create(store, actor, oid, body):
    raw_ttl = body.get("ttlSeconds")
    if raw_ttl is None:
        permanent = True
        ttl = None
    else:
        permanent = False
        ttl = raw_ttl
        require(type(ttl) is int and 1 <= ttl <= 30 * 86400, "分享时长须为 1 至 2592000 秒")
    token, sid = secrets.token_urlsafe(32), opaque()
    with store.connection(True) as c:
        order = store.order(c, oid)
        require(order["status"] == "published", "设计单已停用", "ORDER_DISABLED", 409)
        vid = store.version(c, oid, body.get("versionId", order["current_version"]))["id"]
        now = int(time.time())
        expires_at = max(PERMANENT_EXPIRES_AT, now + 86400) if permanent else now + ttl
        ciphertext, nonce, key_version = encrypt_token(store, sid, oid, vid, token)
        c.execute("""INSERT INTO design_share(id,order_id,issued_version,token_digest,
                     token_ciphertext,token_nonce,token_key_version,scope,
                     created_by,request_id,created_at,expires_at,is_permanent) VALUES(?,?,?,?,?,?,?,'link',?,?,?,?,?)""",
                  (sid, oid, vid, digest(token), ciphertext, nonce, key_version, actor, opaque(), now, expires_at,
                   1 if permanent else 0))
        members = body.get("versionIds", [])
        require(isinstance(members, list))
        if body.get("wholeBatch") is True:
            require(order["publish_group_id"] and order["customer_id"])
            current = [r[0] for r in c.execute("""SELECT o.current_version FROM design_order o
                JOIN design_version v ON v.id=o.current_version
                WHERE o.customer_id=? AND o.publish_group_id=? ORDER BY product_rank(v.manifest),o.updated_at DESC,o.id""",
                (order["customer_id"], order["publish_group_id"]))]
            require([vid, *members] == current, "批次已更新，请刷新后重试", "VERSION_CONFLICT", 409)
        else:
            require(len(members) <= 19)
        if members:
            require(order["customer_id"] and all(isinstance(v, str) for v in members))
            require(len(set([vid, *members])) == len(members)+1)
            for position, version in enumerate([vid, *members]):
                member = c.execute("""SELECT v.manifest FROM design_version v JOIN design_order o
                    ON v.order_id=o.id WHERE v.id=? AND o.customer_id=? AND o.status='published'""",
                                   (version, order["customer_id"])).fetchone()
                require(member, "请选择同一客户已发布的设计稿")
                projected = preview(json.loads(member["manifest"]))
                require(projected.get("schema") == "studio-v1" and projected["faces"], "套装需要完整的设计面")
                if position:
                    c.execute("INSERT INTO design_share_member VALUES(?,?,?)", (sid, position, version))
        cover = share_cover(c, sid)
        event(c, sid, vid, "create", now)
    return dict(
        shareId=sid,
        versionId=vid,
        versionIds=[vid, *members],
        token=token,
        coverUrl=cover,
        createdAt=now,
        expiresAt=None if permanent else expires_at,
        isPermanent=permanent,
        status="active",
        recoverable=True,
        firstClaim=dict(status="unclaimed", claimedAt=None, authorizedAt=None, authorizedPartyId=None),
    )


def customer_forward_share(store, *, user_id, party_id, openid, oid, version_id=None):
    """Issue or reuse a permanent read-only share locked to the bound customer so friends cannot claim/bind."""
    holder = str(openid or "").strip() or f"customer_owner:{int(party_id)}:{int(user_id)}"
    actor = f"customer:{int(user_id)}"
    with store.connection(True) as c:
        order = store.order(c, oid)
        require(
            order["status"] == "published" and order["customer_id"] is not None and int(order["customer_id"]) == int(party_id),
            "无权转发该设计稿",
            "FORBIDDEN",
            403,
        )
        vid = store.version(c, oid, version_id or order["current_version"])["id"]
        now = int(time.time())
        candidates = c.execute(
            """SELECT s.id,s.issued_version,s.token_digest,s.token_ciphertext,s.token_nonce,
                      s.token_key_version,s.created_at,fc.openid_hmac
               FROM design_share s
               JOIN design_share_first_claim fc ON fc.share_id=s.id
               WHERE s.order_id=? AND s.issued_version=? AND s.scope='link'
                 AND s.created_by=? AND s.revoked_at IS NULL AND s.is_permanent=1
                 AND s.token_ciphertext IS NOT NULL AND s.token_nonce IS NOT NULL
                 AND fc.auth_status='authorized' AND fc.authorized_party_id=?
                 AND NOT EXISTS(SELECT 1 FROM design_share_member m WHERE m.share_id=s.id)
               ORDER BY s.created_at DESC, s.id DESC""",
            (oid, vid, actor, int(party_id)),
        ).fetchall()
        for existing in candidates:
            expected_mac = claim_hmac(store, existing["id"], holder)
            if not existing["openid_hmac"] or not hmac.compare_digest(bytes(existing["openid_hmac"]), expected_mac):
                continue
            try:
                token = decrypt_token(
                    store,
                    existing["id"],
                    oid,
                    vid,
                    existing["token_ciphertext"],
                    existing["token_nonce"],
                    existing["token_key_version"] or TOKEN_KEY_VERSION,
                )
            except Rejected:
                continue
            if hmac.compare_digest(digest(token), bytes(existing["token_digest"])):
                cover = share_cover(c, existing["id"])
                return dict(
                    shareId=existing["id"],
                    versionId=vid,
                    versionIds=[vid],
                    token=token,
                    coverUrl=cover,
                    createdAt=existing["created_at"],
                    expiresAt=None,
                    isPermanent=True,
                    status="active",
                    recoverable=True,
                )

        token, sid = secrets.token_urlsafe(32), opaque()
        expires_at = max(PERMANENT_EXPIRES_AT, now + 86400)
        ciphertext, nonce, key_version = encrypt_token(store, sid, oid, vid, token)
        c.execute(
            """INSERT INTO design_share(id,order_id,issued_version,token_digest,
               token_ciphertext,token_nonce,token_key_version,scope,
               created_by,request_id,created_at,expires_at,is_permanent)
               VALUES(?,?,?,?,?,?,?,'link',?,?,?,?,1)""",
            (sid, oid, vid, digest(token), ciphertext, nonce, key_version, actor, opaque(), now, expires_at),
        )
        mac = claim_hmac(store, sid, holder)
        c.execute(
            """INSERT INTO design_share_first_claim
               (share_id,openid_hmac,claimed_at,auth_status,authorized_at,authorized_user_id,authorized_party_id,updated_at)
               VALUES(?,?,?,'authorized',?,?,?,?)""",
            (sid, mac, now, now, int(user_id), int(party_id), now),
        )
        event(c, sid, vid, "create", now)
        _audit(c, sid, "authorize", actor=actor, detail={"partyId": int(party_id), "source": "customer_forward"}, now=now)
        cover = share_cover(c, sid)
    return dict(
        shareId=sid,
        versionId=vid,
        versionIds=[vid],
        token=token,
        coverUrl=cover,
        createdAt=now,
        expiresAt=None,
        isPermanent=True,
        status="active",
        recoverable=True,
    )


def event(c, sid, vid, action, now):
    c.execute("INSERT INTO design_share_event(share_id,version_id,action,occurred_at) VALUES(?,?,?,?)",
              (sid, vid, action, now))


def listing(store, oid, page, size, *, active_only=False):
    with store.connection() as c:
        c.execute("BEGIN")
        order = store.order(c, oid)
        now = time.time()
        where = ["s.order_id=?", "s.scope='link'"]
        params = [oid]
        if active_only:
            if order["status"] != "published":
                return dict(items=[], total=0, page=page, pageSize=size)
            where.append("s.revoked_at IS NULL")
            where.append("(s.is_permanent=1 OR s.expires_at>?)")
            params.append(now)
            where.append("""NOT EXISTS(SELECT 1 FROM design_share_member m JOIN design_version v ON v.id=m.version_id
                            JOIN design_order o ON o.id=v.order_id WHERE m.share_id=s.id
                            AND o.status!='published')""")
        where_sql = " WHERE " + " AND ".join(where)
        total = c.execute("SELECT count(*) FROM design_share s" + where_sql, params).fetchone()[0]
        rows = c.execute("""SELECT s.id AS shareId,s.issued_version AS versionId,s.created_at AS createdAt,
                            EXISTS(SELECT 1 FROM design_share_member m JOIN design_version v ON v.id=m.version_id
                                   JOIN design_order o ON o.id=v.order_id WHERE m.share_id=s.id
                                   AND o.status!='published') AS member_disabled,
                            s.expires_at AS expires_at,s.is_permanent AS is_permanent,s.revoked_at AS revokedAt,
                            (s.token_ciphertext IS NOT NULL AND s.token_nonce IS NOT NULL) AS recoverable,
                            (SELECT confirmed_at FROM design_share_confirmation
                             WHERE share_id=s.id) AS confirmedAt,
                            fc.auth_status AS claim_status,
                            fc.claimed_at AS claimed_at,
                            fc.authorized_at AS authorized_at,
                            fc.authorized_party_id AS authorized_party_id
                            FROM design_share s
                            LEFT JOIN design_share_first_claim fc ON fc.share_id=s.id""" + where_sql + """
                            ORDER BY s.created_at DESC,s.id LIMIT ? OFFSET ?""", [*params, size, (page-1)*size])
        items = []
        for row in rows:
            permanent = _is_permanent(row)
            status = ("revoked" if row["revokedAt"] is not None else
                      "expired" if _is_expired(row, now) else
                      "disabled" if order["status"] != "published" or row["member_disabled"] else "active")
            items.append(dict(
                shareId=row["shareId"],
                versionId=row["versionId"],
                versionIds=_share_version_ids(c, row["shareId"], row["versionId"]),
                createdAt=row["createdAt"],
                expiresAt=_public_expires_at(row),
                isPermanent=permanent,
                revokedAt=row["revokedAt"],
                confirmedAt=row["confirmedAt"],
                status=status,
                recoverable=bool(row["recoverable"]),
                firstClaim=_first_claim_summary(row),
                coverUrl=share_cover(c, row["shareId"]),
            ))
    return dict(items=items, total=total, page=page, pageSize=size)


def reveal(store, actor, oid, sid):
    with store.connection(True) as c:
        row = c.execute("""SELECT s.id,s.order_id,s.issued_version,s.token_digest,
                                  s.token_ciphertext,s.token_nonce,s.token_key_version,
                                  s.created_at,s.expires_at,s.is_permanent,s.revoked_at,o.status AS order_status,
                                  r.confirmed_at
                           FROM design_share s
                           JOIN design_order o ON o.id=s.order_id
                           LEFT JOIN design_share_confirmation r ON r.share_id=s.id
                           WHERE s.id=? AND s.order_id=? AND s.scope='link'""", (sid, oid)).fetchone()
        require(row, "分享不存在", "SHARE_NOT_FOUND", 404)
        require(row["revoked_at"] is None, "分享已撤销，不会自动重开", "SHARE_REVOKED", 410)
        now = int(time.time())
        require(not _is_expired(row, now), "分享已过期，请重新生成", "SHARE_EXPIRED", 410)
        require(row["order_status"] == "published", "设计稿已停用", "SHARE_DISABLED", 410)
        members(c, sid)
        if row["token_ciphertext"] is None or row["token_nonce"] is None:
            raise Rejected("历史分享仅存哈希摘要，无法找回原口令，请另签新分享卡（原链接仍有效至到期）",
                           "LEGACY_TOKEN_UNRECOVERABLE", 409)
        token = decrypt_token(
            store,
            sid,
            oid,
            row["issued_version"],
            row["token_ciphertext"],
            row["token_nonce"],
            row["token_key_version"] or TOKEN_KEY_VERSION,
        )
        if not hmac.compare_digest(digest(token), bytes(row["token_digest"])):
            raise Rejected("分享口令校验失败，请另签新分享卡", "TOKEN_DECRYPT_FAILED", 500)
        _audit(c, sid, "reveal", actor=actor, now=now)
        cover = share_cover(c, sid)
        version_ids = _share_version_ids(c, sid, row["issued_version"])
    return dict(
        shareId=sid,
        versionId=row["issued_version"],
        versionIds=version_ids,
        token=token,
        coverUrl=cover,
        createdAt=row["created_at"],
        expiresAt=_public_expires_at(row),
        isPermanent=_is_permanent(row),
        confirmedAt=row["confirmed_at"],
        status="active",
        recoverable=True,
    )


def _active_share_by_token(c, token):
    require(isinstance(token, str) and re.fullmatch(r"[A-Za-z0-9_-]{43}", token),
            "分享不存在，请检查链接", "SHARE_NOT_FOUND", 404)
    row = c.execute("""SELECT s.id,s.order_id,s.issued_version,s.revoked_at,s.expires_at,s.is_permanent,
                              o.status AS order_status,o.customer_id,o.customer
                       FROM design_share s
                       JOIN design_order o ON o.id=s.order_id
                       WHERE s.scope='link' AND s.token_digest=?""", (digest(token),)).fetchone()
    require(row, "分享不存在，请检查链接", "SHARE_NOT_FOUND", 404)
    require(row["revoked_at"] is None, "分享已撤销，请联系分享人", "SHARE_REVOKED", 410)
    require(not _is_expired(row), "分享已过期，请联系分享人", "SHARE_EXPIRED", 410)
    require(row["order_status"] == "published", "设计稿已停用，请联系分享人", "SHARE_DISABLED", 410)
    members(c, row["id"])
    return row


def claim_first_external(store, token, openid, *, is_internal=False):
    require(isinstance(openid, str) and bool(openid.strip()), "缺少微信身份标识", "INVALID_INPUT", 400)
    openid = openid.strip()
    if is_internal:
        with store.connection() as c:
            row = _active_share_by_token(c, token)
            return dict(
                shareId=row["id"],
                isInternal=True,
                isFirstExternal=False,
                showAuthButton=False,
                authStatus="internal",
                hasCustomer=bool(row["customer_id"]),
            )
    with store.connection(True) as c:
        row = _active_share_by_token(c, token)
        sid = row["id"]
        now = int(time.time())
        mac = claim_hmac(store, sid, openid)
        existing = c.execute("SELECT openid_hmac FROM design_share_first_claim WHERE share_id=?", (sid,)).fetchone()
        newly_claimed = False
        if existing is None:
            c.execute(
                """INSERT INTO design_share_first_claim
                   (share_id,openid_hmac,claimed_at,auth_status,updated_at)
                   VALUES(?,?,?,'claimed',?)
                   ON CONFLICT(share_id) DO NOTHING""",
                (sid, mac, now, now),
            )
            newly_claimed = True
        claim_row = c.execute(
            """SELECT openid_hmac,auth_status,claimed_at,authorized_at,authorized_user_id,authorized_party_id
               FROM design_share_first_claim WHERE share_id=?""",
            (sid,),
        ).fetchone()
        is_first = bool(claim_row and claim_row["openid_hmac"] and hmac.compare_digest(bytes(claim_row["openid_hmac"]), mac))
        if newly_claimed and is_first:
            _audit(c, sid, "claim", actor="external", now=now)
        has_customer = bool(row["customer_id"])
        if is_first:
            auth_status = "authorized" if claim_row["auth_status"] == "authorized" else "pending"
            return dict(
                shareId=sid,
                isInternal=False,
                isFirstExternal=True,
                showAuthButton=True,
                authStatus=auth_status,
                hasCustomer=has_customer,
                authorizedAt=claim_row["authorized_at"],
            )
        return dict(
            shareId=sid,
            isInternal=False,
            isFirstExternal=False,
            showAuthButton=False,
            authStatus="locked_other",
            hasCustomer=has_customer,
        )


def verify_first_claim_for_authorize(store, token, openid):
    require(isinstance(openid, str) and bool(openid.strip()), "缺少微信身份标识", "INVALID_INPUT", 400)
    openid = openid.strip()
    with store.connection() as c:
        row = _active_share_by_token(c, token)
        sid = row["id"]
        customer_id = row["customer_id"]
        require(isinstance(customer_id, int) and customer_id > 0,
                "当前设计稿未关联客户，暂不支持一键授权，请联系设计师", "DESIGN_NO_CUSTOMER", 400)
        claim_row = c.execute(
            "SELECT openid_hmac,auth_status FROM design_share_first_claim WHERE share_id=?",
            (sid,),
        ).fetchone()
        mac = claim_hmac(store, sid, openid)
        is_first = bool(claim_row and claim_row["openid_hmac"] and hmac.compare_digest(bytes(claim_row["openid_hmac"]), mac))
        require(is_first, "仅首位外部点开者可一键授权，如需授权请联系设计师重发分享", "FIRST_CLAIM_REQUIRED", 403)
        return dict(
            shareId=sid,
            orderId=row["order_id"],
            customerId=int(customer_id),
            customerName=row["customer"],
        )


def mark_claim_authorized(store, sid, openid, *, user_id, party_id):
    with store.connection(True) as c:
        now = int(time.time())
        mac = claim_hmac(store, sid, openid)
        c.execute(
            """UPDATE design_share_first_claim
               SET auth_status='authorized',
                   authorized_at=COALESCE(authorized_at, ?),
                   authorized_user_id=?,
                   authorized_party_id=?,
                   updated_at=?
               WHERE share_id=? AND openid_hmac=?""",
            (now, int(user_id), int(party_id), now, sid, mac),
        )
        _audit(c, sid, "authorize", actor=f"user:{int(user_id)}", detail={"partyId": int(party_id)}, now=now)
        row = c.execute("SELECT authorized_at FROM design_share_first_claim WHERE share_id=?", (sid,)).fetchone()
    return row["authorized_at"] if row else now


def revoke(store, actor, oid, sid):
    with store.connection(True) as c:
        row = c.execute("""SELECT issued_version,revoked_at FROM design_share
                           WHERE id=? AND order_id=? AND scope='link'""", (sid, oid)).fetchone()
        require(row, "分享不存在", "SHARE_NOT_FOUND", 404)
        when = row["revoked_at"]
        if when is None:
            when = int(time.time())
            c.execute("UPDATE design_share SET revoked_at=?,revoked_by=? WHERE id=?", (when, actor, sid))
            event(c, sid, row["issued_version"], "revoke", when)
    return dict(shareId=sid, status="revoked", revokedAt=when)


def confirm(store, token, version, terms_version=None):
    require(terms_version in (None, "v1"), "请重新打开并核对定稿条款")
    snapshots = []
    sid, _, manifest = resolve(store, token=token, bundle=snapshots)
    if any(m.get("templateId") == CUSTOM_BOX for m in snapshots):
        require(terms_version == "v1", "请先核对自定义礼盒条款")
    require(manifest.get("schema") != "studio-v1" or manifest["faces"], "缺少完整平面预览图，无法确认定稿")
    require(version == manifest["versionId"], "请重新打开对应版本", "VERSION_CONFLICT", 409)
    with store.connection(True) as c:
        now = int(time.time())
        row = c.execute("""SELECT 1 FROM design_share s JOIN design_order o ON o.id=s.order_id
                           WHERE s.id=? AND s.issued_version=? AND s.revoked_at IS NULL
                           AND (s.is_permanent=1 OR s.expires_at>?) AND o.status='published'""", (sid, version, now)).fetchone()
        require(row, "分享已失效", "SHARE_DISABLED", 410)
        members(c, sid)
        c.execute("""INSERT INTO design_share_confirmation
                     (share_id, confirmed_at, terms_version, terms_accepted) VALUES(?,?,?,?)
                     ON CONFLICT(share_id) DO NOTHING""", (sid, now, terms_version, int(terms_version is not None)))
        receipt = c.execute("""SELECT confirmed_at, terms_version FROM design_share_confirmation
                               WHERE share_id=?""", (sid,)).fetchone()
    return dict(versionId=version, confirmedAt=receipt["confirmed_at"], termsVersion=receipt["terms_version"])


def members(c, sid):
    rows = c.execute("""SELECT v.manifest,o.status FROM design_share_member m
        JOIN design_version v ON v.id=m.version_id JOIN design_order o ON o.id=v.order_id
        WHERE m.share_id=? ORDER BY m.position""", (sid,)).fetchall()
    require(all(r["status"] == "published" for r in rows), "设计稿已停用", "SHARE_DISABLED", 410)
    return [json.loads(r["manifest"]) for r in rows]


def resolve(store, *, token=None, sid=None, bundle=None, version=None, meta=None):
    if sid is None:
        require(isinstance(token, str) and re.fullmatch(r"[A-Za-z0-9_-]{43}", token),
                "分享不存在，请检查链接", "SHARE_NOT_FOUND", 404)
        clause, value = "s.token_digest=?", digest(token)
    else:
        # Only after verifying a signed resource URL.
        clause, value = "s.id=?", sid
    with store.connection() as c:
        c.execute("BEGIN")
        row = c.execute("""SELECT s.id,s.revoked_at,s.expires_at,s.is_permanent,o.status,o.customer,v.manifest,
                           r.confirmed_at AS confirmed, r.terms_version
                           FROM design_share s JOIN design_order o ON o.id=s.order_id
                           LEFT JOIN design_share_confirmation r ON r.share_id=s.id
                           JOIN design_version v ON v.order_id=o.id AND v.id=s.issued_version
                           WHERE s.scope='link' AND """+clause, (value,)).fetchone()
        extra = members(c, row["id"]) if row and not row["revoked_at"] and not _is_expired(row) else []
    require(row, "分享不存在，请检查链接", "SHARE_NOT_FOUND", 404)
    require(row["revoked_at"] is None, "分享已撤销，请联系分享人", "SHARE_REVOKED", 410)
    require(not _is_expired(row), "分享已过期，请联系分享人", "SHARE_EXPIRED", 410)
    require(row["status"] == "published", "设计稿已停用，请联系分享人", "SHARE_DISABLED", 410)
    # Confirmation belongs only to this link and its immutable version.
    snapshots = [json.loads(row["manifest"]), *extra]
    if bundle is not None:
        bundle.extend(snapshots)
    selected = next((m for m in snapshots if m["versionId"] == version), None) if version else snapshots[0]
    resource(selected)
    manifest = preview(selected)
    if row["confirmed"]:
        manifest.update(confirmedAt=row["confirmed"], termsVersion=row["terms_version"])
    if meta is not None:
        meta["customerName"] = clean_customer_name(row["customer"], selected)
        meta["isPermanent"] = _is_permanent(row)
    return row["id"], _public_expires_at(row), manifest


def pick(data, fields):
    return {k: data[k] for k in fields.split() if k in data}


def placement(data):
    return dict(sheets=[pick(s, "id size") for s in data.get("sheets", [])],
                placements=[pick(p, "face sheet matrix") for p in data.get("placements", [])])


def bag_preview(bag, allowed):
    carry = pick(bag, "version enabled printed mode body board size outline units generator margins faceToBoard")
    if not bag["enabled"]:
        return carry
    carry.update(placement(bag))
    carry["boards"] = boards(bag["boards"], allowed)
    for key, fields in (("dimensions", "width height depth"), ("extra", "width height depth"),
                        ("closedBox", "length width height"), ("strap", "type width length color metal"),
                        ("finish", "mode roughness metalness"), ("handle", "bandWidth length diameter")):
        if key in bag:
            carry[key] = pick(bag[key], fields)
    if "avoid" in bag:
        carry["avoid"] = dict(bottomCreaseY=bag["avoid"]["bottomCreaseY"],
                              hardware=[pick(h, "x y radius") for h in bag["avoid"]["hardware"]])
    # Legacy bag source describes UV coordinates, never a file descriptor.
    source = carry["source"] = pick(bag["source"], "node mesh primitive material hex")
    source["basis"] = {k: pick(v, "center right up") for k, v in bag["source"].get("basis", {}).items()
                       if re.fullmatch(r"uv[0-9]*", k)}
    return carry


def _face_order(key):
    name = key.lower().replace("_", "").replace("-", "")
    if name.startswith(("bag", "carrybag", "handbag")):
        side = re.sub(r"^(carrybag|handbag|bag)", "", name)
        return {"front": 3, "back": 4}.get(side, 5)
    return {"front": 0, "back": 1}.get(name, 2)


def display_title(m):
    """Compose public text from the frozen snapshot before projecting away Studio metadata."""
    def label(value):
        return value.strip() if isinstance(value, str) else ""

    def field(obj, key):
        return label(obj.get(key)) if isinstance(obj, dict) else ""

    def contains(text, part):
        # Ignore spacing within a label, but keep "款式 1" distinct from "款式 10".
        pattern = r"\s*".join(map(re.escape, re.findall(r"\d+|[^\d\s]", part)))
        if part[-1].isdigit():
            pattern += r"(?!\d)"
        return re.search(pattern, text)

    product = m.get("productPreview") or {}
    template = m.get("templateId") or ""
    name = field(product, "title")
    parts = [label(m.get("title"))]
    structured = (name and m.get("schema") == "studio-v1" and template != CUSTOM_BOX
                  and not product.get("isCustom2d") and not m.get("alias"))
    if structured:
        parts = [name]
        sku = m.get("sku") or {}
        if m.get("product_kind") == "pouch" or template.startswith("pouch:") or product.get("packageType") == "pouch":
            color = (field(m.get("pouch_color"), "name") or field(sku.get("pouch_color"), "name")
                     or field(product.get("pouch_color"), "name"))
        else:
            color = (field(sku, "label") or field(product, "color") or field(product.get("color"), "label")
                     or field(m.get("color"), "label"))
        for part in (color, label(m.get("style_group_name") or m.get("styleGroupName"))):
            if part and not any(contains(previous, part) for previous in parts):
                parts.append(part)

    quantity = m.get("planned_quantity")
    unit = label(m.get("planned_unit"))
    if type(quantity) is int and quantity > 0 and (structured or unit):
        # A style number alone is not a quantity. Match a bare number only as its own segment.
        text = " · ".join(parts)
        if not (re.search(r"\d+\s*(?:套|个)", text) or re.search(rf"(?:^|·)\s*{quantity}$", text)):
            parts.append(f"{quantity} {unit}".strip())
    return " · ".join(filter(None, parts))


def preview(m):
    """Project both metadata and allowed downloads from the same immutable snapshot."""
    out = pick(m, "title versionId versionNo publishedAt planned_quantity planned_unit product_kind dimensions")
    out["displayTitle"] = display_title(m)
    if "dimensions" in (m.get("productPreview") or {}):
        out["dimensions"] = m["productPreview"]["dimensions"]
    allowed = {}
    if m.get("schema") == "studio-v1":
        resource(m.get("faces"))
        m = viewer_manifest(m)
        out.update(pick(m, "schema templateId designRevision render3d faces"))
        resource(m.get("render3d") in (None, "render3d") and all(
            re.fullmatch(r"[A-Za-z][A-Za-z0-9_-]{0,47}", k) and v == "face_"+k
            for k, v in m["faces"].items()))
        out["faces"] = {key: m["faces"][key] for key in sorted(m["faces"], key=_face_order)}
        allowed = dict.fromkeys(out["faces"].values(), "image/png")
        if m.get("pouchFlat") == "pouch_flat":
            out["pouchFlat"] = "pouch_flat"
            allowed["pouch_flat"] = "image/png"
        if m.get("render3d"):
            allowed["render3d"] = "image/png"
        if "proof3d" in m:
            out["proof3d"] = m["proof3d"]
            allowed.update(dict.fromkeys(layer_ids(m["proof3d"]), "image/png"))
        if m.get("productPreview"):
            out["productPreview"] = pick(m["productPreview"], "title dimensions image names hasModel")
            if m["productPreview"].get("schemaVersion") == 4:
                out["productPreview"].update(pick(m["productPreview"], PACKAGING_V4_FIELDS))
            if m.get("templateId") == CUSTOM_BOX:
                out["productPreview"].update(isCustom2d=True, hasModel=False, faces=out["faces"])
    else:
        resource(m.get("schemaVersion") == 1)
        out.update(pick(m, "schemaVersion boxLabel cover mode faceToBoard"))
        out["color"] = pick(m["color"], "label skuKey hex indices overrides")
        out["model"] = pick(m["model"], "schemaVersion modelSha256 assetId templateRevision glb closedAt durationSec defaultPose autoOpen autoRotate")
        out["finish"] = pick(m["finish"], "uvHeightMm uvGlossPct manualGrainPct autoOpacityPct "
                                          "grainContrast manualStrengthBaked multiplyOpacityBaked")
        render = out["render"] = pick(m["render"], "engine renderRevision profile environment")
        render["environmentMeta"] = pick(m["render"]["environmentMeta"],
            "version three environment sigma size width height rawBytes compressedBytes sha256")
        layout = out["layout"] = pick(m["layout"], "version")
        layout.update(placement(m["layout"]))
        layout["surfaces"] = []
        for face in m["layout"].get("surfaces", []):
            if out["model"].get("schemaVersion") == 4:
                layout["surfaces"].append(dict(face, board=[face["widthMm"], face["heightMm"]]))
                continue
            surface = pick(face, "id board outline holes")
            surface["binding"] = pick(face["binding"], "node mesh primitive nodeName space units center right up normal")
            layout["surfaces"].append(surface)
        allowed = {"model": "model/gltf-binary", "profile": "application/json",
                   "environment": "application/octet-stream"}
        out["boards"] = boards(m["boards"], allowed)
        if "carryBag" in m:
            out["carryBag"] = bag_preview(m["carryBag"], allowed)
    resources = out["resources"] = {}
    for rid, mime in allowed.items():
        spec = m["resources"].get(rid)
        if spec is None and rid in ("profile", "environment"):
            continue
        resource(spec and spec["mime"] == mime and re.fullmatch("[0-9a-f]{64}", spec["sha256"])
                 and spec["sha256"] != (m.get("source") or {}).get("sha256"))
        resources[rid] = pick(spec, "mime sha256 bytes width height")
    if "faces" in out:
        out["face_shas"] = {key: resources[rid]["sha256"] for key, rid in out["faces"].items()}
    return out


def boards(mapping, allowed):
    result = {}
    for name, board in mapping.items():
        result[name] = pick(board, "sizeMm blank art flat mask multiply")
        for slot in ("art", "flat", "mask", "multiply"):
            rid = board.get(slot)
            if rid:
                resource(rid == name+slot.capitalize())
                allowed[rid] = "image/png"
    return result


def public_bag(bag):
    """Only expose physical rendering fields, never the proof layout or studio metadata."""
    if not isinstance(bag, dict):
        return None
    result = {}
    for key, fields in (("dimensions", "width height depth"), ("extra", "width height depth"),
                        ("strap", "type width length color metal"), ("finish", "mode roughness metalness")):
        if not isinstance(bag.get(key), dict):
            return None
        result[key] = pick(bag[key], fields)
    if "body" in bag:
        result["body"] = bag["body"]
    # Revalidate even pinned data. Partial or malformed legacy settings use the size fallback.
    from src.services.business.model_proof import validate_bag
    try:
        validate_bag(dict(result, margins=[0]*4, version=1))
    except ValueError:
        return None
    return result


def suite_bag(product):
    saved = public_bag(product.get("bag"))
    if saved:
        return saved
    size = product.get("dimensions")
    if isinstance(size, list) and len(size) == 3 and all(type(n) in (int, float) and 0 < n <= 1000 for n in size):
        # Stand the closed tea box upright. Allow 15 mm across its length,
        # 30 mm above its width and 10 mm around its thickness, as in Studio.
        from src.services.business.studio_design import default_bag
        return public_bag(default_bag(size))
    # Older snapshots may only have a GLB. The viewer measures its closed pose.
    return None


def suite_colors(config, key=None):
    """Only the selected SKU's public inputs. Missing indices enable legacy name matching."""
    indices = config.get("material_indices")
    if indices is None and type(config.get("material_index")) is int:
        indices = [config["material_index"]]
    selected = [n for n in indices if type(n) is int and n >= 0] if isinstance(indices, list) else None
    overrides = config.get("material_colors") or {}
    if key is not None and isinstance(overrides, dict):
        overrides = overrides.get(key, {})
    result = dict(material_indices=selected, material_colors={})
    if isinstance(overrides, dict):
        for i in selected or []:
            color = overrides.get(str(i))
            if isinstance(color, str) and re.fullmatch("#[a-fA-F0-9]{6}", color):
                result["material_colors"][str(i)] = color.upper()
    lining = config.get("lining")
    if isinstance(lining, dict) and isinstance(lining.get("indices"), list):
        color = lining.get("color")
        fixed = [i for i in lining["indices"] if type(i) is int and i >= 0 and i not in (selected or [])]
        if fixed and isinstance(color, str) and re.fullmatch("#[a-fA-F0-9]{6}", color):
            result["lining"] = dict(indices=fixed, color=color.upper())
    colors = config.get("sku_colors")
    base = colors.get(key) if key is not None and isinstance(colors, dict) else config.get("base_color_hex")
    if isinstance(base, str) and re.fullmatch("#[a-fA-F0-9]{6}", base):
        result["base_color_hex"] = base.upper()
    return result


PACKAGING_FIELDS = "schemaVersion packageType sealStyle designRegions size_mm frontAxis flat_mm gusset_mm fin"


PACKAGING_V4_FIELDS = (PACKAGING_FIELDS + " designAreas animations contractRevision modelSha256 modelLayout"
                       " assetId designRevision seriesKey specKey designRegionVersion insertCount playOnce"
                       " paperFinish liningBase faceSheets printedFaces compositePreviews")


def packaging(row):
    from src.services.business import model_proof, pouch
    _, family = pouch.unpack(model_proof.decode(row.get("materials_json"), []))
    if family.get("schemaVersion") == 4:
        return dict(pick(family, PACKAGING_V4_FIELDS), animations=family.get("animations", {}),
                    modelSha256=row.get("sha256"), assetId=row.get("model_id", row.get("id")))
    if family.get("schemaVersion") != 3:
        return {}
    return pick(family, PACKAGING_FIELDS)


def suite_model(db, raw, product, *, confirmed=False):
    """Keep each live or archived asset together with its own selected SKU."""
    from src.services.business.model_proof import decode
    if raw.get("templateId") == CUSTOM_BOX:
        return dict(glb_url="")
    archived = suite_colors(product)
    if archived["material_indices"] is None:
        archived = suite_colors(raw)
    if product.get("schemaVersion") == 3:
        archived.update(pick(product, PACKAGING_FIELDS))
    archived["glb_url"] = product.get("glb_url", "") if product.get("hasModel") else ""
    archived["base_color_hex"] = (product.get("base_color_hex") or raw.get("base_color_hex")
                                  or product.get("colorHex") or "#ffffff")
    if product.get("schemaVersion") == 4:
        archived.update(pick(product, PACKAGING_V4_FIELDS))
        if not archived.get("modelLayout") or not re.fullmatch("[a-f0-9]{64}", archived.get("modelSha256") or ""):
            archived["glb_url"] = ""
        return archived
    if (not confirmed and archived.get("schemaVersion") == 3 and archived.get("packageType") == "pouch"
            and archived["material_indices"] == list(range(6))):
        from src.services.business.making_pouches import STANDARD_ASSETS
        # These exact immutable objects have a separate right gusset UV on film slot 7.
        if any(archived["glb_url"] == f"https://img.513sjbz.com/product_models/20261229/{stem}.glb"
               for stem, _ in STANDARD_ASSETS.values()):
            archived["material_indices"] = [*archived["material_indices"], 7]
    match = re.fullmatch(r"spu:([1-9][0-9]{0,17})", raw.get("templateId", ""))
    if not match or db is None:
        return archived
    sku = raw.get("sku") or {}
    key = str(sku.get("id") or sku.get("skuId") or "")
    by_id = re.fullmatch(r"[1-9][0-9]{0,17}", key)
    rows = db.query(f"""SELECT a.url, b.model_config, s.id AS sku_id, a.materials_json
        FROM product_model_binding b JOIN product_model_asset a ON a.id=b.model_asset_id
        JOIN product_spu sp ON sp.id=b.spu_id JOIN product_sku s ON s.spu_id=sp.id
        WHERE b.spu_id=%s AND a.deleted_at IS NULL AND sp.deleted_at IS NULL AND sp.status='active'
        AND s.deleted_at IS NULL AND s.status='active' AND s.is_listed=1
        AND {"s.id" if by_id else "s.sku_no"}=%s LIMIT 1""",
        (int(match[1]), int(key) if by_id else raw.get("productCode", "")))
    if not rows or not (rows[0]["url"] or "").startswith("https://"):
        return archived
    row = rows[0]
    config = decode(row["model_config"], {})
    colors = suite_colors(config, str(row["sku_id"])) if isinstance(config, dict) else {}
    meta = packaging(row)
    if meta.get("schemaVersion") == 4:
        return archived  # Older orders have no association with this asset.
    if "base_color_hex" not in colors:
        if not meta:
            return archived
        colors["base_color_hex"] = archived["base_color_hex"]
    return dict(colors, glb_url=row["url"], **meta)


def frozen_lighting(proof):
    from src.services.business import model_render
    if isinstance(proof, dict) and proof.get("lighting"):
        try:
            return model_render.normalize(proof["lighting"])
        except ValueError:
            return None


def build_styles(snapshots, sign_item, db=None, *, confirmed=False):
    """Build V3 suite styles from studio-v1 snapshots; skip legacy or plate-only versions."""
    from src.services.business import model_render
    current = None
    styles = {}
    for i, raw in enumerate(sorted(snapshots, key=product_rank)):
        if raw.get("schema") != "studio-v1" or not raw.get("faces"):
            continue
        item = preview(raw)
        if not item["faces"]:
            continue
        sign_item(item)
        if item.get("pouchFlat"):
            flat = item["resources"]["pouch_flat"]
            item.update(pouch_flat_url=flat["url"], pouch_flat_thumb_url=flat.get("thumbnailUrl", flat["url"]))
        product = raw.get("productPreview") or {}
        model = suite_model(db, raw, product, confirmed=confirmed)
        lighting = frozen_lighting(raw.get("proof")) or frozen_lighting(product.get("proof"))
        if model.get("schemaVersion") in (3, 4):
            lighting = None
        if not lighting and current is None:
            current = model_render.read(db)["current"] if db is not None else model_render.normalize(model_render.DEFAULT)
        group = raw.get("style_group_name") or ""
        item.update(
            style_group_name=group,
            product_kind=raw.get("product_kind") or ("", "bag", "pouch")[product_rank(raw)],
            bag_diff_sides=bool(raw.get("bag_diff_sides", False)),
            pouch_shared_side=raw.get("pouch_shared_side") is not False,
            has_3d_model=bool(model["glb_url"]),
            **model,
            lighting=lighting or current,
            face_urls={k: item["resources"][v]["url"] for k, v in item["faces"].items()},
        )
        if item["face_urls"].get("bagFront") or item["face_urls"].get("bagBack"):
            if bag := suite_bag(product):
                item["bag"] = bag
        # The first item leads the style. Each model keeps its own title when switching.
        style = styles.setdefault(group or i, dict(name=group or item["title"],
                                                  displayTitle=item["displayTitle"], items=[]))
        style["items"].append(item)
    return list(styles.values())
