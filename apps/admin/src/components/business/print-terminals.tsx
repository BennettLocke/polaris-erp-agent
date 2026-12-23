import { useEffect, useRef, useState } from "react";
import { Check, ChevronDown, Copy, Download, Monitor, Pencil, Plus, Printer, RefreshCw, Unlink } from "lucide-react";
import { request } from "@/api";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import "./print-terminals.css";

type Kind = "sales" | "label";
type Terminal = { id:number; name:string; machine:string; sales:string; label:string; online:boolean; label_online:boolean; paired:boolean; expired:boolean };
type Job = { id:number; terminal_id:number; terminal_name:string; kind:Kind; device:string; operator_id:number; state:string;
  sales_job?:number; label_line?:number; operator_name?:string; message:string; created_at:string };
export type Directory = { revision:number; sales_id:number; label_id:number; items:Terminal[]; jobs?:Job[] };
const post = <T=Directory,>(action:string, params:object={}) => request<T>("/api/print-terminals",{
  method:"POST",body:JSON.stringify({action,...params})
});
const names = {sales:"销售单",label:"价格签"};
const states:Record<string,string>={pending:"排队中",sending:"投递中",sent:"已送打印队列",failed:"失败",unknown:"待核对",cancelled:"已取消"};
const ready=(t:Terminal,k:Kind)=>k==="sales"?t.online:t.label_online;

export function SalesDestination({disabled,send}:{disabled:boolean;send:(id:number)=>void}){
  const [data,setData]=useState<Directory>();
  const [message,note]=useState("");
  function load(){
    setData(undefined);note("正在读取…");
    post("list").then(setData).catch(()=>note("无法读取终端"));
  }
  return <DropdownMenu onOpenChange={open=>{if(open)load()}}>
    <DropdownMenuTrigger asChild><Button type="button" variant="outline" size="icon-sm" className="pt-arrow" disabled={disabled}
      aria-label="本次选择销售单打印终端" title="本次选择销售单打印终端"><ChevronDown/></Button></DropdownMenuTrigger>
    <DropdownMenuContent align="end">
      {!data&&<DropdownMenuItem disabled>{message}</DropdownMenuItem>}
      {data?.items.filter(t=>t.paired&&t.sales).map(t=><DropdownMenuItem key={t.id} disabled={disabled} onSelect={()=>{
        if(t.online||confirm(t.name+" 已离线，仍提交并等待上线？"))send(t.id);
      }}><Printer/>{t.name} · {t.sales}{t.id===data.sales_id?"（默认）":""}{t.online?"":" · 离线"}</DropdownMenuItem>)}
    </DropdownMenuContent>
  </DropdownMenu>
}

