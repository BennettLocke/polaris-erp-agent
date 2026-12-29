import { taskPoller, taskStatus, photoStatus } from "./gift-progress";
import { PhotoPicker } from "./flat-panel";
import { previewInk } from "./product-model-sampling";
import { CostField, SupplierField, validCost, type Cost } from "./listing-cost";
import { useEffect, useRef, useState } from "react";
import { ArrowLeft, ArrowRight, Check, ChevronRight, Crop, FolderOpen, Gift, Package, Pencil, Plus, RefreshCw, RotateCcw, Star, Trash2 } from "lucide-react";
import { request, requestForm } from "@/api";
import { Dialog, DialogTitle, DialogContent, DialogDescription } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { ListingFileDrop, type LocalFile } from "./listing-file-drop";

const api = "/api/product/gift-import";
type Option = {id:number;name:string};
type Options = {categories:Option[];suppliers:Option[];bindings?:Record<string,number>};
type Photo = {i:number;name:string;w:number;h:number;state?:string;error?:string;hint?:string;verified?:boolean;rect?:number[];check?:string;raw?:{颜色?:string;尺寸?:string;装箱?:string;框?:number[]}};
type Row = {i:number;rect:number[];cost_price?:Cost;price:number;color:string};
type Settings = {cost_price?:Cost;series:string;one_case:boolean;price:number;stock:boolean;listed:boolean;category:number;supplier:number;auto:boolean;cover:string};
type Draft = Pick<Settings,"category"|"supplier"|"stock"|"listed"> & {one_case?:boolean;minimum?:number;title:string;pack:number;dims:number[];rows:Row[]};
type MissingSku={skuId:string;colorName:string;imageUrl:string;candidateHex?:string|null;reason:string};
type Summary={total:number;auto_count:number;revision:number;pending:boolean;missing_color_skus:MissingSku[]};
type Task = {color_summary?:Summary;id:string;revision:number;status:string;expires:string;error?:string;spu_id?:number;data:{progress?:{done:number;total:number};label:string;form?:Draft;photos:Photo[];notes?:string[];palette?:string[];settings:Settings}};
type Choice={imageUrl:string;colorName:string;value:string};
type Change = {colorRevision?:number;colors?:Record<string,Choice>;id:string;revision:number;form?:Draft;confirm_missing?:boolean};
const initial:Settings = {series:"",one_case:false,price:0,stock:true,listed:true,category:0,supplier:0,auto:false,cover:""};
function seriesName(input:string){
  let name=input.trim();
  while(name.startsWith("【") && name.endsWith("】"))name=name.slice(1,-1).trim();
  return name;
}
const url=(id:string,i:number,kind="view")=>api+"/"+id+"/"+i+"/"+kind;
const suggested=(p:Photo)=>{
  const n=Math.min(p.w,p.h);
  return p.rect || [Math.round((p.w-n)/2),Math.round((p.h-n)/2),n];
};
const message=(e:unknown)=>e instanceof Error?e.message:"请求失败";
function valid(f?:Draft) {
  return !!(f?.title.trim() && f.category && f.dims.every(v=>v>0) && Number.isInteger(f.pack) && f.pack>0 && f.pack<=99999 && f.rows.length &&
    f.rows.every(r=>r.color.trim() && r.price>0 && validCost(r.cost_price)) && new Set(f.rows.map(r=>r.color.trim())).size===f.rows.length &&
    new Set(f.rows.map(r=>r.i)).size===f.rows.length);
}

function NumberField({label,value,set,step=1}:{label:string;value:number;set:(n:number)=>void;step?:number}) {
  return <label>{label}<input type="number" min={step} step={step} value={value||""} placeholder="待填写" onChange={e=>set(+e.target.value)}/></label>;
}
function SelectField({label,value,items,empty,set}:{label:string;value:number;items:Option[];empty:string;set:(n:number)=>void}){
  return <label>{label}<select value={value} onChange={e=>set(+e.target.value)}><option value={0}>{empty}</option>
    {items.map(x=><option key={x.id} value={x.id}>{x.name}</option>)}</select></label>;
}
function fixedSupplier(f:Draft|Settings, options:Options){
  const name="series" in f ? seriesName(f.series) : f.title.match(/^\s*【([^】]+)】/)?.[1]?.trim();
  return name && options.bindings && Object.prototype.hasOwnProperty.call(options.bindings,name) ? options.bindings[name] : undefined;
}

