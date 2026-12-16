"""Render a single case upload. EPS requires a non-root Debian worker."""

from io import BytesIO
import os
from pathlib import Path
import re
import struct
import subprocess
import sys
import tempfile
from typing import BinaryIO

from PIL import Image, ImageCms, ImageOps

_FORMATS = {".jpg": "JPEG", ".jpeg": "JPEG", ".png": "PNG", ".webp": "WEBP"}
_MAX_BYTES = 50 * 1024 * 1024
_MAX_PIXELS = 40_000_000
_EDGE = 4000
_TIMEOUT = 30


def _eps_resolution(stream: BinaryIO, size: int) -> float:
    prefix = stream.read(12)
    offset, length = 0, size
    # DOS EPS may have a binary preview outside the PostScript section.
    if prefix.startswith(b"\xc5\xd0\xd3\xc6"):
        if len(prefix) != 12:
            raise ValueError("EPS 文件头不完整")
        offset, length = struct.unpack_from("<II", prefix, 4)
        if offset < 30 or offset + length > size:
            raise ValueError("EPS 文件预览头损坏")
    stream.seek(offset)
    lines = stream.read(min(length, 65536)).splitlines()

    if not lines or not re.fullmatch(rb"%!PS-Adobe-\d\.\d[ \t]+EPSF-\d\.\d\s*", lines[0]):
        raise ValueError("文件内容不是有效的 EPS")
    boxes = {}
    for line in lines[1:]:
        if line.startswith(b"%%EndComments") or not line.startswith(b"%"):
            break
        key, _, value = line.partition(b":")
        if key not in (b"%%BoundingBox", b"%%HiResBoundingBox"):
            continue
        if value.strip() == b"(atend)":
            continue
        parts = value.split()
        if len(parts) != 4 or not all(re.fullmatch(rb"[+-]?(?:\d+\.?\d*|\.\d+)", p) for p in parts):
            raise ValueError("EPS 画框坐标无效")
        x0, y0, x1, y1 = map(float, parts)
        if max(map(abs, (x0, y0, x1, y1))) > 1_000_000 or x1 <= x0 or y1 <= y0:
            raise ValueError("EPS 画框尺寸无效")
        boxes[key] = max(x1 - x0, y1 - y0)
    edge = boxes.get(b"%%HiResBoundingBox") or boxes.get(b"%%BoundingBox")
    if not edge:
        raise ValueError("EPS 文件头缺少有效的 BoundingBox 画框，请重新导出")
    return min(2400.0, 72 * _EDGE / edge)


def _eps_credentials() -> dict:
    if sys.platform != "linux":
        raise ValueError("EPS 渲染需要 Linux 安全沙箱")
    if os.geteuid() != 0:
        return {}
    import pwd

    try:
        nobody = pwd.getpwnam("nobody")
    except (KeyError, OSError) as exc:
        raise ValueError("EPS 沙箱缺少 nobody 低权限账户") from exc
    if nobody.pw_uid <= 0 or nobody.pw_gid <= 0:
        raise ValueError("EPS 沙箱 nobody 账户权限配置不安全")
    return {"user": nobody.pw_uid, "group": nobody.pw_gid, "extra_groups": []}


def _eps_command(fd: int, dpi: float) -> list[str]:
    # No host root, home, application directory, network or writable host mount.
    command = [
        "/usr/bin/bwrap", "--unshare-user", "--unshare-pid", "--unshare-net",
        "--unshare-ipc", "--unshare-uts", "--disable-userns", "--cap-drop", "ALL",
        "--die-with-parent", "--new-session", "--clearenv",
        "--setenv", "HOME", "/tmp", "--setenv", "TMPDIR", "/tmp",
        "--setenv", "LC_ALL", "C",
    ]
    # Debian's GS resources include symlinks to separate ICC, font and config trees.
    for path in ("/usr/bin/gs", "/usr/bin/prlimit", "/usr/lib", "/lib",
                 "/usr/share/ghostscript", "/usr/share/color/icc/ghostscript"):
        command.extend(["--ro-bind", path, path])
    for path in ("/lib64", "/usr/lib64", "/etc/ld.so.cache", "/etc/ghostscript",
                 "/var/lib/ghostscript", "/etc/fonts", "/usr/share/fonts",
                 "/usr/share/fontconfig", "/var/cache/fontconfig", "/usr/share/poppler",
                 "/usr/share/cmap", "/etc/papersize"):
        command.extend(["--ro-bind-try", path, path])
    return command + [
        "--dev-bind", "/dev/null", "/dev/null",
        "--ro-bind-data", str(fd), "/input.eps",
        "--size", str(128 << 20), "--tmpfs", "/tmp", "--chdir", "/tmp",
        "--remount-ro", "/", "--",
        "/usr/bin/prlimit", "--as=1073741824", "--cpu=20", "--fsize=67108864",
        "--nofile=64", "--nproc=16", "--core=0", "--",
        "/usr/bin/gs", "-q", "-dSAFER", "-dBATCH", "-dNOPAUSE", "-dEPSCrop",
        "-dTextAlphaBits=4", "-dGraphicsAlphaBits=4", "-dNumRenderingThreads=1",
        f"-r{dpi:.8f}", "-sDEVICE=ppmraw", "-sstdout=%stderr", "-sOutputFile=%stdout",
        "-f", "/input.eps",
    ]


