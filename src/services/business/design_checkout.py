"""Prepare from the private archive, then write through the native sales transaction."""

from collections import defaultdict
from pathlib import Path
import re
import sqlite3

from design_orders import checkout as archive
from design_orders.archive import encode, require
from . import bag_print, making_projects as making


def ensure_schema(db):
    # MySQL DDL implicitly commits. Always run before entering the sales transaction.
    if getattr(db, "_design_checkout_ready", False):
        return
    ddl = (Path(__file__).parents[3] / "database/schema/027_design_checkout.sql").read_text()
    if isinstance(getattr(db, "conn", None), sqlite3.Connection):
        ddl = ddl.replace("BIGINT UNSIGNED", "INTEGER").replace(" AUTO_INCREMENT", "")
        ddl = ddl.replace(" CHARACTER SET ascii COLLATE ascii_bin", "").replace(
            " ENGINE=InnoDB DEFAULT CHARSET=utf8mb4", ""
        )
    for statement in ddl.split(";"):
        if statement.strip():
            db.execute(statement)
    db._design_checkout_ready = True


def claims(db, c, items):
    by_id = {item["order_id"]: item for item in items}
    keys = list(by_id)
    for start in range(0, len(keys), 400):
        batch = keys[start : start + 400]
        rows = db.query(
            """SELECT d.design_order_id,d.design_version_id,s.sales_no
            FROM design_order_claim d JOIN sales_order s ON s.id=d.sales_order_id
            WHERE d.design_order_id IN ("""
            + ",".join(["%s"] * len(batch))
            + ") ORDER BY d.checkout_id",
            batch,
        )
        for row in rows:
            item = by_id[row["design_order_id"]]
            if item["version_id"] == row["design_version_id"]:
                item["sales_no"] = row["sales_no"]
            else:
                seq = c.execute(
                    "SELECT seq FROM design_version WHERE id=?", (row["design_version_id"],)
                ).fetchone()
                item["previous"] = dict(seq=seq[0] if seq else None, sales_no=row["sales_no"])


SKU = """SELECT s.id,s.spu_id,s.sku_no,s.unit_id,u.name AS unit_name,s.color,s.retail_price,
    s.inventory_policy,s.is_stock_item,s.purchase_policy,sp.title,sp.product_type,sp.case_pack_qty
    FROM product_sku s JOIN product_spu sp ON sp.id=s.spu_id JOIN product_unit u ON u.id=s.unit_id
    WHERE s.deleted_at IS NULL AND s.status='active' AND s.is_listed=1 AND s.is_sellable=1
    AND sp.deleted_at IS NULL AND sp.status='active' AND u.is_enabled=1 AND s.unit_id>0"""


def resolve(cur, m):
    template = m.get("templateId", "")
    if template == "custom:gift-box":
        return
    sku = m.get("sku", {})
    key = sku.get("id") or sku.get("skuId") or m.get("color", {}).get("skuKey")
    if key is not None and not re.fullmatch("[1-9][0-9]{0,17}", str(key)):
        return
    # productPreview may reflect the first variant of an SPU. Never read identity from it.
    cur.execute(SKU + (" AND s.id=%s" if key else " AND s.sku_no=%s"), (int(key) if key else m["productCode"],))
    row = cur.fetchone()
    if not row or (template.startswith("spu:") and template != f"spu:{row['spu_id']}"):
        return
    if m.get("planned_unit") and m["planned_unit"] != row["unit_name"]:
        return
    return row