function Common({f,patch,options,batch=false}:{f:Draft|Settings;patch:(v:Partial<Draft & Settings>)=>void;options:Options;batch?:boolean}){
  return <>
    <SelectField label="礼盒分类" value={f.category} items={options.categories} empty={batch?"自动识别":"请选择"} set={category=>patch({category})}/>
    <SupplierField fixed={fixedSupplier(f,options)} value={f.supplier} items={options.suppliers} set={supplier=>patch({supplier})}/>
    <div className="gi-checks">
      <label><input type="checkbox" checked={!!f.one_case} onChange={e=>patch({one_case:e.target.checked})}/>1件起订</label>
      {"minimum" in f && f.one_case===undefined && (f.minimum??0)>1&&<span>原起订量：{f.minimum} 套</span>}
      <label><input type="checkbox" checked={f.stock} onChange={e=>patch({stock:e.target.checked})}/>扣库存</label>
      <label><input type="checkbox" checked={f.listed} onChange={e=>patch({listed:e.target.checked})}/>自动上架</label>
    </div>
  </>;
}
function Batch({options,submit,busy}:{options:Options;submit:(body:FormData)=>void;busy:boolean}) {
  const [settings,set]=useState(initial);
  const [files,choose]=useState<LocalFile[]>([]);
  const [error,warn]=useState("");
  const id=useRef("");
  const series=seriesName(settings.series);
  const fixed=fixedSupplier(settings,options);
  const invalidSeries=series.length>90 || /[【】<>\x00-\x1f]/.test(series);
  const patch=(v:Partial<Settings>)=>set({...settings,...v});
  const select=(items:LocalFile[])=>{
    warn("");
    const list=items.filter(x=>/\.(jpe?g|png|webp|zip)$/i.test(x.file.name));
    const zip=list.some(x=>/\.zip$/i.test(x.file.name));
    const size=list.reduce((a,b)=>a+b.file.size,0);
    choose([]);
    if(!list.length || (zip && list.length>1))return warn("请选择多张详情图、文件夹或单个 ZIP");
    if(new Set(list.map(x=>x.path.slice(0,x.path.lastIndexOf("/")+1))).size>1)
      return warn("每次只处理一款礼盒，请将不同文件夹分开提交");
    if(list.length>100 || size>90*1024**2 || (!zip && list.some(x=>x.file.size>20*1024**2)))return warn("每批最多 100 张、90MB，单图最多 20MB");
    id.current=crypto.randomUUID();
    choose(list);
  };
  function start(){
    const body=new FormData();
    files.forEach(x=>{body.append("files",x.file);body.append("names",x.path)});
    body.append("request_id",id.current);
    body.append("settings",JSON.stringify({...settings,series,supplier:fixed??settings.supplier}));
    submit(body);
  }
  return <div className="gi-batch">
    <ListingFileDrop accept=".png,.jpg,.jpeg,.webp,.zip" disabled={busy} onFiles={select}
      onReadStart={()=>{choose([]);warn("")}} onReadError={warn}
      heading={files.length?files.length+" 个文件 · "+(files.reduce((s,x)=>s+x.file.size,0)/1024**2).toFixed(1)+" MB":"拖入礼盒详情图或文件夹"}
      description="每次一款 · 多张 JPG、PNG、WebP 或单个 ZIP">
      {error&&<b role="alert">{error}</b>}
    </ListingFileDrop>
    <div className="gi-fields">
      <label>
        <span className="gi-series">系列名（必填）{series&&!invalidSeries&&<small>【{series}】</small>}</span>
        <input required aria-label="系列名" placeholder="例如：喜悦" value={settings.series}
          aria-invalid={invalidSeries} onBlur={()=>patch({series})}
          onChange={e=>patch({series:e.target.value})}/>
        {invalidSeries&&<span role="alert">请只填写一个系列名，最多 90 个字</span>}
      </label>
      <NumberField label="默认售价（元 / 套）" step={.01} value={settings.price} set={price=>patch({price})}/>
      <CostField unit="套" value={settings.cost_price} set={cost_price=>patch({cost_price})}/>
      <label>优先封面颜色<input value={settings.cover} placeholder="默认首款" onChange={e=>patch({cover:e.target.value})}/></label>
      <Common batch f={settings} patch={patch} options={options}/>
    </div>
    <div className="gi-foot"><label className="gi-auto"><input type="checkbox" checked={settings.auto} onChange={e=>patch({auto:e.target.checked})}/>
      全自动：校验通过后直接{settings.listed?"保存并上架":"保存为下架商品"}</label>
      <Button disabled={busy||!files.length||!series||invalidSeries||fixed===0||!validCost(settings.cost_price)} onClick={start}>{busy?"正在上传":settings.auto?"开始全自动处理":"识别并预览"}</Button></div>
  </div>
}

