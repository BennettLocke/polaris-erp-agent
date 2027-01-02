"""Actor-scoped proof of PNG verification, separate from global OSS deduplication."""

import re
import time

from . import storage
from .archive import encode, opaque, require, text


def scope(spec):
    if "proof_request" in spec:
        return "proof3d", spec["proof_session"] or "", spec["proof_request"]
    return "design", "", ""


def record_verified(c, actor, spec, url, mode):
    c.execute(
        """INSERT INTO studio_verified_png
        (actor,sha256,purpose,proof_session,proof_request,object_key,size,width,height,mode)
        VALUES(?,?,?,?,?,?,?,?,?,?)
        ON CONFLICT(actor,sha256,purpose,proof_session,proof_request) DO UPDATE SET
          object_key=excluded.object_key, size=excluded.size, width=excluded.width,
          height=excluded.height, mode=excluded.mode""",
        (
            actor,
            spec["sha256"],
            *scope(spec),
            url.removeprefix(storage.DOMAIN + "/"),
            spec["bytes"],
            spec["width"],
            spec["height"],
            mode,
        ),
    )


def receipt_data(uid, expires, spec, url):
    receipt = dict(uploadId=uid, expiresAt=expires, **spec)
    if "proof_request" in spec:
        receipt.pop("proof_session")
        receipt.pop("proof_mode")
        receipt.update(purpose="proof3d", requestId=receipt.pop("proof_request"))
    elif url:
        receipt["url"] = url
    return receipt


def parse_items(body, session_id):
    items = body.get("items") if isinstance(body, dict) else None
    require(
        isinstance(items, list) and 1 <= len(items) <= 256, "请一次提交 1 至 256 项"
    )
    groups = {}
    output = []
    for i, item in enumerate(items):
        require(isinstance(item, dict))
        digest, size, purpose = (item.get(k) for k in ("sha256", "bytes", "purpose"))
        require(isinstance(digest, str) and re.fullmatch("[0-9a-f]{64}", digest))
        require(type(size) is int and 0 < size <= 20 * 1024 * 1024)
        require(purpose in ("design", "proof3d"), "上传用途无效")
        for field in ("width", "height"):
            if field in item:
                require(type(item[field]) is int and 0 < item[field] <= 16384)
        if "filename" in item:
            require(
                isinstance(item["filename"], str)
                and re.fullmatch(
                    r"[^/\\\x00-\x1f]{1,236}\.png", item["filename"], re.IGNORECASE
                )
            )
        require(item.get("mime", storage.PNG) == storage.PNG)
        proof = purpose == "proof3d"
        request_id = text(item.get("requestId")) if proof else ""
        if proof:
            require(
                session_id and item.get("proofSession", session_id) == session_id,
                "分层资源不属于当前会话",
                "FORBIDDEN",
                403,
            )
        else:
            require("proofSession" not in item)
        result = {"sha256": digest, "needed": True}
        if "key" in item:
            text(item["key"], 128)
            result["key"] = item["key"]
        output.append(result)
        # A retry or another face can use the same upload only within this scope.
        group = groups.setdefault(
            (digest, purpose, session_id if proof else "", request_id), []
        )
        if group:
            require(group[0][0]["bytes"] == size, "相同图片的字节数不一致")
            result["duplicateOf"] = group[0][1]
        group.append((item, i))
    return groups, output


def prepare(c, actor, groups, output):
    now = int(time.time())
    c.execute("DELETE FROM studio_upload WHERE expires<=?", (now,))
    for identity, members in groups.items():
        digest, purpose, session, request_id = identity
        row = c.execute(
            """SELECT v.*, o.url, u.spec, u.expires
            FROM studio_verified_png v
            JOIN object_storage o ON o.sha256=v.sha256 AND o.object_key=v.object_key
                AND o.size=v.size AND o.mime='image/png'
            LEFT JOIN studio_upload u ON u.id=v.prepared_id AND u.actor=v.actor
            WHERE v.actor=? AND v.sha256=? AND v.purpose=? AND v.proof_session=? AND v.proof_request=?""",
            (actor, *identity),
        ).fetchone()
        if not row or not storage.canonical(digest, row["object_key"], row["url"]):
            continue
        if any(
            item["bytes"] != row["size"]
            or any(item.get(k, row[k]) != row[k] for k in ("width", "height"))
            for item, _ in members
        ):
            continue
        spec = {
            "sha256": digest,
            "bytes": row["size"],
            "mime": storage.PNG,
            "width": row["width"],
            "height": row["height"],
        }
        if purpose == "proof3d":
            spec.update(
                proof_request=request_id, proof_session=session, proof_mode=row["mode"]
            )
        uid, expires = row["prepared_id"], row["expires"]
        raw = encode(spec)
        if row["spec"] != raw or expires <= now + 60:
            uid, expires = opaque(), now + 3600
            c.execute(
                "INSERT INTO studio_upload VALUES(?,?,?,?)", (uid, actor, expires, raw)
            )
            c.execute(
                """UPDATE studio_verified_png SET prepared_id=?
                WHERE actor=? AND sha256=? AND purpose=? AND proof_session=? AND proof_request=?""",
                (uid, actor, *identity),
            )
        receipt = receipt_data(uid, expires, spec, row["url"])
        for _, index in members:
            output[index].update(needed=False, **receipt)
    return {"items": output}
