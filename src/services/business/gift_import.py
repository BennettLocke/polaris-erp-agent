"""Owner-scoped, versioned gift drafts. Only the worker can write a product."""
import hashlib
import json
import os
import re
import tempfile
import uuid
import zipfile
from pathlib import Path, PurePosixPath

from PIL import Image, ImageOps

from .gift_vision import jpeg, reset_results
from .listing_terms import cost_value, supplier_id, resolve_gift_supplier

ROOT = Path(os.getenv("GIFT_IMPORT_DIR","var/gift-import")).resolve()
MB = 1024*1024
EXT = {".png",".jpg",".jpeg",".webp"}


def dumps(value):
    return json.dumps(value, ensure_ascii=False, allow_nan=False)


def categories(db):
    return db.query("SELECT id,name FROM product_category WHERE is_enabled=1 AND product_type='gift_box' ORDER BY sort_order,id")


class InvalidTask(ValueError):
    def __init__(self):
        super().__init__("任务数据损坏，请移除后重新上传")


def read_data(row):
    try:
        data = json.loads(row["data"]) if isinstance(row["data"], (str, bytes)) else row["data"]
    except (ValueError, RecursionError):
        raise InvalidTask() from None
    if not isinstance(data, dict):
        raise InvalidTask()
    if row.get("status") != "published" or "photos" in data:
        photos = data.get("photos")
        if (not isinstance(photos, list) or not photos or not isinstance(data.get("settings"), dict)
                or any(not isinstance(p, dict) or p.get("i") != i for i,p in enumerate(photos, 1))):
            raise InvalidTask()
    else:
        data = dict(data, photos=[], settings={})
    return data


def normalize_settings(s):
    if not isinstance(s,dict) or not isinstance(s.get("series"),str):
        raise ValueError("请填写礼盒系列名")
    series = s["series"].strip()
    while series.startswith("【") and series.endswith("】"):
        series = series[1:-1].strip()
    if not series or len(series)>90 or re.search(r"[【】<>\x00-\x1f]",series):
        raise ValueError("请只填写一个系列名，例如：喜悦")
    return dict(series=series, auto=s.get("auto") is True, listed=s.get("listed",True) is True,
                stock=s.get("stock",True) is True, one_case=s.get("one_case") is True,
                supplier=supplier_id(s.get("supplier")), cost_price=cost_value(s.get("cost_price")), category=s.get("category",0),
                cover=str(s.get("cover","")).strip()[:24], price=s.get("price",0))


def positive(v, maximum=99999):
    return type(v) in (int,float) and 0.01<=v<=maximum and round(v,2)==v


def validate(data, cats, strict=True):
    f = data["form"]
    if not isinstance(f,dict) or not isinstance(f.get("rows"),list) or len(f["rows"])>100:
        raise ValueError("规格数据无效")
    if not isinstance(f.get("title"),str) or len(f["title"])>100:
        raise ValueError("请检查商品名称")
    if "one_case" in f:
        if type(f["one_case"]) is not bool:
            raise ValueError("请检查1件起订选项")
    elif type(f.get("minimum")) is not int or not positive(f["minimum"]):
        raise ValueError("请检查起订设置")
    if not isinstance(f.get("dims"),list) or len(f["dims"])!=3 or any(type(n) not in (int,float) for n in f["dims"]):
        raise ValueError("请检查尺寸格式")
    if strict:
        if not f["title"].strip() or re.search(r"[<>]",f["title"]):
            raise ValueError("请填写有效商品名称")
        if f.get("category") not in [c["id"] for c in cats]:
            raise ValueError("请选择有效礼盒分类")
        if not f["rows"]:
            raise ValueError("请至少添加一款开盒图")
        if not all(positive(x,100000) for x in f["dims"]):
            raise ValueError("请补全长宽高")
        if type(f.get("pack")) is not int or not positive(f["pack"]):
            raise ValueError("请确认每件套数，须为正整数")
        if type(f.get("supplier")) is not int or f["supplier"]<0 or not all(type(f.get(k)) is bool for k in ("stock","listed")):
            raise ValueError("请检查厂家、库存及上架设置")
    colors, images = set(), set()
    for r in f["rows"]:
        if not isinstance(r,dict) or type(r.get("i")) is not int or not 1<=r["i"]<=len(data["photos"]):
            raise ValueError("原图无效")
        p = data["photos"][r["i"]-1]
        rect = r.get("rect")
        if not isinstance(rect,list) or len(rect)!=3 or any(type(x) is not int or x<0 for x in rect):
            raise ValueError("裁切坐标无效")
        x,y,n = rect
        if not n or x+n>p["w"] or y+n>p["h"]:
            raise ValueError("方图超出原图范围")
        if not isinstance(r.get("color"),str) or len(r["color"])>24:
            raise ValueError("请检查颜色名称")
        if "cost_price" in r:
            r["cost_price"] = cost_value(r["cost_price"])
        if strict:
            name = r["color"].strip()
            if not name or name in ("未知","不确定") or name in colors or p["sha"] in images:
                raise ValueError("颜色不能为空或重复，每个颜色需独立开盒图")
            if not positive(r.get("price"),999999):
                raise ValueError(name+"售价须大于 0，最多两位小数")
            colors.add(name)
            images.add(p["sha"])


