"""Per-user Windows print terminal. Only consumes explicitly routed jobs."""
import base64
import json
import os
from pathlib import Path
import platform
import subprocess
import tempfile
from urllib import request, error

import win32crypt
import win32gui
import win32print as spool
import win32con as con
from PIL import ImageWin, Image
import pypdfium2 as pdfium
import label_device

BASE = "https://ai.513sjbz.com/api/print-agent/terminals/"
ROOT = Path(os.environ["LOCALAPPDATA"]) / "SijiPrintTerminal"
OPTIONS = ROOT / "options.json"
RECEIPT = ROOT / "receipt.json"


def save(path, value):
    tmp = path.with_suffix(".tmp")
    with tmp.open("w", encoding="utf8") as f:
        json.dump(value, f, ensure_ascii=False)
        f.flush()
        os.fsync(f.fileno())
    os.replace(tmp, path)


def read(path):
    return json.loads(path.read_text(encoding="utf8")) if path.exists() else {}


def protect(token):
    return base64.b64encode(win32crypt.CryptProtectData(token.encode(),None,None,None,None,1)).decode()


def secret(value):
    return win32crypt.CryptUnprotectData(base64.b64decode(value),None,None,None,1)[1].decode()


class NoRedirect(request.HTTPRedirectHandler):
    def redirect_request(self, *args):
        return None


def post(endpoint, body, credential=None):
    headers = {"Content-Type":"application/json","Accept":"application/json"}
    if credential:
        headers["X-Terminal-Token"] = secret(credential)
    req = request.Request(BASE+endpoint, data=json.dumps(body).encode(), headers=headers)
    try:
        with request.build_opener(NoRedirect).open(req,timeout=18) as r:
            result = json.load(r)
    except error.HTTPError as exc:
        try:
            message = json.load(exc).get("msg")
        except Exception:
            message = None
        raise ValueError(message or f"服务器返回 {exc.code}") from None
    if result.get("code") != 0:
        raise ValueError("打印请求失败")
    return result["data"]


def pair(code):
    data = post("pair",dict(machine=platform.node(),code=code))
    return dict(terminal=data["id"],name=data["name"],credential=protect(data["token"]))


def browser():
    for app in ("Microsoft/Edge/Application/msedge.exe","Google/Chrome/Application/chrome.exe"):
        for key in ("ProgramFiles(x86)","ProgramFiles"):
            exe = Path(os.environ[key]) / app
            if exe.is_file():
                return exe
    raise ValueError("销售单需要本机 Edge 或 Chrome")


def render(html, folder):
    source, pdf = folder/"sale.html", folder/"sale.pdf"
    csp = """<meta charset="utf-8"><meta http-equiv="Content-Security-Policy"
      content="default-src 'none'; base-uri 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:">"""
    source.write_text(csp + html, encoding="utf-8")
    subprocess.run([str(browser()),"--headless","--disable-extensions","--no-first-run",
                    "--disable-background-networking","--no-pdf-header-footer","--disable-gpu",
                    "--user-data-dir="+str(folder/"profile"),"--print-to-pdf="+str(pdf),source.as_uri()],
                   timeout=40,check=True,creationflags=subprocess.CREATE_NO_WINDOW,
                   stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL)
    return pdf


def sales(task):
    started = False
    dc = handle = None
    try:
        device = task["device"]
        if not device or device not in label_device.devices() or not 1 <= task["copies"] <= 99:
            raise ValueError("销售单打印机不可用或份数有误")
        html = "<h1>肆计包装 · 销售单试打</h1><p>打印终端测试页，不是销售单。</p>" if task.get("calibration") else task["html"]
        with tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as folder:
            filename = render(html,Path(folder))
            handle = spool.OpenPrinter(device)
            info = spool.GetPrinter(handle,2)
            if info["Status"] & (1|2|8|16|128|4194304):
                raise ValueError("打印机已暂停、离线或缺纸")
            dm = info["pDevMode"]
            dm.Copies = 1
            dm.Fields |= con.DM_COPIES
            dc = win32gui.CreateDC("WINSPOOL",device,dm)
            width,height = [spool.GetDeviceCaps(dc,k) for k in (con.HORZRES,con.VERTRES)]
            with pdfium.PdfDocument(str(filename)) as doc:
                if not 1 <= len(doc) <= 200:
                    raise ValueError("销售单页数异常")
                started=True
                job=spool.StartDoc(dc,("SJ Sales "+str(task["id"]),None,None,0))
                for _ in range(task["copies"]):
                    for page in doc:
                        w,h=page.get_size()
                        image=page.render(scale=min(4,4200/max(w,h))).to_pil().convert("RGB")
                        if (image.width>image.height)!=(width>height):
                            image=image.transpose(Image.Transpose.ROTATE_90)
                        factor=min(width/image.width,height/image.height)
                        dx,dy=round(image.width*factor),round(image.height*factor)
                        x,y=(width-dx)//2,(height-dy)//2
                        spool.StartPage(dc)
                        ImageWin.Dib(image).draw(dc,(x,y,x+dx,y+dy))
                        spool.EndPage(dc)
                        page.close()
                spool.EndDoc(dc)
        return "sent",f"Windows 作业 {job}"
    except Exception as exc:
        if started:
            try:
                spool.AbortDoc(dc)
            except Exception:
                pass
        return ("unknown" if started else "failed"),str(exc)[:220]
    finally:
        if dc:
            win32gui.DeleteDC(dc)
        if handle:
            spool.ClosePrinter(handle)


def tick(options):
    credential = options["credential"]
    if RECEIPT.exists():
        receipt=read(RECEIPT)
        if receipt["terminal"] != options["terminal"]:
            raise ValueError("存在其他终端的回执，请检查配对")
        if post("poll",receipt,credential).get("accepted"):
            RECEIPT.unlink()
            return receipt["message"]
        raise ValueError("回执未确认")
    available = set(label_device.devices())
    label = options.get("label",{})
    devices = {"label":label.get("device",""),"sales":options.get("sales","")}
    active = {k:v if v in available and not options.get(k+"_paused") else "" for k,v in devices.items()}
    result = post("poll",dict(active,label_protocol=2),credential)
    task = result.get("task")
    if not task:
        return result["name"]+" · 在线" + ("" if any(active.values()) else " · 暂无启用的打印机")
    # Persist a non-replayable receipt before the first call to Windows.
    report = dict(id=task["id"],claim=task["claim"],terminal=options["terminal"],
                  state="unknown",message="终端中断，请核对实际出纸")
    save(RECEIPT,report)
    if not task["device"] or task["device"] != active.get(task["kind"]):
        outcome=("failed","目标打印机已变更")
    elif task["kind"]=="label":
        if task.get("calibration"):
            task.update(width=label["width"],height=label["height"])
        outcome=label_device.print_label(task,label)
    else:
        outcome=sales(task)
    report["state"],report["message"]=outcome
    save(RECEIPT,report)
    return report["message"]