function Square({id,row,p}:{id:string;row:Row;p:Photo}){
  const [x,y,n]=row.rect;
  return <div className="gi-square"><img draggable={false} src={url(id,row.i)} alt={row.color+"开盒图"}
    style={{width:p.w/n*100+"%",height:p.h/n*100+"%",left:-x/n*100+"%",top:-y/n*100+"%"}}/></div>;
}
function CropEditor({id,row,photos,save,close}:{id:string;row:Row;photos:Photo[];save:(v:Row)=>void;close:()=>void}){
  const [item,set]=useState(row);
  const p=photos[item.i-1];
  const [x,y,n]=item.rect;
  const drag=useRef<number[]|undefined>(undefined);
  function move(x:number,y:number,size=n){
    const clamp=(v:number,max:number)=>Math.max(0,Math.min(max,Math.round(v)));
    set({...item,rect:[clamp(x,p.w-size),clamp(y,p.h-size),size]});
  }
  return <Dialog open onOpenChange={open=>{if(!open)close()}}><DialogContent className="gi gi-crop">
    <DialogTitle>调整开盒方图</DialogTitle>
    <DialogDescription>{p.name} · {p.state} · {p.check}</DialogDescription>
    <select value={p.i} aria-label="选择原图" onChange={e=>{const next=photos[+e.target.value-1];set({...item,i:next.i,rect:suggested(next),color:item.color||next.hint||""})}}>
      {photos.map(v=><option key={v.i} value={v.i}>{v.i}. {v.state} {v.hint} · {v.name}</option>)}</select>
    <div className="gi-pair"><img src={url(id,item.i)} alt="原图"/><div style={{touchAction:"none",cursor:"move"}}
      onPointerDown={e=>{e.currentTarget.setPointerCapture(e.pointerId);drag.current=[e.clientX,e.clientY,x,y]}}
      onPointerMove={e=>{if(drag.current){const [sx,sy,ox,oy]=drag.current;const k=n/e.currentTarget.clientWidth;move(ox+(sx-e.clientX)*k,oy+(sy-e.clientY)*k)}}}
      onLostPointerCapture={()=>{drag.current=undefined}}><Square id={id} row={item} p={p}/></div></div>
    <label>裁切范围 · {n} × {n} px<input type="range" min={Math.round(Math.min(p.w,p.h)/4)} max={Math.min(p.w,p.h)} value={n}
      onChange={e=>{const size=+e.target.value;move(x+(n-size)/2,y+(n-size)/2,size)}}/></label>
    <div className="gi-foot"><Button variant="outline" onClick={()=>set({...item,rect:suggested(p)})}><RotateCcw/>恢复定位</Button><Button onClick={()=>save(item)}>应用方图</Button></div>
  </DialogContent></Dialog>
}

export function colorStatus(s:Summary) {
  if(s.pending)return "正在自动取色";
  if(s.missing_color_skus.length)return "待补底色 "+s.missing_color_skus.length+" 款";
  return s.auto_count===s.total?"2D 底色已全部自动取齐":"2D 底色已全部补齐";
}