def natural(path):
    return [int(v) if v.isdigit() and v.isascii() else v.casefold() for v in re.split(r"([0-9]+)",path)]


def inputs(files, names):
    if len(files)==1 and files[0].filename.lower().endswith(".zip"):
        with zipfile.ZipFile(files[0].stream) as z:
            members = z.infolist()
            if len(members)>400 or sum(x.file_size for x in members)>300*MB:
                raise ValueError("ZIP 解压总量不能超过 300MB，目录和文件合计不超过 400 项")
            for x in members:
                if x.is_dir() or x.filename.startswith("__MACOSX/") or PurePosixPath(x.filename).name.startswith("."):
                    continue
                name = x.filename
                if not x.flag_bits & 0x800:
                    try:
                        name = name.encode("cp437").decode("gbk")
                    except UnicodeError:
                        pass
                if PurePosixPath(name).suffix.lower() not in EXT:
                    continue
                if x.flag_bits & 1 or x.file_size>20*MB:
                    raise ValueError("不支持加密或超过 20MB 的图片")
                yield name, z.read(x)
    else:
        if len(names)!=len(files):
            raise ValueError("文件目录信息不完整")
        for name,f in zip(names,files):
            yield name, f.stream.read(20*MB+1)


def create(db,owner,files,names,settings,request_id):
    if not re.fullmatch("[a-zA-Z0-9-]{8,80}",request_id):
        raise ValueError("批次标识无效")
    settings = normalize_settings(settings)
    groups = {}
    ROOT.mkdir(mode=0o700,parents=True,exist_ok=True)
    with tempfile.TemporaryDirectory(dir=ROOT,prefix="upload-") as tmp:
        total = 0
        for idx,(name,blob) in enumerate(inputs(files,names),1):
            path = PurePosixPath(name.replace("\\","/"))
            total += len(blob)
            if idx>100 or total>300*MB or (len(files)>1 and total>90*MB):
                raise ValueError("每批最多 100 张，直传 90MB，ZIP 解压 300MB")
            if path.suffix.lower() not in EXT or len(blob)>20*MB:
                raise ValueError("仅支持不超过 20MB 的 JPG、PNG、WebP")
            src = Path(tmp)/str(idx)
            src.write_bytes(blob)
            groups.setdefault(str(path.parent),[]).append((path.name,src))
        if not groups:
            raise ValueError("未找到礼盒图片")
        if len(groups)>1:
            raise ValueError("每次只处理一款礼盒，请将不同文件夹分开提交")
        prepared = []
        for label,items in sorted(groups.items(),key=lambda x:natural(x[0])):
            tid = uuid.uuid5(uuid.NAMESPACE_URL,f"gift:{owner}:{request_id}:{label}").hex
            folder = Path(tmp)/tid
            folder.mkdir()
            photos = []
            for i,(name,src) in enumerate(sorted(items,key=lambda x:natural(x[0])),1):
                target = folder/str(i)
                src.rename(target)
                try:
                    with Image.open(target, formats=["JPEG","PNG","WEBP"]) as im:
                        if im.width*im.height>40_000_000 or min(im.size)<64 or max(im.size)>min(im.size)*10 or getattr(im,"is_animated",False):
                            raise ValueError(name+"：仅支持 4000 万像素内的单张静态图片，短边至少 64 像素，长宽比不超过 10")
                        view = ImageOps.exif_transpose(im)
                        w,h = view.size
                        (folder/f"{i}.view").write_bytes(jpeg(view,min(2000,round(960*max(w,h)/w)),92))
                        (folder/f"{i}.thumb").write_bytes(jpeg(view,240,86))
                except (OSError,Image.DecompressionBombError) as e:
                    raise ValueError(name+"：图片损坏或尺寸过大") from e
                photos.append(dict(i=i,name=name[:160],w=w,h=h,sha=hashlib.sha256(target.read_bytes()).hexdigest()))
            digest = hashlib.sha256("".join(sorted(p["sha"] for p in photos)).encode()).hexdigest()
            data = dict(label=f"【{settings['series']}】",settings=settings,photos=photos)
            prepared.append((tid,digest,data))
        with db.transaction() as cur:
            for position,(tid,digest,data) in enumerate(prepared):
                cur.execute("SELECT digest FROM gift_import_task WHERE id=%s FOR UPDATE",(tid,))
                existing = cur.fetchone()
                if existing:
                    if existing["digest"]!=digest:
                        raise ValueError("该批次文件已变化，请重新选择")
                    continue
                if (ROOT/tid).is_dir():
                    # A previous transaction may have rolled back after the rename.
                    (ROOT/tid).rename(Path(tmp)/("stale-"+tid))
                (Path(tmp)/tid).rename(ROOT/tid)
                cur.execute("INSERT INTO gift_import_task(id,owner_id,digest,status,data,expires_at,batch_order) "
                            "VALUES(%s,%s,%s,'queued',%s,NOW()+INTERVAL 24 HOUR,%s)",(tid,owner,digest,dumps(data),position))
    return {"ids":[x[0] for x in prepared]}


