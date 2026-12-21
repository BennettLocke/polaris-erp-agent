import { useEffect, useState, useRef } from "react"
import { ChevronDown, ChevronLeft, ChevronRight, Copy, Printer, RefreshCw, Search, Trash2 } from "lucide-react"
import { request } from "@/api"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import "./labels.css"

type Template = {
  layout:"classic"|"grid"
  name:string; width:number; height:number; margin:number; gap:number; align:string
  titleSize:number; colorSize:number; priceSize:number; noteSize:number; symbol:string
  zeros:boolean; bold:boolean; code:boolean; store:string; note:string; rotate:boolean; order:string[]
}
type SKU = {id:number; spu:number; title:string; color:string; colors:string[]; size:string; pack:string; category:string; code:string; spec:string; price:string; unit:string; listed:boolean}
import type { Directory } from "../print-terminals"
type Status = {terminals:Directory;templates:Template[]; revision:number; online:boolean; device:string; paired:boolean; token?:string}
type Catalog = Status & { items:SKU[]; preferred_label_id?:number|null }
type Line = {id:number; sku:SKU; copies:number; state:string; message:string}
type Batch = {id:string; created_at:string; device:string; operator_name:string; purpose:string; template:Template; lines:Line[]; reason:string}
type Counts = Record<number,number>
type Retry = {line:Line; template:Template}
const api = <T,>(action:string, data:unknown={},signal?:AbortSignal) => request<T>("/api/price-labels/"+action,{method:"POST",body:JSON.stringify(data),signal})
const plain = (s:string) => s.toLowerCase().replace(/[【】\s-]/g,"").replace(/[一二三四五六七八九]/g,c=>String(" 一二三四五六七八九".indexOf(c)))
const states:Record<string,string>={pending:"排队中",sending:"投递中",sent:"已发送",failed:"失败",unknown:"结果待核对",cancelled:"已取消"}
const empty = (err: unknown) => err instanceof Error?err.message:"请求失败"
const choices = (s:Status)=>s.templates.map((t,i)=><option key={i} value={i}>{t.name} · {t.width} × {t.height} mm</option>)

function Preview({sku,template,original}:{sku?:SKU;template:Template;original?:number}){
  const [result,setResult]=useState<{image?:string;error?:string}>({})
  useEffect(()=>{
    setResult({})
    if(!sku)return
    const controller=new AbortController()
    const id=setTimeout(()=>api<{image:string;item:SKU}>("preview",{template,sku:sku.id,original},controller.signal)
      .then(r=>{if(!controller.signal.aborted)setResult(r.item.price===sku.price?{image:r.image}:{error:"售价已变更，请重新打开"})})
      .catch(e=>{if(!controller.signal.aborted)setResult({error:empty(e)})}),160)
    return ()=>{clearTimeout(id);controller.abort()}
  },[sku,template,original])
  return <div className="pl-preview">
    {result.error?<span role="alert">{result.error}</span>:result.image?<img alt="价签预览" src={"data:image/png;base64,"+result.image}/>:sku?"排版中…":"请选择商品"}
  </div>
}

