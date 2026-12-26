"""Single worker; systemd restarts pick up the same revision and OSS keys."""
import logging
import re
import shutil
import time
from PIL import Image,ImageOps

from .gift_import import ROOT, categories, read_data, validate, dumps
from .gift_vision import recognize, square, jpeg
from .listing_terms import cost_value, resolve_gift_supplier

log = logging.getLogger("gift")


def ensure_owner(owner):
    from .auth import get_auth_service
    service = get_auth_service()
    user = service.current_web_user(owner)
    if not user or any(not service.has_permission(k,user) for k in ("设置","图片上传")):
        raise ValueError("账号已停用或没有商品上传权限")


def preflight(cur,row,form):
    cur.execute("SELECT id FROM product_category WHERE id=%s AND product_type='gift_box' AND is_enabled=1",(form["category"],))
    if not cur.fetchone():
        raise ValueError("分类不可用")
    resolve_gift_supplier(cur, form)
    cur.execute("SELECT id FROM product_unit WHERE name='套' AND is_enabled=1")
    unit = cur.fetchone()
    if not unit:
        raise ValueError("未启用单位：套")
    title = re.sub(r"[【】\s]","",form["title"])
    cur.execute("""SELECT id FROM product_spu WHERE deleted_at IS NULL AND product_type='gift_box'
        AND REPLACE(REPLACE(REPLACE(title,'【',''),'】',''),' ','')=%s LIMIT 1""",(title,))
    if cur.fetchone():
        raise ValueError("已有同名礼盒，请核对商品，不会覆盖原商品")
    cur.execute("""SELECT t.id FROM gift_import_task t JOIN product_spu p ON p.id=t.spu_id
        WHERE t.digest=%s AND p.deleted_at IS NULL LIMIT 1""",(row["digest"],))
    if cur.fetchone():
        raise ValueError("这组原图已入库，请勿重复创建")
    return unit["id"]


def payload(f,unit,main,details):
    one_case = f.get("one_case") is True
    # Derive the minimum after review so correcting the pack updates every color.
    minimum = (f["pack"] if one_case else 1) if "one_case" in f else f["minimum"]
    return dict(title=f["title"].strip(), product_type="gift_box", product_category_id=[f["category"]],
        default_supplier_id=f["supplier"] or None, status=0, is_listed=f["listed"],
        purchase_policy="one_case" if one_case else "order_qty", dimensions_mm=f["dims"], simple_desc=f"规格{f['pack']}套/件",
        main_images=main, content="".join(f'<img src="{url}">' for url in details),
        base={f"new_{i}":dict(spec=r["color"].strip(),images=main[i],is_stock_item=int(f["stock"]),
            min_purchase_qty=minimum,unit={"new_0":dict(unit_id=unit,price=r["price"],cost_price=cost_value(r.get("cost_price")) or 0)})
            for i,r in enumerate(f["rows"])})


def publish(db,row,data):
    from scripts.ops.oss_uploader import OSSUploader
    from src.core.config import get_config
    from .bag_import_store import number_lock
    tid,rev = row["id"],row["revision"]
    folder = ROOT/tid
    f = data["form"]
    validate(data,categories(db))
    with db.cursor() as cur:
        preflight(cur,row,f)
    uploader = OSSUploader(get_config().oss_config)
    keys = []
    def upload(name,buf):
        path = folder/name
        path.write_bytes(buf)
        key = f"product_gift_import/{tid}/{rev}/{name}"
        keys.append(key)
        result = uploader.upload(str(path),remote_path=key,content_type="image/jpeg")
        if not result or result.get("error") or result.get("path")!=key or not result.get("url"):
            raise ValueError("图片上传失败，请稍后重试")
        return result["url"]
    try:
        main = [upload(f"main-{i}.jpg",jpeg(square(folder/str(r["i"]),r["rect"]),1500))
                for i,r in enumerate(f["rows"])]
        details = []
        for p in data["photos"]:
            src = folder/str(p["i"])
            with Image.open(src) as im:
                buf = (src.read_bytes() if im.format=="JPEG" and im.getexif().get(274,1)==1
                       else jpeg(ImageOps.exif_transpose(im),max(im.size)))
            details.append(upload(f'detail-{p["i"]}.jpg',buf))
        ensure_owner(row["owner_id"])
        db._ensure_number_sequence_tables()
        with number_lock(db),db.transaction() as cur:
            cur.execute("SELECT status,revision FROM gift_import_task WHERE id=%s FOR UPDATE",(tid,))
            latest = cur.fetchone()
            if latest["status"]!="publishing" or latest["revision"]!=rev:
                raise ValueError("任务状态已改变")
            unit = preflight(cur,row,f)
            result = db.save_product_in_cursor(payload(f,unit,main,details),cur,operator_user_id=row["owner_id"])
            if result.get("code")!=0:
                raise ValueError(result.get("msg") or "商品保存失败")
            # Expire the in-progress hint even if the worker stops after commit.
            cur.execute("UPDATE gift_import_task SET status='published',spu_id=%s,error=NULL,data=%s,"
                        "revision=revision+1 WHERE id=%s",
                        (result["data"]["spu_id"],dumps(dict(data,sampling_until=int(time.time())+120)),tid))
    except Exception:
        # Re-read after rollback: never delete assets on ambiguous commit success.
        with db.transaction() as cur:
            cur.execute("SELECT spu_id FROM gift_import_task WHERE id=%s FOR UPDATE",(tid,))
            if cur.fetchone()["spu_id"]:
                return
        for key in keys:
            try:
                uploader._get_bucket().delete_object(key)
            except Exception:
                log.exception("OSS cleanup pending: %s",key)
        raise

    # Published and committed. Reuse the exact uploaded crops without any network I/O.
    try:
        from .sku_color_sampler import sample_product
        from .gift_colors import observations
        report = sample_product(db, result["data"]["spu_id"], apply=True, actor=row["owner_id"],
                                local={url: folder/f"main-{i}.jpg" for i, url in enumerate(main)})
        data["color_report"] = observations(report, result["data"]["sku_ids"], main)
    except Exception:
        log.exception("Optional SKU sampling failed for gift task %s", tid)
    try:
        db.execute("UPDATE gift_import_task SET data=%s WHERE id=%s AND status='published' AND revision=%s",
                   (dumps(data),tid,rev+1))
    except Exception:
        log.exception("Could not record color report for gift task %s", tid)


