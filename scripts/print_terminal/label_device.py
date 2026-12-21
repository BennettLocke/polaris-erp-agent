"""Standalone copy of the validated 60x40 driver. No legacy poller or credentials."""
import base64
import io
from contextlib import contextmanager

from PIL import Image, ImageDraw, ImageWin

def devices():
    import win32print as w
    return sorted(row[2] for row in w.EnumPrinters(w.PRINTER_ENUM_LOCAL | w.PRINTER_ENUM_CONNECTIONS))


@contextmanager
def paper(device, width, height):
    import win32con as c
    import win32gui
    import win32print as w

    if not device or device not in devices() or not (25 <= width <= 110 and 18 <= height <= 150):
        raise ValueError("未绑定可用标签机或纸张尺寸不支持")
    handle = w.OpenPrinter(device)
    try:
        info = w.GetPrinter(handle, 2)
        if info["Status"] & (1 | 2 | 8 | 16 | 128 | 4194304):
            raise ValueError("打印机暂停、离线或缺纸，请检查设备")
        dm = info["pDevMode"]
        dm.PaperSize = c.DMPAPER_USER
        dm.PaperWidth, dm.PaperLength = round(width * 10), round(height * 10)
        dm.Orientation, dm.Copies = 1, 1
        dm.Fields = (dm.Fields | c.DM_PAPERWIDTH | c.DM_PAPERLENGTH | c.DM_PAPERSIZE |
                     c.DM_ORIENTATION | c.DM_COPIES) & ~c.DM_FORMNAME
        dc = win32gui.CreateDC("WINSPOOL", device, dm)
        try:
            dx, dy, pw, ph, ox, oy, aw, ah = [w.GetDeviceCaps(dc, k) for k in (
                c.LOGPIXELSX, c.LOGPIXELSY, c.PHYSICALWIDTH, c.PHYSICALHEIGHT,
                c.PHYSICALOFFSETX, c.PHYSICALOFFSETY, c.HORZRES, c.VERTRES)]
            if not dx or not dy or abs(pw * 25.4 / dx - width) > .6 or abs(ph * 25.4 / dy - height) > .6:
                raise ValueError("驱动返回的纸张尺寸不符，请核对标签纸规格")
            yield dc, (dx, dy, pw, ph, ox, oy, aw, ah)
        finally:
            win32gui.DeleteDC(dc)
    finally:
        w.ClosePrinter(handle)


def label_image(task, caps, config):
    dx, dy, pw, ph, ox, oy, aw, ah = caps
    left = round(config.get("x", 0) * dx / 25.4) - ox
    top = round(config.get("y", 0) * dy / 25.4) - oy
    if task.get("image"):
        with Image.open(io.BytesIO(base64.b64decode(task["image"], validate=True))) as source:
            if source.format != "PNG" or source.size != tuple(round(task[k] * 300 / 25.4) for k in ("width", "height")):
                raise ValueError("价签图像与纸型不匹配")
            image = source.convert("L").resize((pw, ph), Image.Resampling.LANCZOS)
    else:
        if not task.get("calibration"):
            raise ValueError("缺少价签图像")
        image = Image.new("L", (pw, ph), 255)
        pen = ImageDraw.Draw(image)
        pad = round(dx * 2 / 25.4)
        pen.rectangle((pad, pad, pw-pad, ph-pad), outline=0, width=2)
        pen.text((pad*2, pad*2), f'{task["width"]} x {task["height"]} mm  |  TOP', fill=0)
        for mm in range(0, int(task["width"] - 6), 5):
            x = round((mm+3)*dx/25.4)
            pen.line((x, ph//2, x, ph//2 + (20 if mm % 10 == 0 else 10)), fill=0, width=2)
    if config.get("flip"):
        image = image.transpose(Image.Transpose.ROTATE_180)
    image = image.point(lambda v: 255 if v >= 150 else 0)
    bounds = image.point(lambda v: 255-v).getbbox()
    if not bounds or bounds[0]+left < 0 or bounds[1]+top < 0 or bounds[2]+left > aw or bounds[3]+top > ah:
        raise ValueError("价签超出可打印区域，请检查模板边距或偏移")
    return ImageWin.Dib(image.convert("RGB")), (left, top, left+pw, top+ph)


def print_label(task, config):
    import win32print as w
    started = False
    try:
        if config.get("device") != task["device"] or config.get("paused"):
            raise ValueError("打印机已切换或暂停")
        if (task["width"], task["height"]) != (config["width"], config["height"]):
            raise ValueError("本机纸型和价签模板不符，未打印")
        pages = task.get("pages", [task])
        if (not isinstance(pages, list) or not 1 <= len(pages) <= 500 or
                any(type(page.get("copies")) is not int or not 1 <= page["copies"] <= 99 for page in pages) or
                sum(page["copies"] for page in pages) != task["copies"] or task["copies"] > 500):
            raise ValueError("张数无效")
        with paper(task["device"], task["width"], task["height"]) as (dc, caps):
            def prepare(page):
                image = dict(width=task["width"],height=task["height"],image=page.get("image"),
                             calibration=task.get("calibration",False))
                return label_image(image,caps,config)

            # Validate every color before opening the job. Bound the bitmap cache on high DPI devices.
            capacity = max(1, 32*1024*1024 // (4*caps[2]*caps[3]))
            cache = []
            for page in pages:
                bitmap = prepare(page)
                if len(cache)<capacity:
                    cache.append(bitmap)
            started = True
            try:
                job = w.StartDoc(dc, ("SJ Label " + str(task.get("id", "TEST")), None, None, 0))
                for index,page in enumerate(pages):
                    dib,rect = cache[index] if index<len(cache) else prepare(page)
                    for _ in range(page["copies"]):
                        w.StartPage(dc)
                        dib.draw(dc, rect)
                        w.EndPage(dc)
                w.EndDoc(dc)
            except Exception:
                w.AbortDoc(dc)
                raise
        return "sent", f"Windows 作业 {job} · {len(pages)} 个规格 · {task['copies']} 张"
    except Exception as exc:
        return ("unknown" if started else "failed"), str(exc)[:230]