def prepare(db, cur, item, m, projects):
    missing = {}
    qty = item["planned_quantity"]
    if not qty:
        missing["planned_quantity"] = "请填写计划数量"
    if not item["artwork_urls"] or item["previews"].keys() != item["artwork_urls"].keys():
        missing["artwork"] = "缺永久面图，请先重新发布到 OSS"
    product, line = None, None
    if item["kind"] == "gift_box":
        product = resolve(cur, m)
        if not product:
            missing["sku"] = "请手动选择在售 SKU 并核对单位"
        else:
            product["is_stock_item"] = int(db._sku_tracks_inventory(product))
    else:
        raw = m.get("process", {}).get("making")
        if not isinstance(raw, dict):
            missing["making"] = "请补充泡袋加工服务"
        else:
            small = raw.get("project_code") == making.SMALL
            try:
                order = making.studio_selection(raw, projects, m)
                if order.project_code not in making.POUCH_FINISH or order.bag_style != item["bag_style"]:
                    raise ValueError()
                quote = making.calculate(projects, order)
                if small and not order.color_name:
                    missing["color_name"] = "请选烫金业务色"
                elif small and quote["total_price"] is not None and not quote["sku_id"]:
                    missing["blank_sku"] = "请为业务色关联空白袋 SKU"
                if quote["total_price"] is None or qty != order.qty:
                    raise ValueError()
                sku = None
                if small and quote["sku_id"]:
                    cur.execute(SKU + " AND s.id=%s", (quote["sku_id"],))
                    sku = cur.fetchone()
                    if not sku:
                        missing["blank_sku"] = making.BLANK_SKU_UNAVAILABLE
                if not missing:
                    line = dict(
                        product_id=quote["sku_id"] or 0,
                        unit_id=sku["unit_id"] if sku else 1,
                        unit_name=sku["unit_name"] if sku else "个",
                        is_stock_item=int(making.blank_tracks_inventory(db, sku)) if sku else 0,
                        title=quote["title"],
                        spec=order.color_name,
                        buy_number=qty,
                        price=quote["unit_price"],
                        making=order.model_dump(),
                        making_total=quote["total_price"],
                    )
            except making.BlankSkuUnavailable:
                missing["blank_sku"] = making.BLANK_SKU_UNAVAILABLE
            except ValueError:
                missing["making"] = "请核对加工服务、袋型、颜色和数量"
    item.update(
        missing=missing,
        requires_manual_sku="sku" in missing,
        product=product,
        line=line,
        tea_packing=m.get("process", {}).get("tea_packing") is True,
    )


def prepare_selection(db, c, user, refs, *, body=None):
    orders = [archive.authorized(c, user, r["order_id"]) for r in refs]
    if body is not None:
        customer_id = body.get("customer_id")
        require(
            type(customer_id) is int and all(order["customer_id"] == customer_id for order in orders),
            "客户与设计稿不一致",
            "CUSTOMER_MISMATCH",
        )
        key, digest = archive.identity(body, user["id"])
        receipt = db.query(
            """SELECT d.payload_digest,s.id,s.sales_no FROM design_checkout d
            JOIN sales_order s ON s.id=d.sales_order_id WHERE d.request_id=%s""",
            (key,),
        )
        if receipt:
            row = receipt[0]
            require(row["payload_digest"] == digest, "request_id 已用于其他请求", "REQUEST_CONFLICT", 409)
            return dict(code=0, data=dict(id=row["id"], sales_id=row["id"], sales_no=row["sales_no"]))
    cid = orders[0]["customer_id"]
    versions = []
    for order, ref in zip(orders, refs):
        archive.current(order, ref, cid)
        item, m = archive.describe(c, c.execute(archive.VERSIONS + " AND o.id=?", (order["id"],)).fetchone())
        require(item["confirmations"], "请先确认设计稿", "UNCONFIRMED", 409)
        if item["kind"] == "pouch":
            template = m.get("templateId", "")
            raw = m.get("process", {}).get("making")
            item["bag_style"] = m.get("bag_style") or (
                template[6:]
                if template.startswith("pouch:")
                else raw.get("bag_style")
                if isinstance(raw, dict)
                else None
            )
        versions.append((item, m))
    customers = db.query(
        """SELECT id,name,is_monthly_customer FROM party
                           WHERE id=%s AND kind='customer' AND deleted_at IS NULL""",
        (cid,),
    )
    require(customers, "客户不存在", "NOT_FOUND", 404)
    items = [i for i, m in versions]
    claims(db, c, items)
    require(not any(i.get("sales_no") for i in items), "此版本已开单，请刷新", "ALREADY_ORDERED", 409)
    with db.transaction() as cur:
        projects = making.projects(cur) if any(i["kind"] == "pouch" for i in items) else None
        for item, m in versions:
            prepare(db, cur, item, m, projects)
    return dict(customer=customers[0], items=items)