function Records({retry,refresh}:{retry?:(value:Retry)=>void;refresh?:number}){
  const [rows,setRows]=useState<Batch[]>([])
  const [error,setError]=useState("")
  const [search,setSearch]=useState("")
  async function load(){
    try{setRows(await api<Batch[]>("history"));setError("")}catch(e){setError(empty(e))}
  }
  useEffect(()=>{void load();const t=setInterval(load,6000);return()=>clearInterval(t)},[refresh])
  return <section className="pl-records">
    <div className="pl-bar"><strong>最近 50 批价签</strong><input type="search" placeholder="时间、经手人、商品" value={search} onChange={e=>setSearch(e.target.value)}/>
      <Button size="icon-sm" variant="outline" title="刷新记录" onClick={load}><RefreshCw/></Button></div>
    {error&&<p role="alert">{error}</p>}
    {!rows.length&&!error&&<p>暂无打印记录</p>}
    {rows.filter(b=>[b.created_at,b.operator_name,...b.lines.map(l=>l.sku.title+l.sku.color)].join(" ").includes(search)).map(b=><details key={b.id}>
      <summary>{b.created_at} · {b.operator_name} · {b.purpose==="test"?"试打":b.purpose==="reprint"?"补打":b.lines[0]?.sku.title} · {b.lines.reduce((n,l)=>n+l.copies,0)} 张
        <small>{[...new Set(b.lines.map(l=>states[l.state]))].join(" / ")}</small></summary>
      <div className="pl-bar"><span>{b.device} · {b.template.name} {b.reason}</span>
      {b.lines.some(l=>l.state==="pending")&&<Button variant="outline" size="sm" onClick={async()=>{
        if(!confirm("取消这批尚未发送的价签？"))return
        try{await api("cancel",{batch:b.id});await load()}catch(e){setError(empty(e))}
      }}>取消未发送</Button>}</div>
      {b.lines.map(l=><div key={l.id} className="pl-bar"><span>{l.sku.title} {l.sku.color} · ¥{l.sku.price} × {l.copies} 张
        <small>{states[l.state]} {l.message}</small></span>
        {retry&&!["pending","sending"].includes(l.state)&&<Button size="sm" variant="outline" onClick={()=>retry({line:l,template:b.template})}>补打</Button>}</div>)}
    </details>)}
  </section>
}

function useCatalog(){
  const [data,setData]=useState<Catalog>()
  const [error,setError]=useState("")
  useEffect(()=>{
    const ctrl=new AbortController()
    api<Catalog>("catalog",{},ctrl.signal).then(setData).catch(e=>{if(!ctrl.signal.aborted)setError(empty(e))})
    return()=>ctrl.abort()
  },[])
  return {data,setData,error,setError}
}

export function LabelDialog({spu,account,close}:{spu:number;account:number;close:()=>void}){
  const {data,setData,error,setError}=useCatalog()
  const [list,setList]=useState(false)
  const [done,setDone]=useState("")
  const [retry,setRetry]=useState<Retry>()
  const [busy,setBusy]=useState(false)
  const [savingTarget,setSavingTarget]=useState(false)
  async function remember(id:number){
    if(savingTarget||busy)return
    setSavingTarget(true);setError("")
    try {
      await api("remember",{terminal_id:id})
      setData(old=>old?{...old,preferred_label_id:id}:old)
    }catch(e){setError("终端未保存："+empty(e))}
    finally{setSavingTarget(false)}
  }
  return <Dialog open onOpenChange={v=>{if(!v&&!busy&&!savingTarget)close()}}>
    <DialogContent className="pl-dialog" aria-describedby={undefined}>
      <DialogHeader><DialogTitle>{retry?"补打价签":"打印商品价签"}</DialogTitle>
        <Button size="sm" variant="outline" disabled={busy} onClick={()=>{setList(!list);setError("");setDone("")}}>{list?"返回选款":"打印记录"}</Button>
      </DialogHeader>
      {error&&<div role="alert">{error}</div>}
      {done&&<div className="pl-success">{done}</div>}
      {list&&<Records retry={value=>{setRetry(value);setList(false);setDone("");setError("")}}/>}
      {data?<div className="pl-work" hidden={list}>
        <Picker key={retry?.line.id||0} {...{data,spu,account,setError,retry,busy,setBusy,remember,savingTarget}}
          cancelRetry={()=>{setRetry(undefined);setError("")}}
          done={msg=>{setDone(msg);setList(true);setRetry(undefined)}}/>
      </div>:!error&&<p>正在读取商品…</p>}
    </DialogContent>
  </Dialog>
}