def _render_eps(source: Path, size: int) -> Image.Image:
    # A regular anonymous file, not a pipe: RLIMIT_FSIZE bounds output even if
    # the document changes page geometry or writes multiple pages.
    with source.open("rb", buffering=0) as stream, tempfile.TemporaryFile() as raster:
        dpi = _eps_resolution(stream, size)
        credentials = _eps_credentials()
        # Share only the validated read-only descriptor, rewound at OS level.
        # The unprivileged child cannot traverse the caller's 0700 directory.
        stream.seek(0)
        fd = stream.fileno()
        try:
            subprocess.run(
                _eps_command(fd, dpi), check=True, timeout=_TIMEOUT, env={}, cwd="/",
                pass_fds=(fd,), **credentials,
                stdin=subprocess.DEVNULL, stdout=raster, stderr=subprocess.DEVNULL,
            )
        except subprocess.TimeoutExpired as exc:
            raise ValueError("EPS 渲染超时，请简化文件后重试") from exc
        except OSError as exc:
            raise ValueError("无法启动 EPS 安全沙箱，请检查 bubblewrap 安装和权限") from exc
        except subprocess.CalledProcessError as exc:
            raise ValueError("EPS 渲染失败，请检查文件、资源限制及 Ghostscript 沙箱配置") from exc
        raster.seek(0)
        with Image.open(raster, formats=["PPM"]) as image:
            if image.mode != "RGB" or max(image.size) > _EDGE + 1:
                raise ValueError("EPS 渲染尺寸超出限制")
            image.load()
            if raster.read(1):
                raise ValueError("仅支持单页 EPS 文件")
            return image.copy()


def _read_image(source: Path, fmt: str, srgb: ImageCms.ImageCmsProfile) -> Image.Image:
    with Image.open(source, formats=[fmt]) as image:
        if image.format != fmt:
            raise ValueError("图片格式与扩展名不符")
        if image.width * image.height > _MAX_PIXELS:
            raise ValueError("图片像素超过 4000 万限制")
        if getattr(image, "is_animated", False):
            raise ValueError("仅支持静态图片")
        image.load()
        ImageOps.exif_transpose(image, in_place=True)
        if image.mode.startswith("I;16") or image.mode == "I":
            image = image.point(lambda x: x * (1 / 257)).convert("L")
        alpha = None
        if "A" in image.getbands() or "transparency" in image.info:
            alpha = image.convert("RGBA").getchannel("A")
        mode = {"L": "L", "LA": "L", "CMYK": "CMYK"}.get(image.mode, "RGB")
        profile = image.info.get("icc_profile")
        if profile:
            try:
                rgb = ImageCms.profileToProfile(
                    image.convert(mode), BytesIO(profile), srgb, outputMode="RGB",
                )
            except (ImageCms.PyCMSError, ValueError, OSError, TypeError) as exc:
                raise ValueError("图片 ICC 色彩配置无效，请转换为 sRGB 后重试") from exc
        else:
            rgb = image.convert("RGB")
        if alpha is not None:
            rgb.paste((255, 255, 255), mask=ImageOps.invert(alpha))
        return rgb


def render_case(source: Path, extension: str, output: Path) -> tuple[int, int]:
    """Write an sRGB JPEG atomically. The caller retains ownership of source."""
    if extension not in _FORMATS and extension != ".eps":
        raise ValueError("仅支持 JPG、JPEG、PNG、WebP 和 EPS 文件")
    try:
        if not source.is_file() or source.resolve() == output.resolve():
            raise ValueError("案例源文件或输出路径无效")
        size = source.stat().st_size
        if not 0 < size <= _MAX_BYTES:
            raise ValueError("文件为空或大小超过 50 MB")
        srgb = ImageCms.ImageCmsProfile(ImageCms.createProfile("sRGB"))
        if extension == ".eps":
            rgb = _render_eps(source, size)
        else:
            rgb = _read_image(source, _FORMATS[extension], srgb)
    except Image.DecompressionBombError as exc:
        raise ValueError("图片像素超出限制") from exc
    except (OSError, SyntaxError, struct.error, ImageCms.PyCMSError) as exc:
        raise ValueError("图片损坏、格式与扩展名不符或无法解码") from exc

    with rgb:
        rgb.thumbnail((_EDGE, _EDGE), Image.Resampling.LANCZOS, reducing_gap=None)
        rgb.info.clear()
        temp = None
        try:
            with tempfile.NamedTemporaryFile(dir=output.parent, delete=False) as stream:
                temp = Path(stream.name)
                rgb.save(stream, "JPEG", quality=95, subsampling=0, icc_profile=srgb.tobytes())
            temp.replace(output)
        except OSError as exc:
            raise ValueError("案例 JPG 保存失败，请检查磁盘空间和目录权限") from exc
        finally:
            if temp is not None:
                temp.unlink(missing_ok=True)
        return rgb.size
