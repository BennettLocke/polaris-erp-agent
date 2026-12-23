"""Design cases: source files are conversion inputs only, never persisted assets."""
import hashlib
import json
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
SELECT_CASE = """SELECT c.*, CONCAT_WS(' / ', parent.name,k.name) AS category_name FROM design_case c
                 JOIN design_case_category k ON k.id=c.category_id
                 LEFT JOIN design_case_category parent ON parent.id=k.parent_id"""
PUBLIC_CASES = """ FROM design_case_publication p JOIN design_case c ON c.asset_id=p.asset_id
    JOIN design_case_asset a ON a.id=p.asset_id JOIN design_case_category k ON k.id=c.category_id
    LEFT JOIN design_case_category parent ON parent.id=k.parent_id
    WHERE (k.parent_id=0 OR parent.is_active=1) AND k.is_active=1 AND a.state='bound' """


DISPLAY = Path.home() / ".cache" / "sjagent-case-display-v2"
DISPLAY_LOCK = threading.Lock()


def render_display(asset, jpg):
    key(asset)
    DISPLAY.mkdir(mode=0o700, parents=True, exist_ok=True)
    encryption = cipher()
    with Image.open(BytesIO(jpg)) as source:
        source.thumbnail((1600, 1600), Image.Resampling.LANCZOS)
        preview = source.convert("RGB")
    tile = preview.copy()
    tile.thumbnail((800, 1600), Image.Resampling.LANCZOS)
    fit = tile.copy()
    fit.thumbnail((800, 640), Image.Resampling.LANCZOS)
    cover = Image.new("RGB", (800, 640), "#f4f4f5")
    cover.paste(fit, ((800-fit.width)//2, (640-fit.height)//2))
    for name, image, quality in (("image.jpg", preview, 85), ("thumb.jpg", tile, 92), ("cover.jpg", cover, 86)):
        stream = BytesIO()
        image.save(stream, "JPEG", quality=quality, subsampling=0)
        target = DISPLAY / (asset + "-" + name)
        nonce = os.urandom(12)
        with tempfile.NamedTemporaryFile(dir=DISPLAY, delete=False) as f:
            f.write(nonce + encryption.encrypt(nonce, stream.getvalue(), target.name.encode()))
        os.replace(f.name, target)


class CaseError(ValueError):
    def __init__(self, msg, status=400):
        super().__init__(msg)
        self.status = status


def number(value, maximum=2**63-1, minimum=1):
    if not re.fullmatch(r"-?[0-9]{1,19}", str(value)) or not minimum <= int(value) <= maximum:
        raise CaseError("编号、排序或分页参数无效")
    return int(value)


def case_weight(value):
    if type(value) is not int or not 0 <= value <= 9999:
        raise CaseError("图片权重必须是 0 至 9999 的整数")
    return value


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
                category_id=row["category_id"], category_name=row["category_name"], weight=row["weight"],
                created_at=str(row["created_at"]), **urls(row["asset_id"]))


def bucket():
    from scripts.ops.oss_uploader import OSSUploader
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


def read_rules(cur, lock=""):
    cur.execute("SELECT version,settings,updated_at FROM design_case_rules WHERE id=1" + lock)
    row = cur.fetchone()
    if not row:
        raise CaseError("尚未初始化案例分类规则", 503)
    return dict(json.loads(row["settings"]), version=row["version"], updated_at=str(row["updated_at"]))


def write_rules(cur, rules):
    data = {key: rules[key] for key in ("keys", "defaults")}
    cur.execute("UPDATE design_case_rules SET version=version+1,settings=%s WHERE id=1",
                (json.dumps(data, ensure_ascii=False),))


def match_category(name, parent, rules, children):
    text = name.lower()
    hits = []
    for child in children:
        for key in rules["keys"].get(str(child), []):
            word = key.lower()
            pos = text.find(word)
            while pos >= 0:
                hits.append((pos, pos + len(word), child))
                pos = text.find(word, pos + 1)
    if not hits:
        default = rules["defaults"].get(str(parent))
        return default if default in children else None
    # Suppress only a shorter occurrence inside another hit, not a separate word.
    best_end, winners = -1, set()
    for start, end, child in sorted(hits, key=lambda h: (h[0], -h[1])):
        if end > best_end:
            best_end = end
            winners.add(child)
    return next(iter(winners)) if len(winners) == 1 else None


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
            # Each image gets an opaque URL and layout dimensions. Only bound cases are served.
            self.db.execute("""INSERT INTO design_case_publication(asset_id,public_id,width,height)
                VALUES (%s,%s,%s,%s)""", (asset, uuid.uuid4().hex, width, height))
            render_display(asset, jpg)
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
                for name in ("image.jpg", "thumb.jpg", "cover.jpg"):
                    (DISPLAY / (asset + "-" + name)).unlink(missing_ok=True)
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

    def public_categories(self):
        return self.db.query("SELECT DISTINCT k.id,k.name AS label,k.parent_id,COALESCE(parent.sort_order,k.sort_order) AS group_order,parent.name AS parent_name,CONCAT_WS(' / ',parent.name,k.name) AS name,k.sort_order" + PUBLIC_CASES +
                             " ORDER BY group_order,k.sort_order,k.id")

    def public_start(self, args):
        """One round trip for the filters and the first page, including cache validation."""
        groups = self.public_categories()
        parents = {row["parent_id"] or row["id"] for row in groups}
        preferred = next((row for row in groups if (row["parent_name"] or row["label"]) == "礼盒案例"),
                         groups[0] if groups else None)
        parent = number(args["parent_id"]) if args.get("parent_id") else 0
        if parent not in parents:
            parent = (preferred["parent_id"] or preferred["id"]) if preferred else 0
        child = number(args["category_id"]) if args.get("category_id") else 0
        if not any(row["parent_id"] == parent and row["id"] == child for row in groups):
            child = 0
        keyword = args.get("keyword", "").strip()[:120]
        # Include all visible publications, not just page one: replacements get a new public_id.
        rows = self.db.query("SELECT c.id,c.category_id,c.weight,c.title,p.public_id" + PUBLIC_CASES +
                             " ORDER BY c.id")
        version = hashlib.sha256(json.dumps([groups, rows], sort_keys=True).encode()).hexdigest()[:24]
        result = dict(list=groups, parent_id=parent, category_id=child, version=version)
        if args.get("version") == version and str(parent) == args.get("parent_id") and str(child) == args.get("category_id", "0"):
            result["unchanged"] = True
        elif parent:
            result["page"] = self.public_list(dict(category_id=child or parent, keyword=keyword))
        else:
            result["page"] = dict(list=[], next_cursor="")
        return result

    def public_list(self, args):
        sql = "SELECT c.id,c.weight,c.category_id,p.public_id,p.width,p.height" + PUBLIC_CASES
        params = []
        if args.get("token"):
            token = args["token"]
            if not re.fullmatch("[a-f0-9]{32}", token):
                raise CaseError("无效案例")
            sql += " AND p.public_id=%s"
            params.append(token)
        if args.get("category_id"):
            ident = number(args["category_id"])
            sql += " AND (c.category_id=%s OR k.parent_id=%s)"
            params.extend([ident, ident])
        if args.get("before_id"):
            # Old clients may still hold an ID-only cursor from the all-10 list.
            cursor = str(args["before_id"])
            raw_weight, _, raw_id = cursor.rpartition(":")
            weight = number(raw_weight, 9999, 0) if ":" in cursor else 10
            sql += " AND (c.weight<%s OR (c.weight=%s AND c.id<%s))"
            params.extend([weight, weight, number(raw_id)])
        word = args.get("keyword", "").strip()[:120]
        if word:
            code = re.fullmatch(r"(?:AL)?([0-9]{1,18})", word, re.I)
            sql += " AND (LOCATE(%s,c.title)>0 OR c.id=%s)"
            params.extend([word, int(code[1]) if code else 0])
        rows = self.db.query(sql + " ORDER BY c.weight DESC,c.id DESC LIMIT 21", tuple(params))
        items = []
        for row in rows[:20]:
            base = "/api/mini/cases/images/" + row["public_id"]
            items.append(dict(token=row["public_id"], category_id=row["category_id"],
                              url=base+"/image.jpg", thumbnail_url=base+"/thumb.jpg", cover_url=base+"/cover.jpg",
                              width=row["width"], height=row["height"]))
        return dict(list=items, next_cursor=f"{rows[19]['weight']}:{rows[19]['id']}" if len(rows)>20 else "")

    def public_image(self, token, filename):
        rows = self.db.query("SELECT c.asset_id" + PUBLIC_CASES + " AND p.public_id=%s", (token,))
        if not rows:
            raise CaseError("图片不存在", 404)
        asset = rows[0]["asset_id"]
        key(asset)
        if filename not in ("image.jpg", "thumb.jpg", "cover.jpg"):
            raise CaseError("图片不存在", 404)
        target = DISPLAY / (asset + "-" + filename)
        if not target.exists():
            with DISPLAY_LOCK:
                if not target.exists():
                    render_display(asset, self.image(asset, False))
        data = target.read_bytes()
        return cipher().decrypt(data[:12], data[12:], target.name.encode())

    def category_config(self):
        with self.db.transaction() as cur:
            rules = read_rules(cur, " LOCK IN SHARE MODE")
            return dict(list=self.categories(cur), rules=rules)

    def save_rules(self, data):
        parent = number(data.get("parent_id"))
        with self.db.transaction() as cur:
            rules = read_rules(cur, " FOR UPDATE")
            if data.get("version") != rules["version"]:
                raise CaseError("规则已在其他窗口更新，请刷新后再编辑", 409)
            cur.execute("SELECT id,parent_id,is_active FROM design_case_category")
            catalog = list(cur.fetchall())
            if not any(c["id"] == parent and not c["parent_id"] for c in catalog):
                raise CaseError("请选择有效的大分类")
            children = {str(c["id"]): c for c in catalog if c["parent_id"] == parent}
            keys = data.get("keys")
            if not isinstance(keys, dict) or set(keys) != set(children):
                raise CaseError("子分类有变化，请刷新后重试", 409)
            seen = {}
            for ident, words in keys.items():
                if not isinstance(words, list) or len(words) > 100:
                    raise CaseError("每个分类最多 100 个关键词")
                clean = []
                for word in words:
                    word = label(word, 60)
                    if re.search(r"[,，、;；\r\n]", word):
                        raise CaseError("请将关键词分开输入")
                    if seen.setdefault(word.lower(), ident) != ident:
                        raise CaseError("同一大分类关键词重复：" + word, 409)
                    if word.lower() not in {x.lower() for x in clean}:
                        clean.append(word)
                if clean:
                    rules["keys"][ident] = clean
                else:
                    rules["keys"].pop(ident, None)
            fallback = data.get("default_id")
            if fallback is None:
                rules["defaults"].pop(str(parent), None)
            elif not children.get(str(fallback), {}).get("is_active"):
                raise CaseError("默认分类必须是当前大分类下启用的子分类")
            else:
                rules["defaults"][str(parent)] = number(fallback)
            write_rules(cur, rules)
            return read_rules(cur)

    def categories(self, cur=None):
        sql = """SELECT k.id,k.parent_id,k.name,k.sort_order,k.is_active,
             (SELECT COUNT(*) FROM design_case c WHERE c.category_id=k.id) AS count
             FROM design_case_category k ORDER BY k.sort_order,k.id"""
        if cur:
            cur.execute(sql)
            rows = list(cur.fetchall())
        else:
            rows = self.db.query(sql)
        for row in rows:
            row["is_active"] = bool(row["is_active"])
        lookup = {row["id"]: row for row in rows}
        for row in rows:
            parent = lookup.get(row["parent_id"])
            if parent:
                parent["count"] += row["count"]
            row["effective_active"] = row["is_active"] and (not row["parent_id"] or bool(parent and parent["is_active"]))
        return rows

    def category(self, data, ident=None):
        with self.db.transaction() as cur:
            rules = read_rules(cur, " FOR UPDATE")
            cur.execute("SELECT id,parent_id FROM design_case_category ORDER BY id FOR UPDATE")
            parents = {r["id"]: r["parent_id"] for r in cur.fetchall()}
            if ident:
                cur.execute("SELECT * FROM design_case_category WHERE id=%s FOR UPDATE", (ident,))
                old = cur.fetchone()
                if not old:
                    raise CaseError("分类不存在", 404)
                if data is None:
                    if ident in parents.values():
                        raise CaseError("请先移走子分类", 409)
                    cur.execute("SELECT id FROM design_case WHERE category_id=%s LIMIT 1", (ident,))
                    if cur.fetchone():
                        raise CaseError("该分类已有案例，请先移动案例或停用分类", 409)
                    cur.execute("DELETE FROM design_case_category WHERE id=%s", (ident,))
                    rules["keys"].pop(str(ident), None)
                    rules["defaults"] = {k:v for k,v in rules["defaults"].items() if k != str(ident) and v != ident}
                    write_rules(cur, rules)
                    return {"deleted": True}
                data = {**old, **data}
            parent = number(data.get("parent_id", 0), minimum=0)
            if parent and (parent == ident or parents.get(parent) != 0 or ident in parents.values()):
                raise CaseError("只能选择一级分类作为上级，且有子分类时不能移动")
            name = label(data.get("name"), 60)
            cur.execute("SELECT id FROM design_case_category WHERE name=%s AND parent_id=%s AND id<>%s",
                        (name, parent, ident or 0))
            if cur.fetchone():
                raise CaseError("同一层级已有同名分类", 409)
            order = number(data.get("sort_order", 0), 2147483647, -2147483648)
            active = data.get("is_active", True)
            if active not in (True, False):
                raise CaseError("分类状态无效")
            if ident:
                if parents[ident] != parent and rules["keys"].get(str(ident)):
                    words = {w.lower() for w in rules["keys"][str(ident)]}
                    if not parent or any(words.intersection(w.lower() for w in rules["keys"].get(str(i), []))
                                         for i, p in parents.items() if p == parent):
                        raise CaseError("请先处理当前分类的关键词，避免移动后冲突", 409)
                if not active or parents[ident] != parent:
                    rules["defaults"] = {k:v for k,v in rules["defaults"].items() if v != ident}
                cur.execute("UPDATE design_case_category SET parent_id=%s,name=%s,sort_order=%s,is_active=%s WHERE id=%s",
                            (parent, name, order, active, ident))
            else:
                cur.execute("INSERT INTO design_case_category(parent_id,name,sort_order,is_active) VALUES (%s,%s,%s,%s)",
                            (parent, name, order, active))
                ident = cur.lastrowid
            write_rules(cur, rules)
        return dict(id=ident, parent_id=parent, name=name, sort_order=order, is_active=bool(active))

    def listing(self, args):
        if "eagle_key" in args:
            token = args["eagle_key"]
            if not re.fullmatch("[0-9a-f]{64}", token):
                raise CaseError("素材编号无效")
            rows = self.db.query(SELECT_CASE + " WHERE c.eagle_key=%s", (token,))
            removed = not rows and bool(self.db.query(
                "SELECT 1 FROM design_case_eagle_removed WHERE eagle_key=%s", (token,)))
            return dict(eagle_protocol=1, removed=removed, case=dict(serialize(rows[0]), version=rows[0]["eagle_version"]) if rows else None)
        page = number(args.get("page", 1), 10000000)
        size = number(args.get("page_size", 30), 100)
        where, params = ["1=1"], []
        if args.get("category_id"):
            where.append("(c.category_id=%s OR c.category_id IN (SELECT id FROM design_case_category WHERE parent_id=%s))")
            params.extend([number(args["category_id"])] * 2)
        word = args.get("keyword", "").strip()[:120]
        if word:
            code = re.fullmatch(r"(?:AL)?([0-9]{1,18})", word, re.I)
            where.append("(LOCATE(%s,c.title)>0 OR c.id=%s)")
            params.extend([word, int(code[1]) if code else 0])
        clause = " WHERE " + " AND ".join(where)
        total = self.db.query("SELECT COUNT(*) AS n FROM design_case c" + clause, tuple(params))[0]["n"]
        rows = self.db.query(SELECT_CASE + clause + " ORDER BY c.weight DESC,c.id DESC LIMIT %s OFFSET %s",
                             (*params, size, (page-1)*size))
        return dict(list=[serialize(row) for row in rows], total=total, page=page, page_size=size)

    def save(self, data, ident=None):
        if ident and set(data) == {"weight"}:
            # Ranking alone must not invalidate the Eagle content revision.
            with self.db.transaction() as cur:
                cur.execute("UPDATE design_case SET weight=%s WHERE id=%s", (case_weight(data["weight"]), ident))
                cur.execute(SELECT_CASE + " WHERE c.id=%s", (ident,))
                saved = cur.fetchone()
                if not saved:
                    raise CaseError("案例不存在", 404)
                return serialize(saved)
        category = number(data.get("category_id"))
        asset = data.get("draft_id")
        if not ident or asset is not None:
            key(asset)
        token = data.get("eagle_key")
        if token is not None and (not isinstance(token, str) or not re.fullmatch("[0-9a-f]{64}", token)):
            raise CaseError("素材编号无效")
        obsolete = None
        with self.db.transaction() as cur:
            if token and "eagle_root" in data:
                parent = number(data["eagle_root"])
                rules = read_rules(cur, " LOCK IN SHARE MODE")
                cur.execute("SELECT id FROM design_case_category WHERE parent_id=%s AND is_active=1", (parent,))
                children = {r["id"] for r in cur.fetchall()}
                source = label(data.get("eagle_name"), 512)
                target_id = match_category(source, parent, rules, children)
                if not target_id:
                    raise CaseError("网站规则无法唯一匹配，请手动指定分类", 409)
                if category != target_id:
                    raise CaseError("网站规则已更新，请刷新分类后重试", 409)
                category = target_id
            cur.execute("SELECT (k.is_active AND (k.parent_id=0 OR p.is_active)) AS is_active FROM design_case_category k LEFT JOIN design_case_category p ON p.id=k.parent_id WHERE k.id=%s FOR UPDATE", (category,))
            target = cur.fetchone()
            old = None
            if ident:
                cur.execute("SELECT * FROM design_case WHERE id=%s FOR UPDATE", (ident,))
                old = cur.fetchone()
                if not old:
                    raise CaseError("案例不存在", 404)
            if old and token:
                if old["eagle_key"] not in (None, token) or data.get("eagle_version") != old["eagle_version"]:
                    raise CaseError("案例已在其他电脑修改，请核对后再同步", 409)
            title = label(data.get("title", old["title"] if old else None), 120)
            if not target or (not target["is_active"] and (not old or old["category_id"] != category)):
                raise CaseError("请选择已启用的分类")
            if old:
                weight = old["weight"] if token else case_weight(data.get("weight", old["weight"]))
            else:
                weight = case_weight(data.get("weight", 20 if token else 10))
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
                cur.execute("UPDATE design_case SET title=%s,category_id=%s,asset_id=%s,weight=%s WHERE id=%s",
                            (title, category, asset or old["asset_id"], weight, ident))
                if asset:
                    obsolete = old["asset_id"]
                    cur.execute("UPDATE design_case_asset SET state='garbage' WHERE id=%s", (obsolete,))
            else:
                cur.execute("INSERT INTO design_case(title,category_id,asset_id,created_by,weight) VALUES(%s,%s,%s,%s,%s)",
                            (title, category, asset, self.owner, weight))
                ident = cur.lastrowid
            if token:
                cur.execute("SELECT 1 FROM design_case_eagle_removed WHERE eagle_key=%s FOR UPDATE", (token,))
                if cur.fetchone():
                    raise CaseError("网站已删除此案例，不再自动上传", 409)
            if token or (old and old.get("eagle_key")):
                # A competing insert fails the unique index here and rolls back the entire save.
                cur.execute("UPDATE design_case SET eagle_key=COALESCE(eagle_key,%s), eagle_version=eagle_version+1 WHERE id=%s",
                            (token, ident))
            cur.execute(SELECT_CASE + " WHERE c.id=%s", (ident,))
            saved = cur.fetchone()
            result = serialize(saved)
            if token:
                result["version"] = saved["eagle_version"]
        if obsolete:
            self.purge(obsolete)
        return result

    def remove(self, ident, eagle_key=None):
        with self.db.transaction() as cur:
            cur.execute("SELECT asset_id,eagle_key FROM design_case WHERE id=%s FOR UPDATE", (ident,))
            row = cur.fetchone()
            if not row:
                raise CaseError("案例不存在", 404)
            if eagle_key is not None and row["eagle_key"] != eagle_key:
                raise CaseError("素材与案例不匹配，已取消删除", 409)
            if row["eagle_key"]:
                cur.execute("INSERT INTO design_case_eagle_removed(eagle_key) VALUES(%s)", (row["eagle_key"],))
            cur.execute("DELETE FROM design_case WHERE id=%s", (ident,))
            cur.execute("UPDATE design_case_asset SET state='garbage' WHERE id=%s", (row["asset_id"],))
        self.purge(row["asset_id"])