export function colorChoices(rows:MissingSku[], choices:Record<string,Choice>) {
  return Object.fromEntries(rows.flatMap(row=>{
    const value=choices[row.skuId];
    return value && value.imageUrl===row.imageUrl && value.colorName===row.colorName
      ? [[row.skuId,value] as const] : [];
  }));
}

function GiftColors({summary:s,busy,dirty,save}:{
  summary:Summary;busy:boolean;dirty:(value:boolean)=>void;save:(colors:Record<string,Choice>)=>void;
}) {
  const [choices,set]=useState<Record<string,Choice>>({});
  const rows=s.missing_color_skus;
  const valid=colorChoices(rows,choices);
  const count=Object.keys(valid).length;
  function pick(row:MissingSku,value:string) {
    dirty(true);
    set(old=>({...old,[row.skuId]:{imageUrl:row.imageUrl,colorName:row.colorName,value}}));
  }
  if(s.pending || !rows.length)return <div className="gi-color-done" role="status"><Check/>{colorStatus(s)}</div>;
  return <section className="gi-colors" aria-label="待补底色">
    <div className="gi-foot"><strong role="status">{colorStatus(s)}</strong>
      <span>已自动取色 {s.auto_count} / {s.total}</span></div>
    <div className="gi-color-grid">{rows.map(row=>{
      const value=valid[row.skuId]?.value;
      return <article key={row.skuId}>
        <div className="gi-foot"><strong>{row.colorName || "默认颜色"}</strong><span>{row.reason}</span></div>
        {row.imageUrl?<PhotoPicker key={row.imageUrl} url={row.imageUrl} disabled={busy}
          pick={hex=>pick(row,hex)}/>:<span>暂无实拍图，请手动调色</span>}
        <div className="gi-face" style={value?{background:value,color:previewInk(value)}:undefined}>
          {value?"2D 盒面  "+value:"2D 盒面 · 待取色"}
        </div>
        <div className="gi-foot">
          {row.candidateHex && <Button type="button" size="sm" variant="outline" disabled={busy}
            onClick={()=>pick(row,row.candidateHex!)}>
            <i style={{background:row.candidateHex}}/>采用建议色 {row.candidateHex}
          </Button>}
          <label>微调<input type="color" aria-label={row.colorName+"手动调色"} disabled={busy}
            value={value||row.candidateHex||"#FFFFFF"} onChange={e=>pick(row,e.target.value.toUpperCase())}/></label>
        </div>
      </article>;
    })}</div>
    <div className="gi-foot"><span>已选 {count} / {rows.length} 款</span>
      <Button type="button" disabled={busy||!count} onClick={()=>save(valid)}><Check/>保存底色</Button>
    </div>
  </section>;
}

