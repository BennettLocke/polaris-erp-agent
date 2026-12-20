import { useEffect, useRef, useState, type ReactNode, type PointerEvent } from "react";
import { Columns2, Pipette, ChevronDown, WandSparkles, Undo2, RotateCcw, Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import type { ProductModelConfig, ProductModelAsset } from "@/types";
import { extract, samplePoint, type Candidate } from "./product-model-sampling";
import { productModelMaterialIndices } from "./product-model-material-selection";
import "./product-model-compare.css";

type Row = { key: string; name: string; image?: string };
type Values = Record<string,string>;
export type Comparison = {
  colors: Row[]; selectedKey?: string; initial: Values; disabled: boolean;
  channel:string;
  model:ProductModelAsset; detailImages:string[]; initialMaps?:Record<string,Values>;
  applySamples: (v:Values, previousDefault?:string|null, maps?:Record<string,Values>) => void; setMatching: (v:boolean) => void;
};
type Photo = { data:ImageData; shades?:Candidate };
type Point = { x:number; y:number; value:string };
type Props = {
  comparison?: Comparison; config?: ProductModelConfig | null; ready:boolean; profile:object;
  match:(target:string, index?:number)=>{value:string;error:number}; children:ReactNode;
};
const labels = { main:"主体",light:"偏亮",dark:"偏深" } as const;

async function readPhoto(row:Row): Promise<Photo> {
  if (!row.image) throw Error("无规格图");
  const image = new Image();
  image.crossOrigin = "anonymous";
  await new Promise<void>((resolve,reject) => {
    const timeout = window.setTimeout(() => { image.src = ""; reject(Error("规格图读取超时")); },12000);
    image.onload = () => { clearTimeout(timeout); resolve(); };
    image.onerror = () => { clearTimeout(timeout); reject(Error("无法读取规格图")); };
    const url = new URL(row.image!,location.href);
    // Separate pixel-readable requests from cached, display-only thumbnails.
    if (url.origin === "https://img.513sjbz.com" && !url.search) url.searchParams.set("sj-palette","1");
    image.src = url.href;
  });
  const canvas = document.createElement("canvas");
  const scale = Math.min(1,1024/Math.max(image.naturalWidth,image.naturalHeight));
  canvas.width = Math.max(1,Math.round(image.naturalWidth*scale));
  canvas.height = Math.max(1,Math.round(image.naturalHeight*scale));
  const ctx = canvas.getContext("2d")!;
  ctx.drawImage(image,0,0,canvas.width,canvas.height);
  const data = ctx.getImageData(0,0,canvas.width,canvas.height);
  try { return {data,shades:extract(data,row.name)}; }
  catch { return {data}; }
}

export function PhotoCompare({ comparison, config, ready, profile, match, children }:Props) {
  const [compare,setCompare] = useState(true);
  const [picker,setPicker] = useState(false);
  const [point,setPoint] = useState<Point>();
  const [image,setImage] = useState<{id:string; photo?:Photo; error?:string}>();
  const [message,setMessage] = useState("");
  const [processing,setProcessing] = useState(false);
  const [undo,setUndo] = useState<{values:Values;maps:Record<string,Values>; defaultKey?:string|null}>();
  const abort=useRef<AbortController|null>(null);
  const [review,setReview] = useState<string[]>([]);
  const [confirm,setConfirm] = useState(false);
  const epoch = useRef(0);
  const rows = comparison?.colors ?? [];
  const current = rows.find(row=>row.key===comparison?.selectedKey);
  const id = JSON.stringify([current?.key,current?.image,current?.name]);
  const photo = image?.id===id ? image.photo : undefined;
  const error = image?.id===id ? image.error : undefined;
  const shades = photo?.shades;
  const indices = productModelMaterialIndices(config).join(",");
  const locked = !ready || !indices || processing || comparison?.disabled;
  const displayed = compare && rows.some(r=>r.image);
  const values = config?.sku_colors ?? {};
  const setMatching = comparison?.setMatching;

  useEffect(()=>{
    setPoint(undefined); setPicker(false); setMessage(""); setConfirm(false);
    if (!current?.image) return;
    let active = true;
    readPhoto(current).then(photo=>{ if(active) setImage({id,photo}); })
      .catch(()=>{ if(active) setImage({id,error:"规格图不可取色"}); });
    return ()=>{active=false;};
  },[id]);

  useEffect(()=>{
    setProcessing(false); setMatching?.(false); setMessage(""); setConfirm(false); setReview([]);
    return ()=>{epoch.current++; abort.current?.abort();};
  },[indices,profile,ready,setMatching]);

  if (!comparison || !current || (!rows.some(r=>r.image)&&!comparison.detailImages.length)) return children;
  const selected = current;
  const tools = comparison;
  function commit(next:Values,maps?:Record<string,Values>) {
    if (!Object.keys(next).length) return;
    const keys=Object.keys(next);
    setUndo({values:Object.fromEntries(keys.map(k=>[k,values[k] ?? ""])),defaultKey:config?.default_sku_key,
      maps:Object.fromEntries(keys.map(k=>[k,config?.material_colors?.[k]??{}]))});
    tools.applySamples(next,undefined,maps);
  }
  function stop() {
    abort.current?.abort();    epoch.current++; setProcessing(false); tools.setMatching(false); setMessage("已取消");
  }
  async function run(scope:"current"|"empty"|"all", picked?:string) {
    if (locked) return;
    const list = scope==="current" ? [selected] : rows.filter(r=>scope==="all" || !values[r.key]);
    setConfirm(false); setReview([]); setPicker(false); setPoint(undefined);
    if (!list.length) {setMessage("所有颜色已设置"); return;}
    const token = ++epoch.current;
    setProcessing(true); tools.setMatching(true);
    const controller=new AbortController();
    abort.current=controller;
    const signal=AbortSignal.any([controller.signal,AbortSignal.timeout(150000)]);
    try {
      if(picked){
        const channel=tools.channel;
        if(channel!=="base" && !values[selected.key]){setMessage("请先设置基础色");return;}
        const result=match(picked,channel==="base"?undefined:Number(channel));
        if(channel==="base")commit({[selected.key]:result.value});
        else commit({[selected.key]:values[selected.key]},{
          [selected.key]:{...config?.material_colors?.[selected.key],[channel]:result.value}
        });
        if(result.error>32)setReview([selected.name]);
        setMessage(channel==="base"?"已调整基础色":"已调整材质 #"+channel);
        return;
      }
      if(!config)return;
      const {calibrate}=await import("./product-model-calibration");
      const eligible=list.filter(row=>!rows.some(r=>r.key!==row.key && r.name===row.name));
      const result=await calibrate(tools.model,config,eligible,tools.detailImages,signal,
        s=>{if(token===epoch.current)setMessage(s);},undefined,rows);
      if(token!==epoch.current)return;
      signal.throwIfAborted();
      commit(result.base,result.maps);
      setReview([...result.review,...list.filter(row=>!eligible.includes(row)).map(row=>row.name)]);
      setMessage("已校色 "+Object.keys(result.base).length+" 项");
    } catch(e) {
      if(token===epoch.current)setMessage(signal.aborted?"校色超时":e instanceof Error?e.message:"识别失败");
    } finally {
      if(token===epoch.current) {setProcessing(false);tools.setMatching(false);}
    }
  }
  function coordinates(e:PointerEvent<HTMLImageElement>) {
    if (!photo || !picker || locked) return;
    const box = e.currentTarget.getBoundingClientRect(), {data} = photo;
    const x = Math.floor((e.clientX-box.left)/box.width*data.width);
    const y = Math.floor((e.clientY-box.top)/box.height*data.height);
    if(x<0 || y<0 || x>=data.width || y>=data.height) return;
    try {return {x,y,value:samplePoint(data,x,y)};}
    catch {setMessage("请避开透明区域");}
  }
  const initial = tools.initial[selected.key] ?? "";
  return <div className="mc-workspace">
    <div className="mc-bar">
      <Button type="button" size="sm" variant={displayed?"secondary":"outline"} aria-pressed={displayed}
        onClick={()=>{setCompare(!compare);setPicker(false);setPoint(undefined);}}><Columns2/>实拍对照</Button>
      <Button type="button" size="icon-sm" title="从规格图取色" aria-label="从规格图取色" aria-pressed={picker}
        disabled={!photo || locked} variant={picker?"default":"outline"}
        onClick={()=>{setCompare(true);setPicker(!picker);setPoint(undefined);}}><Pipette/></Button>
      <div className="mc-history">
        <Button type="button" size="icon-sm" variant="ghost" title="撤销上次取色" aria-label="撤销上次取色"
          disabled={!undo || processing} onClick={()=>{if(undo) tools.applySamples(undo.values,undo.defaultKey,undo.maps);setUndo(undefined);setReview([]);setMessage("已撤销");}}><Undo2/></Button>
        <Button type="button" size="icon-sm" variant="ghost" title="恢复当前原色" aria-label="恢复当前原色"
          disabled={processing || (values[selected.key]??"")===initial && JSON.stringify(config?.material_colors?.[selected.key])===JSON.stringify(tools.initialMaps?.[selected.key])} onClick={()=>{commit({[selected.key]:initial},{[selected.key]:tools.initialMaps?.[selected.key]??{}});setMessage("已恢复原色");setReview([]);}}><RotateCcw/></Button>
      </div>
      {processing ? <Button type="button" size="sm" variant="outline" onClick={stop}><Loader2 className="product-model-preview-spin"/>停止</Button> :
      <DropdownMenu><DropdownMenuTrigger asChild>
        <Button type="button" size="sm" disabled={locked}><WandSparkles/>自动取色<ChevronDown/></Button>
      </DropdownMenuTrigger><DropdownMenuContent align="end">
        <DropdownMenuItem onSelect={()=>void run("empty")}>补齐未设置颜色</DropdownMenuItem>
        <DropdownMenuItem disabled={!selected.image&&!tools.detailImages.length} onSelect={()=>void run("current")}>识别当前颜色</DropdownMenuItem>
        <DropdownMenuItem onSelect={()=>setConfirm(true)}>重新识别全部颜色</DropdownMenuItem>
      </DropdownMenuContent></DropdownMenu>}
    </div>
    <div className="mc-stage" data-compare={displayed}>
      {displayed && <div className="mc-photo">
        <span className="mc-caption">实拍 · {selected.name}</span>
        {selected.image ? <img key={id} src={selected.image} draggable={false} data-pick={picker} alt={selected.name+"规格图"}
          onPointerMove={e=>{if(picker)setPoint(coordinates(e));}} onPointerLeave={()=>setPoint(undefined)}
          onPointerDown={e=>{if(e.button!==0)return;const p=coordinates(e);if(p){e.preventDefault();void run("current",p.value);}}}
          /> : <span>暂无规格图</span>}
        {point && photo && picker && <div className="mc-lens" style={{backgroundColor:point.value,
          ...(point.x>photo.data.width/2 ? {left:8,right:"auto"} : {})}}>
          <canvas aria-hidden="true" width={23} height={23} ref={canvas=>{
            canvas?.getContext("2d")?.putImageData(photo.data,11-point.x,11-point.y);
          }}/><span>{point.value}</span></div>}
      </div>}
      {children}
    </div>
    <div className="mc-swatches">
      {confirm ? <><span>覆盖已设置的颜色？</span>
        <Button type="button" size="sm" variant="outline" onClick={()=>setConfirm(false)}>取消</Button>
        <Button type="button" size="sm" disabled={locked} onClick={()=>void run("all")}>确认重取</Button></> :
      <>
        {shades && (["main","light","dark"] as const).map(k=><button type="button" key={k} disabled={locked}
          title={labels[k]+" "+shades[k]} onClick={()=>void run("current",shades[k])}>
          <i style={{backgroundColor:shades[k]}}/>{labels[k]}</button>)}
        <span role="status">{!indices ? "请先勾选换色材质" : message || error ||
          (!selected.image ? "无规格图" : !photo ? "正在分析…" : !shades || shades.uncertain ? "待确认" : shades.main)}</span>
        {!!review.length && <span className="mc-review" title={review.join("、")}>待确认：{review.join("、")}</span>}
      </>}
    </div>
  </div>;
}