function Picker({data,spu,account,setError,retry,busy,setBusy,cancelRetry,done,remember,savingTarget}:{
  remember:(id:number)=>Promise<void>; savingTarget:boolean
  data:Catalog;spu:number;account:number;setError:(s:string)=>void;retry?:Retry;busy:boolean;setBusy:(v:boolean)=>void
  cancelRetry:()=>void;done:(s:string)=>void
}){
  const cache="price-labels:"+account+":"+spu
  const [counts,setCounts]=useState<Counts>(()=>{
    if(retry)return {[retry.line.sku.id]:1}
    try{
      const saved=JSON.parse(sessionStorage.getItem(cache)||"null")
      if(saved&&typeof saved==="object")return saved
    }catch{}
    return Object.fromEntries(data.items.filter(s=>s.spu===spu&&s.listed).map(s=>[s.id,1]))
  })
  const [filter,setFilter]=useState("")
  const [category,setCategory]=useState("")
  const [scope,setScope]=useState(spu&&!retry?"one":"")
  const [page,setPage]=useState(0)
  const [each,setEach]=useState(1)
  const [active,setActive]=useState<number>()
  const [templateId,setTemplate]=useState(()=>Math.max(0,data.templates.findIndex(t=>t.name===retry?.template.name)))
  const [reason,setReason]=useState("")
  const [station,setStation]=useState<Status>(data)
  const lock=useRef(false)
  const [view,setView]=useState(false)
  const [original,keepOriginal]=useState(!!retry)
  const template=retry&&original?retry.template:data.templates[templateId]
  const [expanded,setExpanded]=useState<number[]>(spu?[spu]:[])
  const selected=Object.keys(counts).map(Number)
  const index=new Map(data.items.map(i=>[i.id,i]))
  const [order,sort]=useState<number[]>(()=>{
    try{return JSON.parse(sessionStorage.getItem(cache+":order")||"[]")}catch{return []}
  })
  const rows=data.items.filter(i=>counts[i.id]!=null).sort((a,b)=>order.indexOf(a.spu)-order.indexOf(b.spu))
  const total=rows.reduce((n,s)=>n+counts[s.id],0)
  const focus=retry&&original?retry.line.sku:index.get(active||0)||rows[0]
  const groups=new Map<number,SKU[]>()
  const perPage=10
  for(const item of data.items){
    if(retry&&retry.line.sku.id!==item.id)continue
    if(category&&item.category!==category)continue
    if(scope==="one"&&item.spu!==spu||scope==="listed"&&!item.listed||scope==="off"&&item.listed||scope==="selected"&&counts[item.id]==null)continue
    if(filter&&!plain(item.title+item.color+item.code).includes(plain(filter)))continue
    if(!groups.has(item.spu))groups.set(item.spu,[])
    groups.get(item.spu)!.push(item)
  }
  const last=Math.max(0,Math.ceil(groups.size/perPage)-1)
  const current=Math.min(page,last)
  const visible=[...groups].slice(current*perPage,(current+1)*perPage)
  const invalid=rows.find(i=>!(Number(i.price)>0)||!i.unit||!Number.isInteger(counts[i.id])||counts[i.id]<1||counts[i.id]>99)
  const warning=rows.length!==selected.length?"有商品已停用，请清空后重新选择":invalid?invalid.title+" "+invalid.color+" 的售价、单位或张数无效":total>500?"超过 500 张，请分批打印":""
  const target=data.preferred_label_id??data.terminals.label_id
  const terminal=station.terminals.items.find(t=>t.id===target&&t.paired)
  const device=terminal?.label||""
  const stationOk=!savingTarget&&!!device&&(target!==1||station.online)&&station.revision===data.revision
  useEffect(()=>{
    if(!retry)try{sessionStorage.setItem(cache,JSON.stringify(counts));sessionStorage.setItem(cache+":order",JSON.stringify(order))}catch{}
  },[counts,cache,retry,order])
  useEffect(()=>{
    const t=setInterval(()=>api<Status>("status").then(setStation).catch(()=>setStation(s=>({...s,online:false}))),10000)
    return()=>clearInterval(t)
  },[])
  function assign(items:SKU[],checked:boolean,overwrite=false){
    if(checked&&(!Number.isInteger(each)||each<1||each>99))return setError("每色张数应为 1 至 99")
    if(overwrite&&items.some(i=>counts[i.id]&&counts[i.id]!==each)&&!confirm("用统一张数覆盖已单独调整的规格？"))return
    const copy={...counts}
    for(const i of items){
      if(checked)copy[i.id]=overwrite?each:(copy[i.id]??each)
      else delete copy[i.id]
    }
    sort([...new Set([...order,...items.map(i=>i.spu)])].filter(id=>data.items.some(i=>i.spu===id&&copy[i.id]!=null)))
    setCounts(copy)
    if(checked&&items.length)setActive(items[0].id)
    else if(!copy[active||0])setActive(undefined)
    setError("")
  }
  function bulk(all:boolean){
    const items=(all?[...groups.values()]:visible.map(([,v])=>v)).flat().filter(i=>i.listed||scope==="off")
    if(!items.length)return setError("当前范围没有在售颜色，下架颜色请单独勾选")
    if(all&&!confirm("加入 "+new Set(items.map(i=>i.spu)).size+" 款、"+items.length+" 个规格？"))return
    assign(items,true)
  }
  const pendingKey=cache+":submit"
  async function send(test=false){
    if(lock.current||!focus||!stationOk)return
    const selectedRows=test||original?[focus]:rows
    const n=test?1:total
    if(!n||(!test&&warning))return
    if(!confirm((test?"试打当前价签":retry?"补打商品价签":"提交价签")+" · "+n+" 张\n"+(terminal?.label_online?"":"离线，等待上线 · ")+terminal?.name+" · "+device+" · "+template.width+" × "+template.height+" mm"))return
    if(n>100&&!confirm("本批超过 100 张，确认打印 "+n+" 张？"))return
    lock.current=true;setBusy(true);setError("")
    const body={original,current:original?rows[0]:undefined,items:selectedRows.map(sku=>({sku,count:test?1:counts[sku.id]})),template,revision:data.revision,terminal_id:target,device,test,large:n>100,reason,source:retry?.line.id}
    try{
      const fingerprint=JSON.stringify(body)
      const pending=JSON.parse(sessionStorage.getItem(pendingKey)||"null")
      if(pending&&pending.fingerprint!==fingerprint&&!confirm("上次提交结果未确认，请先核对打印记录。确认不重复后继续？"))return
      const key=pending?.fingerprint===fingerprint?pending.key:crypto.randomUUID()
      sessionStorage.setItem(pendingKey,JSON.stringify({key,fingerprint}))
      await api("submit",{...body,key})
      sessionStorage.removeItem(pendingKey)
      if(!test&&!retry){setCounts({});sort([]);setActive(undefined);sessionStorage.removeItem(cache)}
      done(n+" 张价签已加入打印队列")
    }catch(e){setError(empty(e)+" · 请核对打印记录")}
    finally{lock.current=false;setBusy(false)}
  }

  const focusPos=rows.findIndex(i=>i.id===focus?.id)
  return <>
    <div className="pl-mobile"><Button variant={view?"outline":"default"} size="sm" onClick={()=>setView(false)}>选商品</Button><Button variant={view?"default":"outline"} size="sm" onClick={()=>setView(true)}>看价签</Button></div>
    <fieldset disabled={busy} className="pl-picker" data-preview={view}>
      <div className="pl-scroll">
        {!retry&&<><div className="pl-filters">
          <label><Search size={16}/><input type="search" placeholder="商品、编号或颜色" value={filter} onChange={e=>{setFilter(e.target.value);setPage(0)}}/></label>
          <select aria-label="商品分类" value={category} onChange={e=>{setCategory(e.target.value);setPage(0)}}><option value="">全部分类</option>{[...new Set(data.items.map(i=>i.category))].map(c=><option key={c}>{c}</option>)}</select>
          <select aria-label="显示范围" value={scope} onChange={e=>{setScope(e.target.value);setPage(0)}}><option value="">全部商品</option>{!!spu&&<option value="one">当前款</option>}<option value="listed">已上架</option><option value="off">已下架</option><option value="selected">已选规格</option></select>
        </div>
        <div className="pl-bar">
          <Button variant="outline" size="sm" onClick={()=>bulk(false)}>选本页</Button>
          <Button variant="outline" size="sm" onClick={()=>bulk(true)}>选全部筛选结果</Button>
          <label>每色 <input aria-label="每色张数" type="number" min={1} max={99} value={each||""} onChange={e=>setEach(Number(e.target.value))}/> 张</label>
          <Button variant="outline" size="sm" disabled={!rows.length} onClick={()=>assign(rows,true,true)}>应用到已选</Button>
          <Button variant="ghost" size="sm" onClick={()=>{setCounts({});sort([]);setActive(undefined);setError("")}}>清空</Button>
        </div></>}
        {!groups.size&&<p>没有匹配的可用商品</p>}
        {visible.map(([id,items])=>{
          const enabled=items.filter(s=>s.listed||scope==="off")
          const chosen=items.filter(s=>counts[s.id]!=null)
          const expandedNow=retry||expanded.includes(id)
          return <section key={id} className="pl-goods">
            <div className="pl-group">
              {!retry&&<input type="checkbox" aria-label={items[0].title} disabled={!enabled.length&&!chosen.length}
                checked={!!chosen.length&&enabled.every(s=>counts[s.id]!=null)}
                ref={el=>{if(el)el.indeterminate=!!chosen.length&&!el.checked}}
                onChange={e=>assign(e.target.checked?enabled:items,e.target.checked)}/>}
              <button type="button" aria-expanded={!!expandedNow} onClick={()=>setExpanded(expandedNow?expanded.filter(n=>n!==id):[...expanded,id])}>
                <strong>{items[0].title}</strong><small>{items.length} 个规格</small>
                {!!chosen.length&&<b>{chosen.reduce((sum,i)=>sum+counts[i.id],0)} 张</b>}<ChevronDown size={16}/>
              </button>
              {!retry&&<button type="button" className="pl-link" disabled={!chosen.length} onClick={()=>assign(chosen,true,true)}>统一张数</button>}
            </div>
            {expandedNow&&items.map(item=><div key={item.id} className="pl-sku" data-focus={item.id===focus?.id}>
              <input type="checkbox" disabled={!!retry} aria-label={item.title+item.color} checked={counts[item.id]!=null} onChange={e=>assign([item],e.target.checked)}/>
              <button type="button" onClick={()=>setActive(item.id)}>{item.color||"默认规格"} {!item.listed&&" · 已下架"}<small>{item.code}</small></button>
              <span>{+item.price>0?"¥"+item.price+"/"+item.unit:"缺少售价"}</span>
              <input type="number" aria-label={item.title+item.color+"张数"} min={1} max={99} value={counts[item.id]||""} onFocus={()=>setActive(item.id)}
                onChange={e=>{if(!order.includes(item.spu))sort([...order,item.spu]);setCounts({...counts,[item.id]:Number(e.target.value)})}}/>
              <span>张</span>
            </div>)}
          </section>
        })}
        {!retry&&<div className="pl-bar pl-pager">
          <Button aria-label="上一页" variant="outline" size="icon-sm" disabled={!current} onClick={()=>setPage(current-1)}><ChevronLeft/></Button>
          {current+1} / {last+1} · {groups.size} 款
          <Button aria-label="下一页" variant="outline" size="icon-sm" disabled={current===last} onClick={()=>setPage(current+1)}><ChevronRight/></Button>
        </div>}
        {retry&&<><p>原价签：¥{retry.line.sku.price} × {retry.line.copies} 张 · {states[retry.line.state]}</p>
          <label><input type="checkbox" checked={original} onChange={e=>keepOriginal(e.target.checked)}/> 按原始价签补打</label>
          {rows[0]?.price!==retry.line.sku.price&&<p role="alert">售价已变化，请核对原价与当前售价</p>}
          <input placeholder="补打原因（必填）" maxLength={120} value={reason} onChange={e=>setReason(e.target.value)}/>
          <Button variant="outline" onClick={cancelRetry}>退出补打</Button></>}
      </div>
      <aside className="pl-side">
        <strong>价签预览</strong>
        {original?<span>原模板 · {template.name} · {template.width} × {template.height} mm</span>:<select aria-label="价签模板" value={templateId} onChange={e=>setTemplate(Number(e.target.value))}>{choices(data)}</select>}
        <Preview template={template} sku={focus} original={original?retry?.line.id:undefined}/>
        <div className="pl-bar pl-pager">
          <Button variant="outline" size="icon-sm" title="上一规格" disabled={focusPos<=0} onClick={()=>setActive(rows[focusPos-1].id)}><ChevronLeft/></Button>
          {focus?focus.title+" "+focus.color:"未选择"}
          <Button variant="outline" size="icon-sm" title="下一规格" disabled={focusPos+1>=rows.length} onClick={()=>setActive(rows[focusPos+1].id)}><ChevronRight/></Button>
        </div>
        <label>价签打印终端{savingTarget?" · 保存中…":""}
          <select value={target} disabled={savingTarget} onChange={e=>void remember(Number(e.target.value))}>
            {!terminal&&<option value={target}>请选择可用终端</option>}
            {station.terminals.items.filter(t=>t.paired&&(t.label||t.id===target)).map(t=><option key={t.id} value={t.id}>
              {t.name} · {t.label||"未设置或已暂停"}{t.id===target?(data.preferred_label_id?"（已记住）":"（默认）"):""}{t.label_online?"":" · 离线"}</option>)}
          </select>
        </label>
        {device&&!terminal?.label_online&&<small>终端离线，任务将等待上线</small>}
        {terminal&&!device&&<small>已选终端未启用标签机，请检查设备或重新选择</small>}
        {station.revision!==data.revision&&<p role="alert">模板或配对已变更，请重新打开</p>}
      </aside>
    </fieldset>
    <div className="pl-bottom"><div><strong>{new Set(rows.map(s=>s.spu)).size} 款 · {rows.length} 个规格 · {total} 张</strong>
      {warning&&<div role="alert">{warning}</div>}</div>
      {!retry&&<Button variant="outline" disabled={!stationOk||!terminal?.label_online||busy||!focus||!Number(focus.price)} onClick={()=>void send(true)}>试打一张</Button>}
      <Button disabled={!stationOk||busy||!rows.length||!!warning||!!retry&&!reason.trim()} onClick={()=>void send()}><Printer/>{busy?"提交中…":retry?"确认补打":"确认打印"}</Button>
    </div>
  </>
}