export function TerminalSettings(){
  const [data,setData]=useState<Directory>();
  const [draft,edit]=useState<{sales:number;label:number;revision:number}>();
  const [name,setName]=useState("");
  const [code,setCode]=useState<{id:number;code:string}>();
  const [msg,note]=useState("");
  const [busy,lock]=useState(false);
  const seq=useRef(0);
  async function refresh(){
    const n=++seq.current;
    try {
      const next=await post("settings");
      if(n!==seq.current)return;
      setData(next);
      setCode(prev=>next.items.some(t=>!t.paired&&!t.expired&&t.id===prev?.id)?prev:undefined);
    }catch(e){if(n===seq.current)note(String(e))}
  }
  useEffect(()=>{void refresh();const timer=setInterval(refresh,12000);return()=>{clearInterval(timer);seq.current++}},[]);
  async function act(action:string,params:object){
    if(busy)return;
    lock(true);note("");
    try{
      const result=await post<{id:number;code:string}>(action,params);
      if(action==="create"){setCode(result);setName("")}
      if(action==="defaults")edit(undefined);
      note(action==="test"?"已提交测试页，请核对实际出纸":action==="create"?"配对码已生成":"已更新");
      await refresh();
    }catch(e){note(e instanceof Error?e.message:"操作失败")}
    finally{lock(false)}
  }
  const current=draft??{sales:data?.sales_id??1,label:data?.label_id??1,revision:data?.revision??0};
  return <section className="pt-settings">
    <div className="pt-bar"><h3>打印终端</h3><Button variant="outline" size="icon-sm" title="刷新终端" aria-label="刷新终端" onClick={()=>void refresh()}><RefreshCw/></Button>
      <Button variant="outline" size="sm" asChild><a href="/api/print-terminals/installer" download="SijiPrintSetup.exe"><Download/>下载 Windows 安装包</a></Button>
    </div>
    <fieldset disabled={busy}>
      {data&&<div className="pt-defaults">
        {(["sales","label"] as const).map(k=><label key={k}>默认{names[k]}终端
          <select value={current[k]} onChange={e=>edit({...current,[k]:Number(e.target.value)})}>
            {data.items.filter(t=>t.paired&&(t.id===1||t[k]||current[k]===t.id)).map(t=><option value={t.id} key={t.id}>
              {t.name} · {t[k]||"未设置"}{ready(t,k)?"":" · 离线"}</option>)}
          </select>
        </label>)}
        <Button disabled={!draft} onClick={()=>void act("defaults",current)}><Check/>保存默认终端</Button>
        {draft&&<Button variant="ghost" onClick={()=>edit(undefined)}>取消</Button>}
      </div>}
      <div className="pt-bar"><input placeholder="终端名称，如标签打印室" aria-label="新终端名称" value={name} maxLength={60} onChange={e=>setName(e.target.value)}/>
        <Button disabled={!name.trim()} variant="outline" onClick={()=>void act("create",{name})}><Plus/>添加终端</Button>
        {msg&&<span role="status">{msg}</span>}</div>
      {code&&<div className="pt-bar">一次性配对码 · 10 分钟有效 <code>{code.code}</code>
        <Button size="icon-sm" variant="outline" title="复制配对码" aria-label="复制配对码" onClick={async()=>{
          try{await navigator.clipboard.writeText(code.code);note("已复制")}catch{note("请手动复制配对码")}
        }}><Copy/></Button></div>}
      {data?.items.map(t=><div className="pt-row" key={t.id}>
        <div><strong><Monitor size={16}/>{t.name}</strong><small>{t.machine||(t.id===1?"兼容原服务":t.expired?"配对码已过期":"等待配对")}</small></div>
        {(["sales","label"] as const).map(k=><div key={k}>
          <small>{names[k]} {t.paired&&<span className={ready(t,k)?"pt-online":""}>{ready(t,k)?"在线":"离线"}</span>}</small>
          {t[k]||"未设置或已暂停"}
          {t.id!==1&&t[k]&&<Button size="icon-sm" variant="ghost" disabled={!ready(t,k)} aria-label={"试打"+names[k]} title={"试打"+names[k]}
            onClick={()=>{if(confirm(t.name+" · "+t[k]+" 试打一张"+names[k]+"测试页？"))void act("test",{id:t.id,kind:k})}}><Printer/></Button>}
        </div>)}
        <div className="pt-bar"><Button size="icon-sm" variant="outline" aria-label="重命名" title="重命名" onClick={()=>{
          const v=prompt("终端名称",t.name);if(v?.trim())void act("rename",{id:t.id,name:v})
        }}><Pencil/></Button>
        {t.id!==1&&<Button size="icon-sm" variant="outline" title="解绑终端" aria-label="解绑终端" onClick={()=>{
          if(confirm("解除 "+t.name+" 的绑定？"))void act("revoke",{id:t.id})
        }}><Unlink/></Button>}</div>
      </div>)}
      <h3>新终端投递记录</h3>
      {!data?.jobs?.length&&<small>暂无投递记录</small>}
      {data?.jobs?.map(j=><div key={j.id} className="pt-row">
        <div>{names[j.kind]} {j.sales_job||j.label_line?"#"+(j.sales_job||j.label_line):"试打"}<small>{j.created_at} · {j.operator_name||"用户 #"+j.operator_id}</small></div>
        <div>{j.terminal_name}<small>{j.device}</small></div>
        <div>{states[j.state]||j.state}<small>{j.message}</small></div>
        {j.state==="pending"&&<Button variant="outline" size="sm" onClick={()=>{if(confirm("取消此项排队任务？"))void act("cancel",{id:j.terminal_id,job:j.id})}}>取消排队</Button>}
      </div>)}
    </fieldset>
  </section>
}
