"""Deterministic photo follow-ups, serialized by the bot's per-DM queue."""

import re
import secrets
import threading
import time
from collections import OrderedDict
from dataclasses import dataclass

from src.core import pouch_vision_client

from . import media, pouch_images
from . import pouch_store as store

TTL = 300
ORDER = "一二三"
SELECTION = re.compile(r"(?:选|把)?第\s*[一二三123]\s*[个款]?。?")
CONFIRM = re.compile(r"确认下架\s+([1-9][0-9]{0,18})\s+([0-9]{6})")
RESTORE = re.compile(r"恢复上架\s+([1-9][0-9]{0,18})")


@dataclass
class Photo:
    hits: list
    expires: float
    pending: tuple[store.Product, str] | None = None
    choosing: bool = False


def may_reply_with_card(msg):
    # A queued follow-up can arrive before the preceding search populates the cache.
    return not msg.is_group and (
        bool(msg.photos) or "下架" in msg.content or SELECTION.fullmatch(msg.content) is not None
    )


def link(hit):
    url = hit.get("image_url") or ""
    return f"[主图]({url})" if url.startswith(("https://", "http://")) else "主图不可用"


def options(msg, hits, admin, prefix="", *, with_card=True):
    lines = []
    for i, h in enumerate(hits, 1):
        colors = "、".join(c["color"] or c["sku_no"] for c in h["matched_colors"])
        display_price = f" {pouch_images.price(h)}" if with_card else ""
        lines.append(
            f"{i}. {h['title']} SPU {h['spu_id']} SKU {h['sku_no'] or h['sku_id']} "
            f"{colors}{display_price} 相似度 {h['score_pct']}% {'在架' if h['is_listed'] else '已下架'} {link(h)}"
        )
    hint = "可说「查第1个库存」" + ("或「把第1个下架」。" if admin else "。")
    lines.append(hint)
    if with_card:
        msg.preview = pouch_images.prepare(hits, prefix.strip() or hint)
    return prefix + "\n".join(lines)


def select(msg, hits, admin, *, with_card=True):
    text = msg.content
    explicit = re.search(r"SPU\s*([0-9]+)", text, re.IGNORECASE)
    if explicit:
        for h in hits:
            if str(h["spu_id"]) == explicit[1]:
                return h
        raise store.Refused("请指定列表内的 SPU。")
    position = re.search(r"第\s*([0-9]+|[一二三四五六七八九十]+)", text)
    if position:
        n = position[1]
        for i, h in enumerate(hits):
            if n in (str(i + 1), ORDER[i]):
                return h
        raise store.Refused("请指定列表内的序号。")
    if hits[0]["score_pct"] < 80 or (
        len(hits) > 1 and hits[0]["score_pct"] - hits[1]["score_pct"] < 5
    ):
        raise store.Refused(
            options(msg, hits, admin, "识别不确定，请明确指定第几款。\n", with_card=with_card)
        )
    return hits[0]


class Photos:
    def __init__(self):
        self.cache = OrderedDict()
        self.lock = threading.Lock()

    def lookup(self, user, replace):
        with self.lock:
            while (
                self.cache
                and next(iter(self.cache.values())).expires <= time.monotonic()
            ):
                self.cache.popitem(last=False)
            return self.cache.pop(user, None) if replace else self.cache.get(user)

    def route(self, bot, msg, admin):
        text = msg.content
        command = text.startswith(("确认下架", "恢复上架"))
        if msg.is_group:
            if command:
                raise store.Refused("仅限企微单聊商品管理员。")
            return None
        photo = self.lookup(msg.user_id, replace=False)
        if msg.photos:
            if not store.internal(bot, msg):
                raise store.Refused("仅限已授权内部单聊。")
            if len(msg.photos) != 1:
                raise store.Refused("请一次只发一张照片。")
            data = media.read_photo(msg.photos[0])
            if not data:
                raise store.Refused("图片无效或已过期，请重发单张照片或使用文字。")
            try:
                hits = pouch_vision_client.search_pouch_by_image(
                    data, top_k=5, include_unlisted=False
                )["spu_results"][:3]
            except Exception:  # noqa: BLE001 - do not expose transport details
                raise store.Refused("识图暂不可用，请稍后重发照片。") from None
            if not hits:
                raise store.Refused("没有识别到在架泡袋，请换张照片。")
            with self.lock:
                photo = self.cache[msg.user_id] = Photo(hits, time.monotonic() + TTL)
                if len(self.cache) > 1024:
                    self.cache.popitem(last=False)
        if command:
            if not admin or not store.admin(bot, msg):
                if photo:
                    photo.pending = None
                raise store.Refused("仅限企微单聊商品管理员。")
            if msg.transcript is not None or msg.photos or msg.raw["body"].get("quote"):
                raise store.Refused("必须单独发送文字指令，语音或引用不能确认。")
            restore = RESTORE.fullmatch(text)
            confirm = CONFIRM.fullmatch(text)
            pending = photo.pending if photo else None
            if photo:
                photo.pending = None
            if restore:
                return store.change(bot, msg, int(restore[1]))
            if (
                not confirm
                or not pending
                or (confirm[1], confirm[2]) != (str(pending[0].spu), pending[1])
            ):
                raise store.Refused("确认单无效或已过期，请重新发起。")
            return store.change(
                bot, msg, pending[0].spu, confirmed=pending[0], code=pending[1]
            )
        if not photo:
            return None
        allowed = admin and store.admin(bot, msg)
        if (photo.pending or photo.choosing) and re.fullmatch(
            r"(取消|算了|不用了|不要下架|别下架)[。！]?", text
        ):
            photo.pending = None
            photo.choosing = False
            return "已取消，未下架。"
        if photo.pending and re.fullmatch(r"(好|好的|可以|确认|是的)[。！]?", text):
            raise store.Refused("未下架。请单独发文字，按提示填写 SPU 编号和确认码。")
        if "下架" in text or (photo.choosing and SELECTION.fullmatch(text)):
            photo.pending = None
            if not allowed:
                raise store.Refused("仅限企微单聊商品管理员下架。")
            photo.choosing = True
            hit = select(msg, photo.hits, allowed)
            photo.choosing = False
            product = store.preview(bot, msg, hit["spu_id"])
            if product.title != hit["title"] or photo.expires <= time.monotonic():
                raise store.Refused("商品已变动或照片已过期，请重新识图。")
            code = f"{secrets.randbelow(1000000):06d}"

            command_text = f"确认下架 {product.spu} {code}"
            reply = (
                f"{product.title} SPU {product.spu} {pouch_images.price(hit)} 将下架 {len(product.colors)} 个在架 SKU："
                f"{'、'.join(product.colors)} {link(hit)}\n请在识图后5分钟内单独文字回复："
                f"\n{command_text}"
            )
            if len(reply) > 1000:
                raise store.Refused("确认明细过长，请在后台核对。")
            msg.preview = pouch_images.prepare(
                [hit], "请在识图后 5 分钟内单独发送确认指令",
                colors=product.colors, instruction=command_text,
            )
            if photo.expires <= time.monotonic():
                msg.preview = None
                raise store.Refused("照片已过期，请重新识图。")
            photo.pending = product, code
            return reply
        if "库存" in text and (
            msg.photos or re.search("这|它|第|^查一下库存|^查库存|^库存", text)
        ):
            return store.inventory(select(msg, photo.hits, allowed, with_card=False))
        if msg.photos:
            return options(msg, photo.hits, allowed)
        return None
