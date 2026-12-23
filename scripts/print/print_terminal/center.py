"""Self-installing Windows tray app; no administrative privileges required."""
import os
import queue
import shutil
import sys
import threading
import time
import tempfile
import tkinter as tk
from tkinter import ttk, messagebox
from pathlib import Path

import pythoncom
import pystray
import win32api
import win32event
from win32com.shell import shell, shellcon
from PIL import Image, ImageDraw

import agent
from agent import ROOT, OPTIONS, RECEIPT, label_device

TITLE = "肆计打印终端"
APP = ROOT/"SijiPrint.exe"


def shortcut(folder, silent=False):
    link = pythoncom.CoCreateInstance(shell.CLSID_ShellLink,None,pythoncom.CLSCTX_INPROC_SERVER,shell.IID_IShellLink)
    link.SetPath(str(APP))
    link.SetWorkingDirectory(str(ROOT))
    link.SetArguments("--tray" if silent else "")
    link.QueryInterface(pythoncom.IID_IPersistFile).Save(str(folder/(TITLE+".lnk")),True)


def install(desktop, startup):
    ROOT.mkdir(parents=True,exist_ok=True)
    if Path(sys.executable).resolve()!=APP.resolve():
        tmp = APP.with_suffix(".new")
        shutil.copyfile(sys.executable,tmp)
        os.replace(tmp,APP)
    shortcut(desktop)
    shortcut(startup,True)


def icon():
    im=Image.new("RGB",(64,64),"#116c61")
    draw=ImageDraw.Draw(im)
    draw.rectangle((16,7,48,56),fill="white")
    draw.rectangle((6,19,58,41),fill="white",outline="#116c61",width=3)
    draw.rectangle((14,31,50,43),fill="#116c61")
    draw.rectangle((19,37,45,52),fill="white")
    return im