function Review({t,options,change,busy,dirty}:{t:Task;options:Options;change:(action:string,items:Change[])=>void;busy:boolean;dirty:(flag:boolean)=>void}){
  const [draft,set]=useState(t.data.form);
  const [crop,edit]=useState<number|null>(null);
  const [viewed,view]=useState<Photo|null>(null);
  const original=viewed && t.data.photos[viewed.i-1];
  const photos=t.data.photos;
  const can=t.status==="review" && !busy;
  function patch(v:Partial<Draft>){
    if(!draft)return;
    dirty(true);set({...draft,...v});
  }
  const rows=draft?.rows||[];
  function update(i:number,v:Row){const next=rows.slice();next[i]=v;patch({rows:next})}
  function move(i:number,j:number){const next=rows.slice();next.splice(j,0,...next.splice(i,1));patch({rows:next})}
  const missing=(t.data.palette||[]).filter(c=>!rows.some(r=>r.color.trim()===c));
  function act(action:string){
    if(action==="commit" && missing.length && !confirm("缺少 "+missing.join("、")+" 的开盒图。确认只保存当前规格？"))return;
    change(action,[{id:t.id,revision:t.revision,form:draft && {...draft,supplier:fixedSupplier(draft,options)??draft.supplier},confirm_missing:!!missing.length}]);
  }
  const unused=photos.find(p=>!rows.some(r=>r.i===p.i))||photos[0];
  const srcRow=crop===null||!unused?null:rows[crop]||{i:unused.i,rect:suggested(unused),color:unused.hint||"",cost_price:t.data.settings.cost_price,price:rows[0]?.price||t.data.settings.price};
  return <div className="gi-review">
    <div className="gi-foot"><strong>{t.data.label}</strong><span role="status">{taskStatus(t)}{t.spu_id?" · SPU "+t.spu_id:""} · {t.expires} 到期</span></div>
    {t.error&&<b role="alert">{t.error}</b>}
    {t.color_summary && <GiftColors key={t.color_summary.revision} summary={t.color_summary}
      busy={busy} dirty={dirty} save={colors=>change("colors",[{id:t.id,revision:t.revision,
        colorRevision:t.color_summary?.revision,colors}])}/>}
    {t.status==="review"&&!!t.data.notes?.length&&<div className="gi-warn">识别时需核对：{t.data.notes.join("；")}</div>}
    {draft&&["review","publishing","published"].includes(t.status)&&<>
      <fieldset disabled={!can} className="gi-fields">
        <label>商品名称<input value={draft.title} onChange={e=>patch({title:e.target.value})}/></label>
        <NumberField label="每件套数（套 / 件）" value={draft.pack} set={pack=>patch({pack})}/>
        <Common f={draft} patch={patch} options={options}/>
        {["长","宽","高"].map((k,i)=><NumberField label={k+"（厘米）"} key={k} step={.01} value={Number((draft.dims[i]/10).toFixed(3))}
          set={n=>patch({dims:draft.dims.map((v,j)=>i===j?Math.round(n*1000)/100:v)})}/>)}
      </fieldset>
      <div className="gi-foot"><strong>主图与颜色规格 · {rows.length}</strong><span>图中标注：{t.data.palette?.join("、")||"未识别"}</span></div>
      {missing.length>0&&<div className="gi-warn">尚未匹配：{missing.join("、")}</div>}
      <div className="gi-cards">
        {rows.map((r,i)=><div className="gi-card" key={i}>
          <button className="gi-image" onClick={()=>can?edit(i):view(photos[r.i-1])}><Square id={t.id} row={r} p={photos[r.i-1]}/>
            {i===0&&<b>封面</b>}{can&&<Crop/>}</button>
          <fieldset disabled={!can}>
            <label>颜色 · 图 {r.i}<input value={r.color} onChange={e=>update(i,{...r,color:e.target.value})}/></label>
            <NumberField label="售价（元 / 套）" step={.01} value={r.price} set={price=>update(i,{...r,price})}/>
            <CostField unit="套" value={r.cost_price} set={cost_price=>update(i,{...r,cost_price})}/>
          </fieldset>
          {can&&<div className="gi-tools">
            <button title="设为封面" disabled={!i} onClick={()=>move(i,0)}><Star/></button>
            <button title="前移" disabled={!i} onClick={()=>move(i,i-1)}><ArrowLeft/></button>
            <button title="后移" disabled={i===rows.length-1} onClick={()=>move(i,i+1)}><ArrowRight/></button>
            <button title="移除此规格" onClick={()=>patch({rows:rows.filter((_,j)=>j!==i)})}><Trash2/></button>
          </div>}
        </div>)}
        {can&&rows.length<photos.length&&<button className="gi-plus" onClick={()=>edit(rows.length)}><Plus/>添加颜色</button>}
      </div>
    </>}
    <strong>原始详情图 · {photos.length}</strong>
    <div className="gi-photos">{photos.map(p=><button key={p.i} onClick={()=>view(p)} title={p.name}>
      <img loading="lazy" src={url(t.id,p.i,"thumb")} alt={p.name}/>{p.i} · {photoStatus(t.status,p)}</button>)}</div>
    {["review","failed","queued"].includes(t.status)&&<div className="gi-foot gi-sticky">
      <div className="gi-tools">
        <Button variant="outline" title="移除任务" disabled={busy} onClick={()=>{if(confirm("移除该任务及临时图片？"))act("remove")}}><Trash2/></Button>
        {photos.length>0&&t.status!=="queued"&&<Button variant="outline" disabled={busy} onClick={()=>{if(confirm("重新识别将重置编辑，完成后需手动确认。"))act("retry")}}><RefreshCw/>重新识别</Button>}
      </div>
      {t.status==="review"&&<div className="gi-tools">
        <Button variant="outline" disabled={busy||rows.some(r=>!validCost(r.cost_price))} onClick={()=>act("save")}>保存草稿</Button>
        <Button disabled={busy||!valid(draft)||!!draft&&fixedSupplier(draft,options)===0} onClick={()=>act("commit")}><Check/>确认入库</Button>
      </div>}
    </div>}
    {srcRow&&crop!==null&&<CropEditor id={t.id} row={srcRow} photos={photos} close={()=>edit(null)} save={v=>{update(crop,v);edit(null)}}/>}
    {original&&<Dialog open onOpenChange={v=>{if(!v)view(null)}}><DialogContent className="gi gi-original">
      <DialogTitle>{original.name}</DialogTitle><DialogDescription>{[photoStatus(t.status,original),original.raw?.尺寸,original.raw?.装箱,original.check].filter(Boolean).join(" · ")}</DialogDescription>
      <img src={url(t.id,original.i)} alt={original.name}/>
      <div className="gi-foot"><Button variant="outline" disabled={original.i<=1} onClick={()=>view(photos[original.i-2])}><ArrowLeft/></Button>
        {original.i} / {photos.length}<Button variant="outline" disabled={original.i>=photos.length} onClick={()=>view(photos[original.i])}><ArrowRight/></Button></div>
    </DialogContent></Dialog>}
  </div>
}

