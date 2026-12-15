"""Read-only packaging of saved bag images, independent of giftbox rendering."""
from __future__ import annotations

from dataclasses import dataclass
import hashlib
import io
import ipaddress
import json
from pathlib import Path
import re
import socket
import shutil
from urllib.parse import urlsplit
import warnings
import zipfile

from PIL import Image
import requests

from src.engine.native_db import _normalize_public_image_url
from .products import get_product_service

MAX_IMAGE_BYTES = 50 * 1024 * 1024
MAX_EXPORT_BYTES = 200 * 1024 * 1024
MAX_EXPORT_IMAGES = 100
IMAGE_EXTENSIONS = {"PNG": ".png", "JPEG": ".jpg", "WEBP": ".webp", "GIF": ".gif"}


def _safe_name(value, fallback):
    text = re.sub(r'[\x00-\x1f\\/:*?"<>|]+', "-", str(value or "")).strip(" .-")
    return (text[:100].rstrip(" .-") or fallback)


def _urls(value):
    if isinstance(value, str):
        try:
            decoded = json.loads(value)
        except (ValueError, TypeError):
            decoded = [value] if value.strip() else []
        value = decoded
    if not isinstance(value, list):
        return []
    return [str(url).strip() for url in value if isinstance(url, str) and url.strip()]


def _public_image_url(url):
    parsed = urlsplit(url)
    if (parsed.scheme not in {"http", "https"} or not parsed.hostname or parsed.username
            or parsed.password or parsed.port not in (None, 80, 443)):
        raise ValueError("图片地址无效，请检查商品图片")
    if parsed.hostname.lower() not in _trusted_image_hosts():
        raise ValueError("只允许导出已配置商品存储域名的图片")
    addresses = socket.getaddrinfo(parsed.hostname, parsed.port or (443 if parsed.scheme == "https" else 80), type=socket.SOCK_STREAM)
    if not addresses or any(not ipaddress.ip_address(address[4][0]).is_global for address in addresses):
        raise ValueError("不允许读取内网图片地址")


def _trusted_image_hosts():
    from src.core.config import get_config

    config = get_config().oss_config
    domain = str(config.get("domain") or "")
    endpoint = str(config.get("endpoint") or "")
    endpoint_host = urlsplit(endpoint if "://" in endpoint else "https://" + endpoint).hostname
    hosts = {urlsplit(domain if "://" in domain else "https://" + domain).hostname}
    if config.get("bucket") and endpoint_host:
        hosts.add(f"{config['bucket']}.{endpoint_host}")
    return {host.lower() for host in hosts if host}


def download_saved_image(url):
    _public_image_url(url)
    # Saved OSS URLs do not need redirects; do not follow one into an internal host.
    with requests.get(url, stream=True, allow_redirects=False, timeout=(5, 25),
                      headers={"User-Agent": "sjagent-bag-image-export/1.0"}) as response:
        if response.is_redirect:
            raise ValueError("图片地址发生跳转，请更新商品图片地址")
        response.raise_for_status()
        content_type = response.headers.get("Content-Type", "").split(";", 1)[0].lower()
        if content_type and not content_type.startswith("image/"):
            raise ValueError("下载结果不是图片")
        data = bytearray()
        for chunk in response.iter_content(256 * 1024):
            data.extend(chunk)
            if len(data) > MAX_IMAGE_BYTES:
                raise ValueError("单张导出图片不能超过50MB")
        return bytes(data)


def image_extension(data):
    if not isinstance(data, bytes) or not data or len(data) > MAX_IMAGE_BYTES:
        raise ValueError("图片内容为空或超过50MB")
    try:
        with warnings.catch_warnings():
            warnings.simplefilter("error", Image.DecompressionBombWarning)
            with Image.open(io.BytesIO(data)) as image:
                suffix = IMAGE_EXTENSIONS.get(image.format)
                if not suffix or image.width * image.height > 100_000_000:
                    raise ValueError("图片格式或像素不受支持")
                image.verify()
            with Image.open(io.BytesIO(data)) as image:
                image.load()
        return suffix
    except Exception as error:
        raise ValueError("图片损坏或格式无效，请重新保存商品图片") from error


@dataclass(frozen=True)
class BagImageExportResult:
    filename: str
    path: Path


def jpeg_bytes(image):
    rgba = image.convert('RGBA')
    background = Image.new('RGB', rgba.size, 'white')
    background.paste(rgba, mask=rgba.getchannel('A'))
    output = io.BytesIO()
    background.save(output, 'JPEG', quality=95, subsampling=0)
    return output.getvalue()