def process(db,row):
    tid,rev = row["id"],row["revision"]
    data = read_data(row)
    publishing = row["status"]=="publishing"
    try:
        ensure_owner(row["owner_id"])
        if publishing:
            publish(db,row,data)
            return
        def progress(status):
            db.execute("UPDATE gift_import_task SET status=%s WHERE id=%s AND revision=%s",(status,tid,rev))
        cats = categories(db)
        recognize(data,ROOT/tid,cats,progress)
        try:
            validate(data,cats)
            with db.cursor() as cur:
                preflight(cur,row,data["form"])
        except ValueError as exc:
            data["notes"].append(str(exc))
        status = "publishing" if data["settings"]["auto"] and not data["notes"] else "review"
        db.execute("UPDATE gift_import_task SET data=%s,status=%s,error=NULL,revision=revision+1 "
                   "WHERE id=%s AND revision=%s",(dumps(data),status,tid,rev))
    except Exception as e:
        log.exception("gift task failed %s",tid)
        error = str(e)[:200] if isinstance(e,ValueError) else ("入库失败，请核对后重试" if publishing else "识别失败，请重试")
        db.execute("UPDATE gift_import_task SET status=%s,error=%s,revision=revision+1 WHERE id=%s AND revision=%s",
                   ("review" if publishing else "failed",error,tid,rev))


def run(db):
    last = 0
    while True:
        if time.monotonic()-last>60 or not last:
            last = time.monotonic()
            for path in ROOT.iterdir():
                if (path.is_symlink() or not path.is_dir() or
                        not re.fullmatch(r"(?:upload-[\w-]+|[a-f0-9]{32})",path.name)):
                    continue
                if time.time()-path.stat().st_mtime>86400 and not db.query(
                        "SELECT id FROM gift_import_task WHERE id=%s",(path.name,)):
                    shutil.rmtree(path,ignore_errors=True)
            for r in db.query("SELECT id FROM gift_import_task WHERE cleaned=0 AND (status='removed' OR expires_at<=NOW())"):
                if re.fullmatch("[a-f0-9]{32}",r["id"]):
                    if (ROOT/r["id"]).exists():
                        shutil.rmtree(ROOT/r["id"])
                    db.execute("UPDATE gift_import_task SET cleaned=1,data=JSON_OBJECT() WHERE id=%s",(r["id"],))
        with db.transaction() as cur:
            cur.execute("""SELECT * FROM gift_import_task WHERE expires_at>NOW()
                AND status IN ('queued','reading','checking','publishing')
                ORDER BY status='publishing' DESC, created_at, batch_order, id LIMIT 1 FOR UPDATE""")
            row = cur.fetchone()
            if row and row["status"]!="publishing":
                cur.execute("UPDATE gift_import_task SET status='reading' WHERE id=%s",(row["id"],))
        if row:
            process(db,row)
        else:
            time.sleep(2)


if __name__=="__main__":
    import fcntl
    from dotenv import load_dotenv
    load_dotenv(".env")
    from src.engine.native_db import get_native_db_client
    ROOT.mkdir(parents=True,exist_ok=True)
    with (ROOT/".lock").open("a") as lock:
        fcntl.flock(lock,fcntl.LOCK_EX|fcntl.LOCK_NB)
        run(get_native_db_client())