const fields:Record<string,string>={title:"商品名",color:"颜色",price:"价格",code:"编号"}
const defaults:Template={layout:"classic",name:"标准价签",width:60,height:40,margin:2,gap:1,align:"left",titleSize:15,colorSize:12,priceSize:25,noteSize:9,symbol:"¥",zeros:true,bold:true,code:true,store:"",note:"",rotate:false,order:["title","color","price","code"]}
const gridDefaults:Template={...defaults,layout:"grid",name:"肆计竖排价签",titleSize:16,priceSize:40,noteSize:6,symbol:"元",zeros:false,store:"肆计包装",note:"Si Ji Bao Zhuang"}
export function LabelSettings({records=false}:{records?:boolean}){
  return records?<div className="pl-settings"><Records/></div>:<Templates/>
}

function Templates(){
  const {data,setData,error,setError}=useCatalog()
  const [pos,choose]=useState(0)
  const [busy,setBusy]=useState(false)
  const [message,notify]=useState("")
  const [sample,pick]=useState<number>()
  if(!data)return <p>{error||"正在读取价签设置…"}</p>
  const all=data.templates,t=all[pos],grid=t.layout==="grid"
  const sku=data.items.find(i=>i.id===sample)||data.items.find(i=>i.listed&&i.color&&i.size&&Number(i.price)>0)||data.items.find(i=>i.listed&&Number(i.price)>0)
  const apply=(templates:Template[],next=pos)=>{choose(next);setData({...data,templates});notify("尚未保存")}
  const change=(patch:Partial<Template>)=>apply(all.map((v,i)=>pos===i?{...v,...patch}:v))
  const save=async(pair=false)=>{
    if(pair&&!confirm("生成新配对码会使原标签打印站失效。继续？"))return
    setBusy(true);setError("")
    try{
      const result=await api<Status>("configure",{pair,templates:all,revision:data.revision})
      setData({...data,...result,templates:pair?all:result.templates,token:result.token||data.token})
      if(!pair)notify("模板已保存")
    }catch(e){setError(empty(e))}finally{setBusy(false)}
  }
  function duplicate(){
    let i=1
    while(all.some(v=>v.name==="自定义 "+i))i++
    apply([...all,{...t,name:"自定义 "+i}],all.length)
  }
  return <fieldset className="pl-settings" disabled={busy}>
    <div className="pl-bar">
      <select value={pos} onChange={e=>choose(+e.target.value)}>{choices(data)}</select>
      <Button size="sm" variant="outline" disabled={all.length>=20} onClick={duplicate}><Copy/>复制新建</Button>
      <Button size="sm" variant="outline" disabled={!pos} onClick={()=>apply([t,...all.filter(v=>v!==t)],0)}>{pos?"设为默认":"默认模板"}</Button>
      <Button size="sm" variant="outline" onClick={()=>change({...grid?gridDefaults:defaults,name:t.name})}>恢复预设</Button>
      <Button size="icon-sm" variant="outline" title="移除模板" disabled={all.length===1} onClick={()=>{if(confirm("移除此模板？"))apply(all.filter(v=>v!==t),0)}}><Trash2/></Button>
    </div>
    <div className="pl-config">
      <div className="pl-options">
        <label>模板名称<input value={t.name} onChange={e=>change({name:e.target.value})}/></label>
        <label>版式<select value={t.layout||"classic"} onChange={e=>change({...(e.target.value==="grid"?gridDefaults:defaults),name:t.name})}><option value="grid">竖排分格 · 60 × 40 mm</option><option value="classic">普通横排</option></select></label>
        {!grid&&<label>对齐方式<select value={t.align} onChange={e=>change({align:e.target.value})}><option value="left">靠左</option><option value="center">居中</option><option value="right">靠右</option></select></label>}
        {([["width","宽 mm",25,110],["height","高 mm",18,150],["margin","边距 mm",0,12],["gap","行距 mm",0,8],["titleSize","商品名 pt",7,40],["colorSize","颜色 pt",7,36],["priceSize","售价 pt",10,64],["noteSize","辅助文字 pt",6,24]] as const).filter(([k])=>!grid||!["width","height","gap"].includes(k)).map(([k,label,min,max])=>
          <label key={k}>{label}<input type="number" min={min} max={max} step={k==="gap"||k==="margin"?0.5:1} value={Number.isFinite(t[k])?t[k]:""} onChange={e=>change({[k]:e.target.valueAsNumber})}/></label>)}
        {([["symbol",grid?"价格后缀":"货币符号"],["store","店名"],["note",grid?"店名拼音":"说明"]] as const).map(([k,title])=><label key={k}>{title}<input value={t[k]} onChange={e=>change({[k]:e.target.value})}/></label>)}
        <div className="pl-bar">{([["bold","加粗"],["zeros","保留尾零"],["code","显示编号"],["rotate","旋转 180°"]] as const).filter(([k])=>!grid||k!=="code").map(([k,title])=>
          <label key={k}><input type="checkbox" checked={t[k]} onChange={e=>change({[k]:e.target.checked})}/>{title}</label>)}</div>
        {!grid&&<div className="pl-bar">字段顺序 {t.order.map((key,i)=><select key={i} aria-label={"第"+(i+1)+"项"} value={key} onChange={e=>{
          const next=[...t.order];next[next.indexOf(e.target.value)]=key;next[i]=e.target.value;change({order:next})
        }}>{Object.entries(fields).map(([v,n])=><option key={v} value={v}>{n}</option>)}</select>)}</div>}
      </div>
      <aside className="pl-side">
        <select aria-label="预览商品" value={sku?.id??""} onChange={e=>pick(+e.target.value)}>{data.items.map(i=><option key={i.id} value={i.id}>{i.title} {i.color} · {i.code}</option>)}</select>
        <Preview sku={sku} template={t}/>
        <div className="pl-bar"><Printer size={16}/>原版打印中心 · {data.online?data.device||"未绑定标签机":data.paired?"打印中心离线":"未配对"}
          <Button variant="outline" size="sm" onClick={()=>void save(true)}>{data.paired?"重配旧版":"旧版配对"}</Button>
        </div>
        {data.token&&<label>打印中心配对码<input readOnly value={data.token} onFocus={e=>e.target.select()}/></label>}
      </aside>
    </div>
    <div className="pl-bar">{error?<span role="alert">{error}</span>:message}<Button onClick={()=>void save()}>保存价签模板</Button></div>
  </fieldset>
}
