"""Design cases: source files are conversion inputs only, never persisted assets."""
import logging
import os
import re
import shutil
import tempfile
import threading
import time
import uuid
from io import BytesIO
from pathlib import Path

from PIL import Image
from cryptography.hazmat.primitives.ciphers.aead import AESGCM

from .case_render import render_case

log = logging.getLogger(__name__)
TEMP = Path.home() / ".cache" / "sjagent-case-render"
KEY_FILE = Path.home() / ".config" / "sjagent" / "case-assets.key"
RENDER_SLOT = threading.BoundedSemaphore(1)
MAX_BYTES = 50 * 1024 * 1024
SELECT_CASE = """SELECT c.*, k.name AS category_name FROM design_case c
                 JOIN design_case_category k ON k.id=c.category_id"""


class CaseError(ValueError):
    def __init__(self, msg, status=400):
        super().__init__(msg)
        self.status = status


def number(value, maximum=2**63-1, minimum=1):
    if not re.fullmatch(r"-?[0-9]{1,19}", str(value)) or not minimum <= int(value) <= maximum:
        raise CaseError("编号、排序或分页参数无效")
    return int(value)


def label(value, length):
    if not isinstance(value, str) or not 0 < len(value.strip()) <= length:
        raise CaseError(f"名称需填写 1 至 {length} 个字符")
    return value.strip()


def key(asset, small=False):
    if not isinstance(asset, str) or not re.fullmatch("[a-f0-9]{32}", asset):
        raise CaseError("案例图片编号无效")
    return f"design_cases/{asset}/{'thumb' if small else 'image'}.bin"


def cipher():
    # Fail closed if the operator's key is unavailable. Never auto-rotate it.
    secret = KEY_FILE.read_bytes()
    if len(secret) != 32:
        raise RuntimeError("Invalid case asset key")
    return AESGCM(secret)


def urls(asset):
    base = f"/api/cases/images/{asset}"
    return {"url": base + "/image.jpg", "thumbnail_url": base + "/thumb.jpg"}


def serialize(row):
    return dict(id=row["id"], code=f"AL{row['id']:06d}", title=row["title"],
                category_id=row["category_id"], category_name=row["category_name"],
                created_at=str(row["created_at"]), **urls(row["asset_id"]))


def bucket():
    from scripts.oss_uploader import OSSUploader
    from src.core.config import get_config
    return OSSUploader(get_config().oss_config)._get_bucket()


def convert(upload):
    name = Path(upload.filename.replace("\\", "/").split("/")[-1])
    ext = name.suffix.lower()
    if ext not in {".jpg", ".jpeg", ".png", ".webp", ".eps"}:
        raise CaseError("仅支持 JPG、PNG、WebP 或 EPS 文件")
    TEMP.mkdir(mode=0o700, parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=TEMP, prefix="job-") as folder:
        src, dest = Path(folder) / ("source" + ext), Path(folder) / "render.jpg"
        try:
            with src.open("wb") as out:
                while data := upload.stream.read(1024 * 1024):
                    if out.tell() + len(data) > MAX_BYTES:
                        raise CaseError("单个案例文件不能超过 50MB", 413)
                    out.write(data)
        finally:
            upload.close()
        try:
            width, height = render_case(src, ext, dest)
        except ValueError as exc:
            raise CaseError(str(exc)) from exc
        finally:
            src.unlink(missing_ok=True)
        with Image.open(dest) as image:
            image.thumbnail((600, 600), Image.Resampling.LANCZOS)
            thumb = BytesIO()
            image.save(thumb, "JPEG", quality=88)
        return name.stem.strip()[:120] or "未命名", width, height, dest.read_bytes(), thumb.getvalue()


def reap_sources():
    if not TEMP.exists():
        return
    for folder in TEMP.glob("job-*"):
        try:
            if folder.is_dir() and not folder.is_symlink() and folder.stat().st_mtime < time.time() - 3600:
                shutil.rmtree(folder)
        except OSError:
            log.exception("案例临时目录清理失败: %s", folder.name)


