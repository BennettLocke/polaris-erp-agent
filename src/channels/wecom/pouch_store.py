"""Private WS capability. No registration with Agent, Web or MCP."""

import json
import os
from dataclasses import dataclass

from src.core import pouch_vision_client
from src.core.pouch_rules import is_blank_pouch
from src.core.tools.wecom_tools import is_verified_dm
from src.engine.native_db import get_native_db_client

from .groups import valid


class Refused(Exception):
    pass


def internal(bot, msg):
    return (
        msg.channel == "wecom"
        and not msg.is_group
        and not msg.user_id.lower().startswith(("wm", "wo", "wr"))
        and is_verified_dm(msg.session_id, msg.user_id)
        and bot.authorized(msg)
    )


def admin(bot, msg):
    members = {
        uid.strip() for uid in os.getenv("WECOM_PRODUCT_ADMIN_USERIDS", "").split(",")
    }
    chats = {uid.strip() for uid in os.getenv("WECOM_ALLOWED_CHAT_IDS", "").split(",")}
    return (
        internal(bot, msg)
        and msg.user_id in members
        and members.isdisjoint(chats)
        and all(
            valid(uid) and not uid.lower().startswith(("wm", "wo", "wr"))
            for uid in members
        )
    )


@dataclass(frozen=True)
class Product:
    spu: int
    title: str
    states: list
    colors: list


def _listed(row):
    return (
        row["is_listed"] == 1
        and row["status"] == "active"
        and row["deleted_at"] is None
    )


def _product(cur, spu, restoring=False):
    cur.execute(
        """SELECT title,product_type,status,deleted_at FROM product_spu
                   WHERE id=%s FOR UPDATE""",
        (spu,),
    )
    product = cur.fetchone()
    if (
        not product
        or product["deleted_at"] is not None
        or product["status"] != "active"
    ):
        raise Refused("商品已删除或停用。")
    if product["product_type"] not in ("bag", "bubble_bag"):
        raise Refused("仅限普通泡袋，礼盒等商品禁止操作。")
    cur.execute(
        """SELECT s.id,s.sku_no,s.color,s.status,s.is_listed,s.deleted_at,s.is_sellable,
                   JSON_UNQUOTE(JSON_EXTRACT(a.materials_json,'$.model_family')) AS legacy_family,
                   JSON_UNQUOTE(JSON_EXTRACT(a.materials_json,'$.packaging.packageType')) AS package_type
                   FROM product_sku s
                   LEFT JOIN product_model_binding b ON b.spu_id=s.spu_id
                   LEFT JOIN product_model_asset a ON a.id=b.model_asset_id AND a.deleted_at IS NULL
                   WHERE s.spu_id=%s ORDER BY s.id FOR UPDATE""",
        (spu,),
    )
    rows = cur.fetchall()
    if any(is_blank_pouch(dict(row, title=product["title"])) for row in rows):
        raise Refused("空白泡袋受保护，禁止操作。")
    states = [
        {
            key: r[key]
            for key in ("id", "is_listed", "status", "sku_no", "color", "deleted_at")
        }
        for r in rows
    ]
    for state in states:
        if state["deleted_at"] is not None:
            state["deleted_at"] = str(state["deleted_at"])
    colors = [r["color"] or r["sku_no"] for r in rows if _listed(r)]
    if not restoring and not colors:
        raise Refused("没有在架 SKU，可能已下架。")
    return Product(spu, product["title"], states, colors)


def preview(bot, msg, spu):
    if not admin(bot, msg):
        raise Refused("仅限企微单聊商品管理员。")
    with get_native_db_client().transaction() as cur:
        return _product(cur, spu)


def _restore(cur, product, actor):
    cur.execute(
        """SELECT id,sku_states,restored_at FROM wecom_pouch_snapshot
                   WHERE spu_id=%s ORDER BY id DESC LIMIT 1 FOR UPDATE""",
        (product.spu,),
    )
    row = cur.fetchone()
    if not row or row["restored_at"] is not None:
        raise Refused("没有可恢复的下架记录。")
    original = json.loads(row["sku_states"])
    expected = [state.copy() for state in original]
    for state in expected:
        if _listed(state):
            state["is_listed"] = 0
    if product.states != expected:
        raise Refused("下架后 SKU 有变动，请人工核对，未恢复。")
    for old, current in zip(original, expected):
        if old != current:
            cur.execute(
                """UPDATE product_sku SET is_listed=%s,status=%s,updated_at=NOW()
                           WHERE id=%s AND spu_id=%s""",
                (old["is_listed"], old["status"], old["id"], product.spu),
            )
    cur.execute(
        "UPDATE wecom_pouch_snapshot SET restored_at=NOW(),restored_by=%s WHERE id=%s",
        (actor, row["id"]),
    )


def change(bot, msg, spu, *, confirmed=None, code=None):
    body = msg.raw["body"]
    if (
        not admin(bot, msg)
        or body["msgtype"] != "text"
        or body.get("quote")
        or msg.transcript is not None
        or body["text"]["content"].strip() != msg.content
    ):
        raise Refused("仅限企微单聊商品管理员文字操作。")
    restoring = confirmed is None
    expected = f"恢复上架 {spu}" if restoring else f"确认下架 {spu} {code}"
    if " ".join(msg.content.split()) != expected or (not restoring and not code):
        raise Refused("操作与文字指令不匹配。")
    with get_native_db_client().transaction() as cur:
        product = _product(cur, spu, restoring)
        if restoring:
            _restore(cur, product, msg.user_id)
        else:
            if product != confirmed:
                raise Refused("商品或在架 SKU 已变化，请重新识图确认。")
            cur.execute(
                """INSERT INTO wecom_pouch_snapshot (spu_id,actor_id,sku_states)
                           VALUES (%s,%s,%s)""",
                (spu, msg.user_id, json.dumps(product.states)),
            )
            cur.execute(
                """UPDATE product_sku SET is_listed=0,updated_at=NOW()
                           WHERE spu_id=%s AND is_listed=1 AND status='active' AND deleted_at IS NULL""",
                (spu,),
            )
            if cur.rowcount != len(product.colors):
                raise Refused("在架数量已变化，请重新确认。")
    pouch_vision_client.notify_pouch_index_changed(
        reason="wecom_restore" if restoring else "wecom_offshelf"
    )
    return f"已{'恢复上架' if restoring else '下架'} {product.title}（SPU {spu}）。"


def inventory(hit):
    rows = get_native_db_client().query(
        """SELECT s.sku_no,s.color,b.available_qty,w.name warehouse,u.name unit
           FROM inventory_balance b JOIN product_sku s ON s.id=b.sku_id
           JOIN product_spu sp ON sp.id=s.spu_id JOIN warehouse w ON w.id=b.warehouse_id
           LEFT JOIN product_unit u ON u.id=b.unit_id
           WHERE sp.id=%s AND sp.deleted_at IS NULL AND sp.status='active'
             AND s.status='active' AND s.deleted_at IS NULL AND s.is_listed=1
           ORDER BY s.id,w.id""",
        (hit["spu_id"],),
    )
    lines = [
        f"{r['color'] or r['sku_no']} {r['warehouse']} {r['available_qty']}{r['unit'] or ''}"
        for r in rows
    ]
    return f"{hit['title']} SPU {hit['spu_id']} 可用库存\n" + (
        "\n".join(lines) or "暂无在架库存记录。"
    )