type Props={mode:"new"|"tasks";onManual:()=>void;onBag:()=>void;onClose:()=>void;onRefresh:()=>void};
export function ListingDialog({mode,onManual,onBag,onClose,onRefresh}:Props){
  const [screen,show]=useState<"picker"|"batch"|"tasks">("picker");
  const [tasks,setTasks]=useState<Task[]>([]);
  const [options,setOptions]=useState<Options>({categories:[],suppliers:[]});
  const [id,select]=useState("");
  const [selected,mark]=useState<Change[]>([]);
  const [error,warn]=useState("");
  const [busy,lock]=useState(false);
  const [dirty,setDirty]=useState(false);
  const poller=useRef<ReturnType<typeof taskPoller>|null>(null);
  const [pollError,setPollError]=useState("");
  const seen=useRef<Set<string>|null>(null);
  const current=tasks.find(t=>t.id===id)||tasks[0];
  const checked=selected.filter(c=>tasks.some(t=>t.id===c.id&&t.status==="review"&&c.revision===t.revision));
  useEffect(()=>{
    if(screen==="picker")return;
    void request<Options>(api+"/options").then(setOptions).catch(e=>warn(message(e)));
    if(screen!=="tasks")return;
    const polling=taskPoller(signal=>request<{tasks:Task[]}>(api,{signal}),result=>{
      setPollError("");
      const done=result.tasks.filter(t=>t.status==="published"&&!t.color_summary?.pending).map(t=>t.id);
      if(seen.current && done.some(x=>!seen.current?.has(x)))onRefresh();
      seen.current=new Set(done);
      setTasks(result.tasks);
      select(old=>result.tasks.find(t=>t.id===old)?.id||result.tasks[0]?.id||"");
    },e=>setPollError(message(e)));
    poller.current=polling;
    void polling.refresh();
    return ()=>{polling.stop();poller.current=null;setPollError("")};
  },[screen]);
  function leave(){return !busy && (!dirty || confirm("当前修改未保存，放弃修改？"))}
  function close(){if(leave()){if(screen!=="picker")onRefresh();onClose()}}
  async function perform(job:()=>Promise<{ids:string[]}>,upload=false){
    if(busy)return;
    lock(true);warn("");
    try{
      const response=await job();
      setDirty(false);
      mark([]);
      if(upload){select(response.ids[0]);show("tasks")}
      else await poller.current?.refresh(true);
    }catch(e){warn(message(e))}finally{lock(false)}
  }
  function change(action:string,items:Change[]){
    if(action==="commit"&&!confirm("确认将 "+items.length+" 款礼盒按各自上架设置入库？请核对开盒图、颜色与售价。"))return;
    void perform(async()=>{
      const response=await request<{ids:string[]}>(api+"/change",{method:"POST",body:JSON.stringify({action,items})});
      if(action==="colors")onRefresh();
      return response;
    });
  }
  const adding=mode==="new";
  return <Dialog open onOpenChange={v=>{if(!v)close()}}>
    <DialogContent className={"gi gi-"+screen} onInteractOutside={e=>e.preventDefault()}>
      <DialogTitle>{screen==="picker"?adding?"添加商品":"上架任务":screen==="batch"?"自动上架礼盒":"礼盒上架任务"}</DialogTitle>
      <DialogDescription>{screen==="picker"?(adding?"选择上架方式":"选择任务类型"):"草稿保留 24 小时 · "+(screen==="batch"?"默认预览后确认":"共 "+tasks.length+" 款")}</DialogDescription>
      {(error||pollError)&&<b role="alert">{error||pollError}</b>}
      {screen==="picker"?<div className="gi-menu">
        {adding&&<button onClick={()=>{onClose();onManual()}}><Pencil/>手动上架<ChevronRight/></button>}
        <button onClick={()=>show(adding?"batch":"tasks")}><Gift/>{adding?"自动上架礼盒":"礼盒任务"}<ChevronRight/></button>
        <button onClick={()=>{onClose();onBag()}}><Package/>{adding?"自动上架泡袋":"泡袋任务"}<ChevronRight/></button>
      </div>:<>
        <div className="gi-tools"><Button variant="outline" disabled={busy} onClick={()=>{if(leave()){show("picker");warn("");setDirty(false)}}}><ArrowLeft/>返回</Button>
          <Button variant="outline" disabled={busy} onClick={()=>{if(leave()){setDirty(false);warn("");show(screen==="tasks"?"batch":"tasks")}}}>{screen==="tasks"?<Plus/>:<FolderOpen/>}{screen==="tasks"?"新建任务":"礼盒任务"}</Button>
          {screen==="tasks"&&<Button variant="outline" title="刷新" onClick={()=>{warn("");void poller.current?.refresh()}}><RefreshCw/></Button>}
        </div>
        {screen==="batch"?<Batch options={options} busy={busy} submit={body=>void perform(()=>requestForm(api,body),true)}/>:
        <div className="gi-layout">
          <aside><div>{tasks.map(t=><div key={t.id} className={"gi-task"+(current?.id===t.id?" active":"")}>
            <input type="checkbox" aria-label={"选择"+t.data.label} disabled={t.status!=="review"||!valid(t.data.form)||!!t.data.form&&fixedSupplier(t.data.form,options)===0||!!t.error||
              !!t.data.palette?.some(c=>!t.data.form?.rows.some(r=>r.color.trim()===c))}
              checked={checked.some(c=>c.id===t.id)} onChange={e=>mark(e.target.checked?[...checked,{id:t.id,revision:t.revision}]:checked.filter(x=>x.id!==t.id))}/>
            <button onClick={()=>{if(t.id!==current?.id&&leave()){setDirty(false);warn("");select(t.id)}}}>
              {!!t.data.photos.length&&<img loading="lazy" src={url(t.id,t.data.form?.rows[0]?.i||1,"thumb")} alt=""/>}
              <span>{t.data.form?.title||t.data.label}<small>{t.color_summary?colorStatus(t.color_summary):taskStatus(t)+" · "+t.data.photos.length+" 张"}{t.error?" · 异常":t.data.notes?.length&&t.status==="review"?" · 需核对":""}</small></span>
            </button></div>)}</div>
            <Button disabled={busy||dirty||!checked.length} onClick={()=>change("commit",checked)}>勾选入库（{checked.length}）</Button>
          </aside>
          {current?<Review key={current.id+":"+current.revision} t={current} options={options} change={change} busy={busy} dirty={setDirty}/>:<div className="gi-empty">暂无礼盒任务</div>}
        </div>}
      </>}
    </DialogContent>
  </Dialog>
}