def listing(db,owner):
    rows = db.query("SELECT id,revision,status,error,spu_id,data,DATE_FORMAT(expires_at,'%%m-%%d %%H:%%i') AS expires "
                    "FROM gift_import_task WHERE owner_id=%s AND expires_at>NOW() AND status!='removed' ORDER BY created_at DESC,batch_order,id",(owner,))
    from .gift_colors import enrich
    tasks = []
    for row in rows:
        try:
            tasks.append({**row, "data": read_data(row)})
        except InvalidTask as exc:
            tasks.append({**row, "error": str(exc), "data": dict(label="损坏的礼盒任务", photos=[], settings={})})
    enrich(db, tasks)
    for task in tasks:
        task["data"].pop("color_report", None)
        task["data"].pop("sampling_until", None)
    return {"tasks": tasks}


def change(db,owner,body):
    action = body.get("action")
    cats = categories(db) if action != "colors" else []
    ids = []
    items = body.get("items")
    if action not in ("save","retry","commit","remove","colors") or not isinstance(items,list) or not 1<=len(items)<=100:
        raise ValueError("无效操作")
    if action == "colors" and len(items) != 1:
        raise ValueError("请单款保存底色")
    with db.transaction() as cur:
        for item in items:
            tid = item.get("id")
            cur.execute("SELECT * FROM gift_import_task WHERE owner_id=%s AND id=%s AND expires_at>NOW() FOR UPDATE",(owner,tid))
            row = cur.fetchone()
            if not row:
                raise LookupError("任务不存在或已过期")
            if action == "colors":
                from .gift_colors import save
                save(cur, row, item, owner, read_data(row))
                ids.append(tid)
                continue
            if action=="commit" and row["status"] in ("published","publishing"):
                continue
            if row["revision"]!=item.get("revision") or row["status"] not in ("review","failed","queued"):
                raise ValueError("任务状态已变化，请刷新核对")
            data = {} if action=="remove" else read_data(row)
            if action=="remove":
                status = "removed"
            elif action=="retry":
                reset_results(data)
                data["settings"]["auto"] = False
                status = "queued"
            else:
                if row["status"]!="review":
                    raise ValueError("请先完成识别")
                if "form" in item:
                    data["form"] = item["form"]
                validate(data,cats,action=="commit")
                if action=="commit":
                    resolve_gift_supplier(cur, data["form"])
                    missing = set(data.get("palette",[]))-{r["color"].strip() for r in data["form"]["rows"]}
                    if missing and (len(items)>1 or item.get("confirm_missing") is not True):
                        raise ValueError("图中标注的颜色未配齐，请单款核对："+ "、".join(sorted(missing)))
                status = "publishing" if action=="commit" else "review"
            cur.execute("UPDATE gift_import_task SET status=%s,data=%s,error=NULL,revision=revision+1,"
                        "expires_at=NOW()+INTERVAL 24 HOUR WHERE id=%s",(status,dumps(data),tid))
            ids.append(tid)
    return {"ids":ids}