def checkout(service, c, user, body):
    lines = body.get("products")
    require(isinstance(lines, list) and all(isinstance(x, dict) for x in lines))
    refs = archive.references([x["design"] for x in lines if "design" in x])
    data = prepare_selection(service.db, c, user, refs, body=body)
    if "code" in data:
        return data
    cid = data["customer"]["id"]
    override = body.get("confirm_new_version") is True
    require(not override or user["role"] == "admin", "仅管理员能确认新版另开", "FORBIDDEN", 403)
    require(
        override or not any(i.get("previous") for i in data["items"]),
        "旧版已开单，请走变更流程或由管理员确认新版另开",
        "OLDER_VERSION_ORDERED",
        409,
    )
    selected = iter(data["items"])
    sources = {}
    for n, line in enumerate(lines, 1):
        require(type(line.get("buy_number")) in (float, int) and line["buy_number"] > 0, "请填写有效数量")
        require(type(line.get("product_id")) is int and 0 <= line["product_id"] < 2**63, "请核对商品")
        require(
            type(line.get("warehouse_id", body.get("warehouse_id", 2))) is int
            and 0 < line.get("warehouse_id", body.get("warehouse_id", 2)) < 2**63,
            "仓库编号无效",
        )
        require(type(line.get("unit_id")) is int and 0 < line["unit_id"] < 2**63, "请核对商品单位")
        require(type(line.get("price")) in (int, float) and line["price"] > 0, "请填写正确的价格")
        if "design" not in line:
            continue
        item = sources[n] = next(selected)
        require("artwork" not in item["missing"], "请先补全永久生产图", "NO_ARTWORK", 409)
        require(type(line["buy_number"]) is int, "设计款数量须为整数")
        require(isinstance(line.get("making", {}), dict), "请检查加工参数")
        if item["kind"] == "pouch":
            order = making.selection(line.get("making"))
            require(
                order.project_code in making.POUCH_FINISH
                and (not item["bag_style"] or order.bag_style == item["bag_style"]),
                "请按设计袋型选择泡袋加工服务",
            )
        else:
            require(
                "making" not in line
                and line["product_id"]
                and (not item["product"] or line["product_id"] == item["product"]["id"]),
                "请核对设计款 SKU",
            )
            item["screen_print"] |= line.get("screen_print") is True
        item["tea_packing"] = line.get("tea_packing") is True
    require(isinstance(body.get("note", ""), str), "备注须为文字")
    require(
        all(isinstance(body.get(k, ""), str) for k in ("create_time", "pay_status", "pay_type")), "销售参数无效"
    )
    require(type(body.get("warehouse_id", 2)) is int and 0 < body.get("warehouse_id", 2) < 2**63, "仓库编号无效")
    normalized = service.normalize_products(lines, customer_id=cid)
    return service.db.create_sales_order(
        customer_id=cid,
        warehouse_id=body.get("warehouse_id", 2),
        products=normalized,
        create_time=body.get("create_time", ""),
        note=body.get("note"),
        pay_status=body.get("pay_status"),
        pay_type=body.get("pay_type"),
        operator_user_id=user["id"],
        allow_negative_stock=False,
        design_checkout=Checkout(service.db, user["id"], body, sources, override),
    )


