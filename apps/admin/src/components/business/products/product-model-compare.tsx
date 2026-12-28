import { useEffect, useRef, useState, type ReactNode } from "react";
import { Columns2, ChevronDown, WandSparkles, Undo2, RotateCcw, Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import type { ProductModelConfig, ProductModelAsset, ModelSamples, LidPose } from "@/types";
import type { Profile } from "./global-render-controls";
import { delta, innerOverride, sampleImage, sampleSelected, type Row, type Sample } from "./product-model-lids";
import { galleryPhotos } from "./product-model-gallery";
import { SampleView } from "./product-model-sample-view";
import { productModelMaterialIndices } from "./product-model-material-selection";
import "./product-model-compare.css";

type Values = Record<string,string>;
export type Comparison = {
  onLighting?:(id:string)=>void; staleCount?:number;
  onOriginalColors?: (source: {asset:string;colors:Record<number,string>}) => void;
  colors: Row[]; selectedKey?: string; initial: Values; disabled: boolean;
  visible?:boolean; focus?:number; liningFocus?:number; channel:string; initialSamples?:ModelSamples;
  model:ProductModelAsset; mainImages:string[]; galleryUrls:string[]; detailImages:string[]; initialMaps?:Record<string,Values>;
  applySamples: (v:Values, previousDefault?:string|null, maps?:Record<string,Values>, samples?:ModelSamples) => void;
  setMatching: (v:boolean) => void;
};
type Props = {
  published?:string; previewing?:boolean;
  comparison?: Comparison; config?: ProductModelConfig | null; ready:boolean; profile:Profile;
  pose:LidPose; changePose?:(pose:LidPose)=>void; file?:File; children:ReactNode;
};

export function PhotoCompare({comparison,config,ready,profile,pose,changePose,file,children,published,previewing}:Props) {
  const [compare,setCompare] = useState(true);
  const [message,setMessage] = useState("");
  const [processing,setProcessing] = useState(false);
  const [all,setAll]=useState(false);
  const [choice,setChoice]=useState<string>();
  const [revision,refresh]=useState(0);
  const [undo,setUndo] = useState<{values:Values;maps:Record<string,Values>;samples:ModelSamples;defaultKey?:string|null}>();
  const abort=useRef<AbortController|null>(null);
  const selecting=useRef<false | "photo" | "point">(false);
  useEffect(()=>{
    if(comparison?.visible&&ready){
      setCompare(true);
      if(comparison.focus)changePose?.("closed");
    }
  },[comparison?.focus,comparison?.visible,ready]);
  useEffect(()=>setAll(false),[comparison?.selectedKey,comparison?.visible]);
  const inspected = useRef(comparison?.liningFocus);
  useEffect(()=>{
    if (!ready || !comparison?.visible || inspected.current === comparison.liningFocus) return;
    inspected.current = comparison.liningFocus;
    changePose?.("open");
    if (!config?.samples?.[comparison.selectedKey ?? ""]?.open) setCompare(false);
  },[comparison?.liningFocus,comparison?.visible,ready]);
  const [confirm,setConfirm] = useState(false);
  const epoch = useRef(0);
  const rows = comparison?.colors ?? [];
  const current = rows.find(row=>row.key===comparison?.selectedKey);
  const indices = productModelMaterialIndices(config).join(",");
  const unavailable = !ready || !indices || !!comparison?.disabled || !!previewing;
  const locked = unavailable || processing;
  const canBrowse = !unavailable && (!processing || selecting.current==="photo");
  const displayed = compare && !!comparison?.galleryUrls.length;
  const values = config?.sku_colors ?? {};
  const setMatching = comparison?.setMatching;

  useEffect(()=>{
    setConfirm(false);setMessage("");setChoice(undefined);
    if(selecting.current){
      selecting.current=false;epoch.current++;abort.current?.abort();
      setProcessing(false);setMatching?.(false);
    }
  },[current?.key,pose,comparison?.channel,comparison?.visible,displayed,setMatching]);
  useEffect(()=>{
    setProcessing(false); setMatching?.(false); setMessage(""); setConfirm(false); setUndo(undefined);
    return ()=>{selecting.current=false;epoch.current++; abort.current?.abort();};
  },[indices,profile,ready,setMatching]);

  if (!comparison || !current || !comparison.galleryUrls.length) return children;
  const selected = current;
  const tools = comparison;
  const key=selected.key;
  const pair=config?.samples?.[key];
  const record=pose==="closed"?pair?.closed:innerOverride(pair?.open,pair?.closed?.material??-1,config?.material_colors?.[key]??{});
  const stale=record && (record.lighting!==published || previewing ||
    record.value!==(config?.material_colors?.[key]?.[record.material]??values[key])?.toUpperCase());
  function commit(next:Values,maps:Record<string,Values>,samples:ModelSamples) {
    const keys=Object.keys(next);
    if (!keys.length) return;
    setUndo({values:Object.fromEntries(keys.map(k=>[k,values[k] ?? ""])),defaultKey:config?.default_sku_key,
      samples:Object.fromEntries(keys.map(k=>[k,config?.samples?.[k]??{}])),
      maps:Object.fromEntries(keys.map(k=>[k,config?.material_colors?.[k]??{}]))});
    tools.applySamples(next,undefined,maps,samples);
    setChoice(undefined);
    refresh(v=>v+1);
  }
  function stop() {
    selecting.current=false;abort.current?.abort();epoch.current++; setProcessing(false); tools.setMatching(false); setMessage("已取消");
  }
  async function run(scope:"current"|"empty"|"all"|"stale", picked:Sample|string|undefined=scope==="current"?choice:undefined) {
    if ((typeof picked==="string" ? !canBrowse : locked) || !config || (scope==="stale" && !published)) return;
    const list = scope==="current" ? [selected] : rows.filter(r=>scope!=="empty" || !values[r.key]);
    setConfirm(false);
    if (!list.length) {setMessage("所有颜色已设置"); return;}
    if (processing) abort.current?.abort();
    const token = ++epoch.current;
    selecting.current=typeof picked==="string" ? "photo" : picked ? "point" : false;
    if(typeof picked==="string")setMessage("正在定位所选图片的盒盖…");
    setProcessing(true); tools.setMatching(true);
    const controller=new AbortController();
    abort.current=controller;
    const signal=AbortSignal.any([controller.signal,AbortSignal.timeout(150000)]);
    try {
      const {calibrate,calibratePoint,recalibrateSamples}=await import("./product-model-calibration");
      if(scope==="stale"){
        const result=await recalibrateSamples(tools.model,config,rows,tools.galleryUrls,published!,signal,
          s=>{if(token===epoch.current)setMessage(s);},file);
        if(token!==epoch.current)return;
        signal.throwIfAborted();
        commit(result.base,result.maps,result.samples);
        setMessage("已重新校色 "+Object.keys(result.base).length+" 款"+
          (result.missing.length?" · 请手动取色："+result.missing.join("、"):""));
        return;
      }
      if(picked){
        const channel=tools.channel==="base"?undefined:Number(tools.channel);
        if((channel!==undefined || pose==="open") && !values[key]){setMessage("请先设置外盖基础色");return;}
        const ref=typeof picked==="string" ? await sampleSelected(picked,selected,pose,rows,signal,
          Object.values(config.samples??{}).flatMap(({closed})=>{
            const url=sampleImage(tools.galleryUrls,closed?.image);
            return url && closed ? [{url,sample:closed}] : [];
          })) : picked;
        if(token!==epoch.current)return;
        signal.throwIfAborted();
        setMessage("正在校色…");
        const sample=await calibratePoint(tools.model,config,pose,ref,signal,file,channel);
        if(token!==epoch.current)return;
        signal.throwIfAborted();
        const map={...config.material_colors?.[key]};
        if(pose==="open" && pair?.closed?.material===sample.material){
          setMessage("内外盖共用材质，请在外盖调整基础色");return;
        }
        const separate=channel!==undefined || pose==="open";
        if(separate)map[sample.material]=sample.value;
        else delete map[sample.material];
        commit({[key]:separate?values[key]:sample.value},{[key]:map},{[key]:{...config.samples?.[key],[pose]:sample}});
        setMessage("已调整材质 #"+sample.material);
        return;
      }
      if(pose!=="closed")changePose?.("closed");
      const eligible=list.filter(row=>!rows.some(r=>r.key!==row.key && r.name===row.name));
      const result=await calibrate(tools.model,config,eligible,tools.detailImages,signal,
        s=>{if(token===epoch.current)setMessage(s);},file,rows);
      if(token!==epoch.current)return;
      signal.throwIfAborted();
      commit(result.base,result.maps,result.samples);
      setMessage("已校色 "+Object.keys(result.base).length+" 项"+(result.missing.length?" · 请手选闭盒图："+result.missing.join("、"):""));
    } catch(e) {
      if(token===epoch.current)setMessage(signal.aborted?"校色超时":e instanceof Error?e.message:"识别失败");
    } finally {
      if(token===epoch.current) {selecting.current=false;setProcessing(false);tools.setMatching(false);}
    }
  }
  const initial=tools.initial[key]??"";
  const changed=(values[key]??"")!==initial ||
    JSON.stringify(config?.material_colors?.[key])!==JSON.stringify(tools.initialMaps?.[key]) ||
    JSON.stringify(config?.samples?.[key])!==JSON.stringify(tools.initialSamples?.[key]);
  return <div className="mc-workspace">
    <div className="mc-bar">
      <Button type="button" variant={displayed?"secondary":"outline"} aria-pressed={displayed}
        onClick={()=>setCompare(!compare)}><Columns2/>实拍对照</Button>
      {displayed && changePose && <div className="mc-poses">
        {(["closed","open"] as const).map(p=><Button variant="ghost" key={p} aria-pressed={pose===p}
          disabled={processing} onClick={()=>changePose(p)}>{p==="closed"?"外盖":"内盖"}</Button>)}
      </div>}
      <div className="mc-history">
        <Button type="button" size="icon" variant="ghost" title="撤销上次取色" aria-label="撤销上次取色"
          disabled={!undo || locked} onClick={()=>{if(undo) tools.applySamples(undo.values,undo.defaultKey,undo.maps,undo.samples);
            setChoice(undefined);setUndo(undefined);setMessage("已撤销");refresh(v=>v+1);}}><Undo2/></Button>
        <Button type="button" size="icon" variant="ghost" title="恢复当前原色" aria-label="恢复当前原色"
          disabled={locked || !changed} onClick={()=>{commit({[key]:initial},{[key]:tools.initialMaps?.[key]??{}},
            {[key]:tools.initialSamples?.[key]??{}});setMessage("已恢复原色");}}><RotateCcw/></Button>
      </div>
      {!!tools.staleCount && published && !processing &&
        <Button type="button" variant="outline" disabled={locked}
          onClick={()=>void run("stale")}><RotateCcw/>按原采样重新校色 · {tools.staleCount}</Button>}
      {processing ? <Button type="button" variant="outline" onClick={stop}><Loader2 className="product-model-preview-spin"/>停止</Button> :
      <DropdownMenu><DropdownMenuTrigger asChild>
        <Button type="button" disabled={locked}><WandSparkles/>自动取色<ChevronDown/></Button>
      </DropdownMenuTrigger><DropdownMenuContent align="end">
        <DropdownMenuItem onSelect={()=>void run("empty")}>补齐未识别颜色</DropdownMenuItem>
        <DropdownMenuItem disabled={!selected.image&&!tools.detailImages.length} onSelect={()=>void run("current")}>重新识别当前颜色</DropdownMenuItem>
        <DropdownMenuItem onSelect={()=>{
          const keys=rows.map(r=>r.key);
          commit(Object.fromEntries(keys.map(k=>[k,tools.initial[k]??""])),
            Object.fromEntries(keys.map(k=>[k,tools.initialMaps?.[k]??{}])),
            Object.fromEntries(keys.map(k=>[k,tools.initialSamples?.[k]??{}])));
          setMessage("已恢复原配色");
        }}>恢复原配色</DropdownMenuItem>
        <DropdownMenuItem onSelect={()=>setConfirm(true)}>重新识别全部颜色</DropdownMenuItem>
      </DropdownMenuContent></DropdownMenu>}
    </div>
    <div className="mc-stage" data-compare={displayed}>
      {displayed && <SampleView key={[key,pose,tools.channel,revision,record?.image].join(":")} name={selected.name}
        pose={pose} record={record} photos={tools.galleryUrls} locked={locked}
        picker={{active:!!tools.visible,disabled:!canBrowse,all,setAll,
          gallery:galleryPhotos(tools.mainImages,tools.detailImages,rows,selected,sampleImage(tools.galleryUrls,record?.image))}}
        choice={choice} onChoose={src=>{
          setChoice(src);
          if(src)void run("current",src);else setMessage("");
        }}
        onMeasure={point=>void run("current",point)}/>}
      {children}
    </div>
    <div className="mc-swatches">
      {confirm ? <><span>覆盖已设置的颜色？</span>
        <Button type="button" variant="outline" onClick={()=>setConfirm(false)}>取消</Button>
        <Button type="button" disabled={locked} onClick={()=>void run("all")}>确认重取</Button></> :
      <>
        {displayed && pose==="closed" && !record && !processing &&
          <button type="button" disabled={locked} onClick={()=>void run("current")}>识别当前颜色</button>}
        {displayed && record && !choice && <>
          <span><i style={{background:record.target}}/>实拍 {record.target}</span>
          {!stale && <>
            <span><i style={{background:record.seen}}/>渲染 {record.seen}</span>
            <span title={"材质 #"+record.material}><i style={{background:record.value}}/>输入 {record.value}</span>
            <span>ΔE00 {delta(record.target,record.seen).toFixed(2)}</span>
          </>}
        </>}
        <span role="status">{!indices?"请先勾选换色材质":previewing?"灯光预览中，请先发布或取消":message||(published&&stale?"配色或灯光已变更，需重新校色":"")}</span>
        {!choice && !stale && (record?.state==="review" || record?.state==="limit")&&<span className="mc-review">{record.state==="limit"?"当前材质色差较大，待复核":"待复核"}</span>}
      </>}
    </div>
  </div>;
}