class DesignCases:
    def __init__(self, db, owner=None):
        self.db, self.owner = db, owner

    def draft(self, upload):
        encryption = cipher()
        if not RENDER_SLOT.acquire(timeout=5):
            raise CaseError("正在处理其他案例，请稍后重试", 429)
        try:
            title, width, height, jpg, thumb = convert(upload)
        finally:
            RENDER_SLOT.release()
        asset = uuid.uuid4().hex
        # Register before either PUT so even a killed worker leaves a cleanup record.
        self.db.execute("INSERT INTO design_case_asset(id,owner_id,state) VALUES (%s,%s,'uploading')",
                        (asset, self.owner))
        try:
            store = bucket()
            for small, content in ((False, jpg), (True, thumb)):
                path = key(asset, small)
                # The shared image CDN may fetch private objects with origin credentials.
                nonce = os.urandom(12)
                sealed = nonce + encryption.encrypt(nonce, content, path.encode("ascii"))
                store.put_object(path, sealed, headers={
                    "Content-Type": "application/octet-stream", "Cache-Control": "private, no-store",
                    "x-oss-object-acl": "private"})
            if not self.db.execute("UPDATE design_case_asset SET state='draft' WHERE id=%s AND state='uploading'", (asset,)):
                raise CaseError("上传已过期，请重新上传")
        except Exception:
            self.db.execute("UPDATE design_case_asset SET state='garbage' WHERE id=%s AND state='uploading'", (asset,))
            self.purge(asset)
            raise
        return dict(draft_id=asset, title=title, width=width, height=height, **urls(asset))

    def purge(self, asset):
        # Garbage is terminal. Only remove the retry record after BOTH deletes succeed.
        try:
            if self.db.query("SELECT id FROM design_case_asset WHERE id=%s AND state='garbage'", (asset,)):
                store = bucket()
                for small in (False, True):
                    store.delete_object(key(asset, small))
                self.db.execute("DELETE FROM design_case_asset WHERE id=%s AND state='garbage'", (asset,))
        except Exception:
            log.exception("案例图片待重试清理: %s", asset)
            return False
        return True

    def discard(self, asset):
        key(asset)
        if self.db.execute("UPDATE design_case_asset SET state='garbage' WHERE id=%s AND owner_id=%s AND state='draft'",
                           (asset, self.owner)):
            self.purge(asset)

    def sweep(self):
        self.db.execute("""UPDATE design_case_asset SET state='garbage'
            WHERE (state='draft' AND created_at < NOW() - INTERVAL 24 HOUR)
               OR (state='uploading' AND created_at < NOW() - INTERVAL 1 HOUR)""")
        rows = self.db.query("SELECT id FROM design_case_asset WHERE state='garbage'")
        return sum(not self.purge(row["id"]) for row in rows)

    def image(self, asset, small):
        path = key(asset, small)
        if not self.db.query("""SELECT id FROM design_case_asset WHERE id=%s AND
            (state='bound' OR (state='draft' AND owner_id=%s AND created_at >= NOW() - INTERVAL 24 HOUR))""",
                             (asset, self.owner)):
            raise CaseError("图片不存在或已过期", 404)
        data = bucket().get_object(path).read()
        return cipher().decrypt(data[:12], data[12:], path.encode("ascii"))

    def categories(self):
        rows = self.db.query("""SELECT k.id,k.name,k.sort_order,k.is_active,
             (SELECT COUNT(*) FROM design_case c WHERE c.category_id=k.id) AS count
             FROM design_case_category k ORDER BY k.sort_order,k.id""")
        for row in rows:
            row["is_active"] = bool(row["is_active"])
        return rows

    def category(self, data, ident=None):
        with self.db.transaction() as cur:
            if ident:
                cur.execute("SELECT * FROM design_case_category WHERE id=%s FOR UPDATE", (ident,))
                old = cur.fetchone()
                if not old:
                    raise CaseError("分类不存在", 404)
                if data is None:
                    cur.execute("SELECT id FROM design_case WHERE category_id=%s LIMIT 1", (ident,))
                    if cur.fetchone():
                        raise CaseError("该分类已有案例，请先移动案例或停用分类", 409)
                    cur.execute("DELETE FROM design_case_category WHERE id=%s", (ident,))
                    return {"deleted": True}
                data = {**old, **data}
            name = label(data.get("name"), 60)
            order = number(data.get("sort_order", 0), 2147483647, -2147483648)
            active = data.get("is_active", True)
            if active not in (True, False):
                raise CaseError("分类状态无效")
            if ident:
                cur.execute("UPDATE design_case_category SET name=%s,sort_order=%s,is_active=%s WHERE id=%s",
                            (name, order, active, ident))
            else:
                cur.execute("INSERT INTO design_case_category(name,sort_order,is_active) VALUES (%s,%s,%s)",
                            (name, order, active))
                ident = cur.lastrowid
        return dict(id=ident, name=name, sort_order=order, is_active=bool(active))

    def listing(self, args):
        page = number(args.get("page", 1), 10000000)
        size = number(args.get("page_size", 30), 100)
        where, params = ["1=1"], []
        if args.get("category_id"):
            where.append("c.category_id=%s")
            params.append(number(args["category_id"]))
        word = args.get("keyword", "").strip()[:120]
        if word:
            code = re.fullmatch(r"(?:AL)?([0-9]{1,18})", word, re.I)
            where.append("(LOCATE(%s,c.title)>0 OR c.id=%s)")
            params.extend([word, int(code[1]) if code else 0])
        clause = " WHERE " + " AND ".join(where)
        total = self.db.query("SELECT COUNT(*) AS n FROM design_case c" + clause, tuple(params))[0]["n"]
        rows = self.db.query(SELECT_CASE + clause + " ORDER BY c.id DESC LIMIT %s OFFSET %s",
                             (*params, size, (page-1)*size))
        return dict(list=[serialize(row) for row in rows], total=total, page=page, page_size=size)

    def save(self, data, ident=None):
        category = number(data.get("category_id"))
        asset = data.get("draft_id")
        if not ident or asset is not None:
            key(asset)
        obsolete = None
        with self.db.transaction() as cur:
            cur.execute("SELECT is_active FROM design_case_category WHERE id=%s FOR UPDATE", (category,))
            target = cur.fetchone()
            old = None
            if ident:
                cur.execute("SELECT * FROM design_case WHERE id=%s FOR UPDATE", (ident,))
                old = cur.fetchone()
                if not old:
                    raise CaseError("案例不存在", 404)
            title = label(data.get("title", old["title"] if old else None), 120)
            if not target or (not target["is_active"] and (not old or old["category_id"] != category)):
                raise CaseError("请选择已启用的分类")
            if asset:
                cur.execute("""SELECT state FROM design_case_asset WHERE id=%s AND owner_id=%s
                    AND created_at >= NOW() - INTERVAL 24 HOUR FOR UPDATE""", (asset, self.owner))
                draft = cur.fetchone()
                if draft and draft["state"] == "bound":
                    cur.execute(SELECT_CASE + " WHERE c.asset_id=%s", (asset,))
                    saved = cur.fetchone()
                    if saved and (not ident or saved["id"] == ident):
                        return serialize(saved)
                if not draft or draft["state"] != "draft":
                    raise CaseError("草稿不存在、已使用或已过期", 409)
                cur.execute("UPDATE design_case_asset SET state='bound' WHERE id=%s", (asset,))
            if old:
                cur.execute("UPDATE design_case SET title=%s,category_id=%s,asset_id=%s WHERE id=%s",
                            (title, category, asset or old["asset_id"], ident))
                if asset:
                    obsolete = old["asset_id"]
                    cur.execute("UPDATE design_case_asset SET state='garbage' WHERE id=%s", (obsolete,))
            else:
                cur.execute("INSERT INTO design_case(title,category_id,asset_id,created_by) VALUES(%s,%s,%s,%s)",
                            (title, category, asset, self.owner))
                ident = cur.lastrowid
            cur.execute(SELECT_CASE + " WHERE c.id=%s", (ident,))
            result = serialize(cur.fetchone())
        if obsolete:
            self.purge(obsolete)
        return result

    def remove(self, ident):
        with self.db.transaction() as cur:
            cur.execute("SELECT asset_id FROM design_case WHERE id=%s FOR UPDATE", (ident,))
            row = cur.fetchone()
            if not row:
                raise CaseError("案例不存在", 404)
            cur.execute("DELETE FROM design_case WHERE id=%s", (ident,))
            cur.execute("UPDATE design_case_asset SET state='garbage' WHERE id=%s", (row["asset_id"],))
        self.purge(row["asset_id"])