def run():
    win=tk.Tk()
    win.title(TITLE+" · 2.1")
    win.resizable(False,False)
    win.option_add("*Font","{Microsoft YaHei UI} 10")
    main=ttk.Frame(win,padding=18)
    main.pack(fill="both",expand=True)
    style=ttk.Style()
    style.configure("TButton",padding=5)
    config=agent.read(OPTIONS)
    status=tk.StringVar(value="等待网站配对")
    last=tk.StringVar()
    events=queue.Queue()
    mutex=threading.Lock()
    wake=threading.Event()
    stop=threading.Event()
    ttk.Label(main,text=TITLE,font=("Microsoft YaHei UI",15,"bold")).pack(anchor="w")
    ttk.Label(main,textvariable=status,wraplength=490,foreground="#08756a").pack(anchor="w",pady=6)
    box=ttk.LabelFrame(main,text="网站配对",padding=10)
    box.pack(fill="x")
    code=ttk.Entry(box,width=27,show="*")
    code.pack(side="left")
    connect=ttk.Button(box,text="配对")
    connect.pack(side="left",padx=8)
    paired=ttk.Label(box)
    paired.pack(side="left")
    def refresh_pair():
        linked=bool(config.get("credential"))
        paired.configure(text=("已绑定 · "+str(config["terminal"])) if linked else "10 分钟内有效")
        connect.configure(text="重新配对" if linked else "配对")
    refresh_pair()
    fields={}
    pauses={}
    for kind,title,device in [("sales","销售单",config.get("sales","")),("label","商品价格签",config.get("label",{}).get("device",""))]:
        area=ttk.LabelFrame(main,text=title,padding=10)
        area.pack(fill="x",pady=(12,0))
        field=ttk.Combobox(area,width=38,state="readonly")
        field.set(device)
        field.grid(row=0,column=0,sticky="w",padx=(0,8))
        fields[kind]=field
        pauses[kind]=tk.BooleanVar(value=config.get(kind+"_paused",False))
        ttk.Checkbutton(area,text="暂停",variable=pauses[kind]).grid(row=0,column=1)
        if kind=="sales":
            ttk.Label(area,text="纸型：使用销售单模板和打印机驱动").grid(row=1,column=0,sticky="w",pady=(8,0))
    dims={}
    for i,(key,name,value) in enumerate([("width","纸宽",60),("height","纸高",40),("x","水平偏移",0),("y","垂直偏移",0)]):
        if i%2==0:
            line=ttk.Frame(area)
            line.grid(row=1+i//2,column=0,sticky="w",pady=(8,0))
        ttk.Label(line,text=name+" (mm)",width=13).pack(side="left")
        dims[key]=tk.StringVar(value=str(config.get("label",{}).get(key,value)))
        ttk.Entry(line,textvariable=dims[key],width=7).pack(side="left",padx=(0,8))
    flip=tk.BooleanVar(value=config.get("label",{}).get("flip",False))
    ttk.Checkbutton(area,text="旋转 180°",variable=flip).grid(row=2,column=1)
    ttk.Label(main,textvariable=last,wraplength=490).pack(anchor="w",pady=6)
    actions=ttk.Frame(main)
    actions.pack(fill="x")
    def refresh():
        items=["",*label_device.devices()]
        for field in fields.values():
            field["values"]=items
    def save():
        try:
            label={k:float(v.get()) for k,v in dims.items()}
            if not (25<=label["width"]<=110 and 18<=label["height"]<=150 and
                    abs(label["x"])<=10 and abs(label["y"])<=10):
                raise ValueError("纸宽 25–110，纸高 18–150，偏移 ±10 mm")
            if not mutex.acquire(False):
                raise ValueError("正在处理打印任务，请稍后保存")
            try:
                data=dict(config,sales=fields["sales"].get(),label=dict(label,device=fields["label"].get(),flip=flip.get()),
                          label_paused=pauses["label"].get(),sales_paused=pauses["sales"].get())
                agent.save(OPTIONS,data)
                config.update(data)
                last.set("设置已保存")
            finally:
                mutex.release()
            wake.set()
        except Exception as exc:
            messagebox.showerror(TITLE,str(exc))
    def bind():
        key=code.get().strip()
        if not key:
            return messagebox.showinfo(TITLE,"请填写网站「打印终端」生成的一次性配对码")
        if config.get("credential") and not messagebox.askyesno(TITLE,"请先在网站处理旧终端的排队任务并解绑，再重新配对。继续？"):
            return
        connect.configure(state="disabled")
        def work():
            try:
                with mutex:
                    if RECEIPT.exists():
                        raise ValueError("仍有待回报的任务，请先核对原终端")
                    data=dict(config,**agent.pair(key))
                    agent.save(OPTIONS,data)
                    config.update(data)
                events.put(("paired","已配对"))
                wake.set()
            except Exception as exc:
                events.put(("error",str(exc)))
        threading.Thread(target=work,daemon=True).start()
    connect.configure(command=bind)
    def worker():
        while not stop.is_set():
            delay=4
            try:
                with mutex:
                    if config.get("credential"):
                        reporting = RECEIPT.exists()
                        text=agent.tick(config)
                        if reporting or RECEIPT.exists():
                            events.put(("last",text))
                            # Acknowledgement and next claim both proceed without the idle interval.
                            delay=.02
                        else:
                            events.put(("status",text))
            except Exception as exc:
                events.put(("status","连接异常 · "+str(exc)[:140]))
                delay=12
            wake.wait(delay)
            wake.clear()
    def drain():
        while not events.empty():
            event,value=events.get()
            if event=="show":
                win.deiconify()
                win.lift()
            elif event=="exit":
                if mutex.locked() or RECEIPT.exists():
                    messagebox.showwarning(TITLE,"正在处理打印任务或回执，请稍后退出")
                else:
                    stop.set()
                    win.destroy()
                    return
            elif event in ("paired","error"):
                connect.configure(state="normal")
                refresh_pair()
                if event=="paired":
                    code.delete(0,"end")
                last.set(value)
            elif event=="status":
                status.set(value)
            else:
                last.set(value)
        win.after(300,drain)
    ttk.Button(actions,text="刷新打印机",command=refresh).pack(side="left")
    ttk.Button(actions,text="保存设置",command=save).pack(side="right")
    ttk.Button(actions,text="后台运行",command=win.withdraw).pack(side="right",padx=8)
    refresh()
    win.protocol("WM_DELETE_WINDOW",win.withdraw)
    tray=pystray.Icon("SijiPrintTerminal",icon(),TITLE,pystray.Menu(
        pystray.MenuItem("打印设置",lambda:events.put(("show","")),default=True),
        pystray.MenuItem("退出",lambda:events.put(("exit","")))))
    threading.Thread(target=tray.run,daemon=True).start()
    threading.Thread(target=worker,daemon=True).start()
    if "--tray" in sys.argv:
        win.withdraw()
    drain()
    win.mainloop()
    tray.stop()


def verify():
    # Installation smoke test: no startup entries, pairing or printer jobs.
    with tempfile.TemporaryDirectory() as temp:
        folder=Path(temp)
        global ROOT,APP
        ROOT=folder/"app"
        APP=ROOT/"SijiPrint.exe"
        for name in ("desktop","startup"):
            (folder/name).mkdir()
        install(folder/"desktop",folder/"startup")
        assert (folder/"startup"/(TITLE+".lnk")).exists() and APP.exists()
        assert agent.secret(agent.protect("test"))=="test"
        label_device.devices()
        with agent.pdfium.PdfDocument(str(agent.render("<h1>TEST</h1>",folder))) as pdf:
            assert len(pdf)==1 and pdf[0].render().to_pil().convert("L").getextrema()[0]<150
        win=tk.Tk()
        win.withdraw()
        win.destroy()


if __name__=="__main__":
    if "--self-check" in sys.argv:
        try:
            verify()
        except Exception:
            import traceback
            Path(sys.argv[-1]).write_text(traceback.format_exc(),encoding="utf8")
            sys.exit(1)
        Path(sys.argv[-1]).write_text("OK",encoding="utf8")
    else:
        marker=win32event.CreateMutex(None,False,"Local\\SijiPrintTerminal")
        if win32api.GetLastError()==183:
            messagebox.showinfo(TITLE,"已在运行，请双击右下角托盘图标打开。升级安装请先退出旧版肆计打印终端。")
            sys.exit()
        if getattr(sys,"frozen",False) and Path(sys.executable).resolve()!=APP.resolve():
            install(*(Path(shell.SHGetFolderPath(0,key,None,0)) for key in [shellcon.CSIDL_DESKTOPDIRECTORY,shellcon.CSIDL_STARTUP]))
        run()