class Checkout:
    def __init__(self, db, uid, body, sources, override):
        self.key, self.digest = archive.identity(body, uid)
        self.db, self.uid, self.sources, self.override = db, uid, sources, override

    def reserve(self, cur, products, warehouse, now):
        cur.execute(
            """INSERT INTO design_checkout(request_id,payload_digest,status,created_by_user_id,created_at)
                    VALUES(%s,%s,'pending',%s,%s)""",
            (self.key, self.digest, self.uid, now),
        )
        self.id = cur.lastrowid
        for item in self.sources.values():
            cur.execute(
                "SELECT design_version_id FROM design_order_claim WHERE design_order_id=%s FOR UPDATE",
                (item["order_id"],),
            )
            for row in cur.fetchall():
                require(
                    self.override and row["design_version_id"] != item["version_id"],
                    "设计稿已开单，请核对版本",
                    "ALREADY_ORDERED",
                    409,
                )
        needs = defaultdict(int)
        skus = {}
        for line in products:
            pid = line["product_id"]
            if not pid and line.get("making"):
                continue
            cur.execute(SKU + " AND s.id=%s FOR UPDATE", (pid,))
            sku = cur.fetchone()
            require(
                sku and ("making" in line or sku["unit_id"] == line.get("unit_id")),
                "商品已下架或单位变化，请重新选择",
            )
            wh = line.get("warehouse_id") or warehouse
            cur.execute("SELECT id FROM warehouse WHERE id=%s AND is_enabled=1 FOR UPDATE", (wh,))
            require(cur.fetchone(), "仓库已停用或不存在")
            small = line.get("making", {}).get("project_code") == making.SMALL
            tracks = making.blank_tracks_inventory(self.db, sku) if small else self.db._sku_tracks_inventory(sku)
            if tracks:
                skus[pid] = sku
                needs[pid, wh] += line["buy_number"]
        for (pid, wh), qty in sorted(needs.items()):
            sku = skus[pid]
            cur.execute(
                """SELECT quantity,available_qty FROM inventory_balance
                        WHERE sku_id=%s AND warehouse_id=%s AND unit_id=%s FOR UPDATE""",
                (pid, wh, sku["unit_id"]),
            )
            balance = cur.fetchone() or {}
            available = min(balance.get("quantity") or 0, balance.get("available_qty") or 0)
            require(
                available >= qty,
                f"{sku['title']} 库存不足，合计需 {qty}，可用 {available}，请联系管理员补货",
                "SHORTAGE",
                409,
            )

    def finish(self, cur, sales_id, cid, name, products, now):
        cur.execute("SELECT * FROM sales_order_item WHERE sales_order_id=%s ORDER BY line_no", (sales_id,))
        for line in cur.fetchall():
            n = line["line_no"]
            if n not in self.sources:
                continue
            item = self.sources[n]
            oid, vid = item["order_id"], item["version_id"]
            cur.execute(
                """INSERT INTO design_order_claim
                (design_order_id,design_version_id,checkout_id,sales_order_id,created_at) VALUES(%s,%s,%s,%s,%s)""",
                (oid, vid, self.id, sales_id, now),
            )
            art = item["artwork_urls"]
            bag = art.get("bagFront") or art.get("bagBack")
            workflow = silk = None
            if item["kind"] == "gift_box":
                images = [
                    art[k] for k in ["front", "back", *sorted(f for f in art if f.startswith("inner"))] if k in art
                ]
                require(images, "缺少礼盒永久面图")
                cur.execute(
                    """INSERT INTO workflow_order
                    (workflow_no,customer_id,customer_name_snapshot,sku_id,sku_no_snapshot,goods_name_snapshot,
                     color_snapshot,quantity,unit_id,order_type,order_image_urls,is_screen_print,sales_order_id,
                     remark,source,created_by_user_id,created_at,updated_at)
                    VALUES(%s,%s,%s,%s,%s,%s,%s,%s,%s,'gift_box',%s,%s,%s,%s,'design',%s,%s,%s)""",
                    (
                        f"WF-D{self.id}-{n}",
                        cid,
                        name,
                        line["sku_id"],
                        line["sku_no_snapshot"],
                        line["title_snapshot"],
                        line["color_snapshot"],
                        line["quantity"],
                        line["unit_id"],
                        encode(images),
                        int(item["screen_print"]),
                        sales_id,
                        f"{item['number']} · {item['title']} V{item['seq']}",
                        self.uid,
                        now,
                        now,
                    ),
                )
                workflow = cur.lastrowid
                cur.execute("UPDATE sales_order_item SET workflow_order_id=%s WHERE id=%s", (workflow, line["id"]))
                cur.execute(
                    """INSERT INTO workflow_order_log(workflow_order_id,action,operator_user_id,note,created_at)
                            VALUES(%s,'create',%s,'设计稿开单',%s)""",
                    (workflow, self.uid, now),
                )
                if item["screen_print"]:
                    silk = bag_print.sync_from_workflow_order(
                        self.db, workflow, self.uid, cursor=cur, bag_artwork_url=bag
                    )
                    require(silk, "提袋工单创建失败")
            source = item["confirmations"][0]
            specs = {
                k: item[k]
                for k in (
                    "title",
                    "seq",
                    "kind",
                    "product_code",
                    "product_name",
                    "dimensions",
                    "planned_unit",
                    "screen_print",
                    "tea_packing",
                    "confirmations",
                    "customer_ref",
                    "internal_ref",
                )
            }
            cur.execute(
                """INSERT INTO order_design_snapshot
                (checkout_id,sales_order_id,sales_order_item_id,workflow_order_id,bag_print_workorder_id,
                design_order_id,design_version_id,confirmation_source,confirmation_ref_id,artwork_urls_json,
                bag_artwork_url,specs_json,making_params_json,created_by_user_id,created_at)
                VALUES(%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s)""",
                (
                    self.id,
                    sales_id,
                    line["id"],
                    workflow,
                    silk,
                    oid,
                    vid,
                    source,
                    item[source + "_ref"],
                    encode(art),
                    bag,
                    encode(specs),
                    encode(products[n - 1]["making"]) if "making" in products[n - 1] else None,
                    self.uid,
                    now,
                ),
            )
        cur.execute(
            "UPDATE design_checkout SET status='completed',sales_order_id=%s WHERE id=%s", (sales_id, self.id)
        )