class BagImageExportService:
    def __init__(self, *, product_service=None, image_fetcher=None):
        self.products = product_service or get_product_service()
        self.fetch_image = image_fetcher or download_saved_image

    def preview(self, product_id):
        if isinstance(product_id, list):
            if not 1 <= len(product_id) <= 20 or any(type(value) is not int or value <= 0 for value in product_id):
                raise ValueError("每批请选择1至20款泡袋")
            products = [self.preview(value) for value in dict.fromkeys(product_id)]
            if len({item['spu_id'] for item in products}) != len(products):
                raise ValueError("同款泡袋请勿重复选择不同颜色")
            result = {"products": products, "title": f"泡袋批量导出（{len(products)}款）",
                      "image_count": sum(item['image_count'] for item in products)}
            result['manifest_token'] = hashlib.sha256(json.dumps(result, sort_keys=True, ensure_ascii=False).encode()).hexdigest()
            return result
        product = self.products.info(int(product_id))
        if not product:
            raise LookupError("商品不存在或已删除")
        if product.get("product_type") not in {"bag", "bubble_bag"}:
            raise ValueError("此功能仅支持泡袋图片导出")
        spu_id = int(product.get("spu_id") or 0)
        if not spu_id:
            raise ValueError("泡袋商品归属无效，请检查商品资料")
        assets = self.products.media_assets(spu_id=spu_id, include_pending=False, limit=1000)
        assets = [asset for asset in assets if int(asset.get("spu_id") or 0) == spu_id
                  and str(asset.get("is_active", 1)).lower() not in {"0", "false"}]
        assets.sort(key=lambda asset: (int(asset.get("sort_order") or 0), -int(asset.get("id") or 0)))
        # Media deletion does not rewrite legacy SKU URL arrays; honor its tombstones.
        inactive = self.products.db.query(
            """SELECT pm.url FROM product_media pm
               LEFT JOIN product_sku s ON s.id=pm.sku_id AND s.deleted_at IS NULL
               WHERE pm.is_active=0 AND COALESCE(pm.spu_id, s.spu_id)=%s
                 AND pm.media_type IN ('main', 'main_image', 'detail', 'detail_image', 'image', 'color_image')""",
            (spu_id,),
        )
        blocked_urls = {_normalize_public_image_url(row.get("url")) for row in inactive} - {
            _normalize_public_image_url(asset.get("url")) for asset in assets if asset.get("source") != "sku_image"}
        groups, seen = [], set()

        def group(key, label, candidates):
            images = []
            for url, name in candidates:
                url = _normalize_public_image_url(url)
                if not url or url in seen or url in blocked_urls:
                    continue
                seen.add(url)
                images.append({"url": url, "name": str(name or label)})
            if images:
                groups.append({"key": key, "label": label, "images": images})

        main = [(url, "主图") for url in _urls(product.get("main_images_list"))]
        main += [(product.get("images") or product.get("main_image_url"), "主图")]
        main += [(asset.get("url"), "主图") for asset in assets if asset.get("media_type") in {"main", "main_image"}]
        group("main", "主图", main)
        if not groups:
            raise ValueError("此泡袋缺少主图，请先在商品编辑中保存主图")
        group("color", "颜色图", [(asset.get("url"), asset.get("sku_color") or asset.get("color") or "颜色图")
              for asset in assets if asset.get("media_type") in {"color_image", "image"}])
        details = [(url, "详情图") for url in _urls(product.get("detail_image_urls"))]
        details += [(asset.get("url"), "详情图") for asset in assets if asset.get("media_type") in {"detail", "detail_image"}]
        group("detail", "详情图", details)
        if not any(item["key"] == "detail" for item in groups):
            raise ValueError("此泡袋缺少详情图，请先在商品编辑中保存详情图")
        count = sum(len(item["images"]) for item in groups)
        if count > MAX_EXPORT_IMAGES:
            raise ValueError("一次最多导出100张图片，请先整理商品图片")
        result = {"product_id": int(product_id), "spu_id": spu_id,
                  "title": str(product.get("title") or product.get("name") or "泡袋"),
                  "image_count": count, "groups": groups}
        result["manifest_token"] = hashlib.sha256(json.dumps(result, sort_keys=True, ensure_ascii=False).encode()).hexdigest()
        return result

    def export_zip(self, product_id, directory, *, manifest_token=None, progress_callback=None):
        if isinstance(product_id, list):
            return self.export_batch(product_id, directory, manifest_token=manifest_token, progress_callback=progress_callback)
        manifest = self.preview(product_id)
        if manifest_token is not None and manifest_token != manifest["manifest_token"]:
            raise ValueError("商品图片已变更，请重新打开导出窗口核对")
        directory = Path(directory)
        directory.mkdir(parents=True, exist_ok=True)
        partial, target = directory / "images.partial", directory / "images.zip"
        total_bytes, completed = 0, 0
        try:
            with zipfile.ZipFile(partial, "w", compression=zipfile.ZIP_STORED) as archive:
                for group in manifest["groups"]:
                    for index, image in enumerate(group["images"], 1):
                        label = f"{group['label']}第{index}张"
                        try:
                            data = self.fetch_image(image["url"])
                            suffix = image_extension(data)
                        except Exception as error:
                            raise ValueError(f"{label}下载失败或图片损坏，请检查商品图片后重试") from error
                        stem = _safe_name(image["name"], group["label"])
                        if group['key'] == 'detail':
                            with Image.open(io.BytesIO(data)) as original:
                                if original.height < 2:
                                    raise ValueError("详情图高度不足，无法切成两张")
                                middle = original.height // 2
                                for part, (top, bottom) in enumerate(((0, middle), (middle, original.height)), 1):
                                    output = jpeg_bytes(original.crop((0, top, original.width, bottom)))
                                    total_bytes += len(output)
                                    if total_bytes > MAX_EXPORT_BYTES:
                                        raise ValueError("导出图片总量超过200MB，请分批导出")
                                    archive.writestr(f"详情图/{index:02d}-{part}-{stem}.jpg", output)
                        else:
                            if suffix != '.jpg':
                                with Image.open(io.BytesIO(data)) as original:
                                    data = jpeg_bytes(original)
                            total_bytes += len(data)
                            if total_bytes > MAX_EXPORT_BYTES:
                                raise ValueError("导出图片总量超过200MB，请分批导出")
                            archive.writestr(f"{group['label']}/{index:02d}-{stem}.jpg", data)
                        completed += 1
                        if progress_callback:
                            progress_callback("images", 10 + int(75 * completed / manifest["image_count"]),
                                              f"已读取 {completed}/{manifest['image_count']} 张图片")
                if progress_callback:
                    progress_callback("archive", 95, "正在完成图片压缩包")
            partial.replace(target)
        except Exception:
            partial.unlink(missing_ok=True)
            target.unlink(missing_ok=True)
            raise
        return BagImageExportResult(_safe_name(manifest["title"], "泡袋") + "-泡袋图片.zip", target)

    def export_batch(self, ids, directory, *, manifest_token=None, progress_callback=None):
        manifest = self.preview(ids)
        if manifest_token != manifest['manifest_token']:
            raise ValueError("商品图片已变更，请重新核对")
        directory = Path(directory)
        directory.mkdir(parents=True, exist_ok=True)
        target, partial = directory / 'images.zip', directory / 'images.partial'
        total = 0
        try:
            with zipfile.ZipFile(partial, 'w', compression=zipfile.ZIP_STORED) as merged:
                for index, product in enumerate(manifest['products'], 1):
                    folder = directory / f'product-{index}'
                    try:
                        result = self.export_zip(product['product_id'], folder, manifest_token=product['manifest_token'])
                        prefix = f"{_safe_name(product['title'], '泡袋')}-SPU{product['spu_id']}"
                        with zipfile.ZipFile(result.path) as source:
                            for entry in source.infolist():
                                total += entry.file_size
                                if total > 500 * 1024 * 1024:
                                    raise ValueError("批量导出图片超过500MB，请分批导出")
                                with source.open(entry) as incoming, merged.open(prefix + '/' + entry.filename, 'w') as outgoing:
                                    shutil.copyfileobj(incoming, outgoing, 256 * 1024)
                    except Exception as error:
                        raise ValueError(f"{product['title']}：{error}") from error
                    finally:
                        shutil.rmtree(folder, ignore_errors=True)
                    if progress_callback:
                        progress_callback('images', 10 + int(80 * index / len(manifest['products'])), f"已完成 {index}/{len(manifest['products'])} 款泡袋")
            partial.replace(target)
        except Exception:
            partial.unlink(missing_ok=True)
            target.unlink(missing_ok=True)
            raise
        return BagImageExportResult('泡袋批量图片.zip', target)
