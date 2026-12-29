import { useEffect, useRef, useState, type ReactNode, type RefObject } from "react";
import { Columns2, ChevronDown, WandSparkles, Undo2, RotateCcw, Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import type { ProductModelConfig, ProductModelAsset, ModelSample, LidPose } from "@/types";
import type { Profile } from "./global-render-controls";
import { delta, missingPhoto, sourceLabel, readLids, sampleImage, sampleSelected, type Row, type Sample } from "./product-model-lids";
import { lightingId, sampleSource, staleSamples } from "./product-model-sample-id";
import { calibratePoint, currentSample, liveReading, withSample, type Probe } from "./product-model-calibration";
import { analyzer } from "./model-analysis";
import { galleryPhotos } from "./product-model-gallery";
import { SampleView } from "./product-model-sample-view";
import { productModelMaterialIndices, withProductModelMaterials } from "./product-model-material-selection";
import "./product-model-compare.css";

export type Comparison = {
  spuId?:number; onMissing?:(keys:string[])=>void;
  onLighting?:(id:string)=>void; staleCount?:number;
  onOriginalColors?: (source: {asset:string;colors:Record<number,string>}) => void;
  colors: Row[]; selectedKey?: string; disabled: boolean;
  visible?:boolean; focus?:number; liningFocus?:number; channel:string;
  liningTargets:number[]; original?:Record<number,string>; initialConfig?:ProductModelConfig|null;
  model:ProductModelAsset; mainImages:string[]; galleryUrls:string[]; detailImages:string[];
  applyConfig:(config:ProductModelConfig)=>void;
  setMatching:(v:boolean)=>void;
};
type Props = {
  published?:string; previewing?:boolean;
  comparison?: Comparison; config?: ProductModelConfig | null; ready:boolean; profile:Profile;
  pose:LidPose; changePose?:(pose:LidPose)=>void; children:ReactNode;
  probe:RefObject<Probe|null>;viewRevision:number;moving?:boolean;openness?:number;
};

function reference(key:string,record:ModelSample):Sample {
  return {...record,source:sampleSource(key,record),quality:record.state==="review"?0:1};
}

export function PhotoCompare({comparison,config,ready,profile,pose,changePose,children,published,previewing,
  probe,viewRevision,moving,openness}:Props) {
  const [compare,setCompare]=useState(true);
  const [message,setMessage]=useState("");
  const [processing,setProcessing]=useState(false);
  const [all,setAll]=useState(false);
  const [choice,setChoice]=useState<string>();
  const [adjusting,setAdjusting]=useState(false);
  const [revision,refresh]=useState(0);
  const [undo,setUndo]=useState<ProductModelConfig>();
  const abort=useRef<AbortController|null>(null);
  const started=useRef("");
  const inspected=useRef(comparison?.liningFocus);
  const rows=comparison?.colors??[];
  const current=rows.find(row=>row.key===comparison?.selectedKey);
  const key=current?.key??"";
  const channel=comparison?.channel??"base";
  const indices=productModelMaterialIndices(config);
  const locked=pose!=="closed" || (openness??0)>0 || channel==="lining" || !published || !ready || !!moving || !!comparison?.disabled || !!previewing || processing;

  const setMatching=comparison?.setMatching;
  const record=config && pose==="closed" && channel!=="lining"?currentSample(config,key,pose,channel):undefined;
  const displayed=compare && !!(comparison?.galleryUrls.length || record?.origin);
  const source=record && sampleSource(key,record);
  const lighting=published??lightingId(profile.settings);
  const stale=record && (record.lighting!==lighting || previewing);
  const [reading,setReading]=useState<{record:ModelSample;view:string;seen?:string}>();
  const view=JSON.stringify([key,channel,viewRevision,openness,lighting,revision,config?.sku_colors[key],
    config?.material_colors?.[key],indices,config?.lining]);
  const live=reading?.record===record && reading?.view===view && !stale && !moving?reading:undefined;
  useEffect(()=>{
    if(comparison?.visible && ready){
      setCompare(true);
      changePose?.("closed");
    }
  },[comparison?.focus,comparison?.visible,ready]);
  useEffect(()=>setAll(false),[key,comparison?.visible]);
  useEffect(()=>{
    if(!ready || !comparison?.visible || inspected.current===comparison.liningFocus)return;
    inspected.current=comparison.liningFocus;
    changePose?.("open");
  },[comparison?.liningFocus,comparison?.visible,ready]);
  useEffect(()=>{
    setProcessing(false);setMatching?.(false);setAdjusting(false);
    return ()=>{abort.current?.abort();abort.current=null;};
  },[key,pose,channel,comparison?.visible,ready,lighting,previewing,config,setMatching]);
  useEffect(()=>{setMessage("");setChoice(undefined);},[key,comparison?.visible,ready]);
  useEffect(()=>{setMessage("");},[channel,pose,lighting]);
  useEffect(()=>{
    setReading(undefined);
    if(!comparison?.visible || !record || !config || stale || moving || !ready || processing)return;
    const timer=setTimeout(()=>{
      if(!probe.current)return;
      try {setReading({record,view,seen:liveReading(probe.current,config,key,pose,record)});}
      catch {setReading({record,view});}
    },200);
    return ()=>clearTimeout(timer);
  },[view,record,comparison?.visible,ready,stale,moving,processing]);

  useEffect(()=>{
    if(!comparison?.visible || comparison.model.schemaVersion!==3 || locked || !current || !config ||
      !indices.length || channel!=="base" || !comparison.spuId || !probe.current ||
      !rows.some(r=>!config.sku_colors[r.key]) || started.current===comparison.model.sha256)return;
    const timer=setTimeout(()=>{
      started.current=comparison.model.sha256;
      void run("empty",undefined,true);
    },200);
    return ()=>clearTimeout(timer);
  },[comparison?.visible,comparison?.model.sha256,comparison?.spuId,locked,channel,config,key]);
  if(!comparison || !current || !config)return children;
  const selected=current, tools=comparison, original=config;
  const photos=record?.origin?[...tools.galleryUrls,record.origin.source_image_url]:tools.galleryUrls;
  const stored=source==="photo"?sampleImage(photos,record?.image):undefined;
  const url=choice??stored??(!record?selected.image:undefined);
  const label=channel==="lining"?"共享内衬":channel!=="base"?"材质 #"+channel:pose==="open"?"合盒后校色":"闭盒外纸";
  function commit(next:ProductModelConfig) {
    setUndo(original);
    tools.applyConfig(next);
    setChoice(undefined);
    refresh(v=>v+1);
  }
  function stop(){
    abort.current?.abort();abort.current=null;setProcessing(false);tools.setMatching(false);setMessage("已取消");
  }
  async function run(scope:"current"|"target"|"empty"|"all"|"stale",picked?:Sample,automatic=false) {
    if(locked || !probe.current)return;
    const batch=scope==="all" || scope==="empty";
    if(batch && !automatic && !window.confirm(scope==="all"?"重新识别图库并替换全部外盖基础色？独立色和内衬保持不变。":"从图库识别并补齐空白基础色？"))return;
    if(scope==="stale" && !window.confirm("按原目标重新求解所有灯光已变更的材质？"))return;
    setProcessing(true);tools.setMatching(true);
    const controller=new AbortController();
    abort.current=controller;
    const signal=AbortSignal.any([controller.signal,AbortSignal.timeout(150000)]);
    let draft=original.version===1?withProductModelMaterials(original,indices):original;
    const notices:string[]=[], skipped:string[]=[];
    let count=0;
    function solve(row:Row,p:LidPose,c:string,ref:Sample,material?:number){
      signal.throwIfAborted();
      if(!probe.current)throw Error("预览已关闭");
      const primary=tools.model.auto_design_regions?.find(a=>a.id==="front")?.materialIndex;
      const preferred=c==="base" && primary!=null && indices.includes(primary) && !draft.material_colors?.[row.key]?.[primary]?primary:undefined;
      const result=calibratePoint(probe.current,draft,row.key,p,c,ref,lighting,material??preferred,tools.model.paperFinish?.albedoMean);
      const {sample,error,originalError}=result;
      const unchanged=originalError!==undefined && error>=originalError;
      if(sample.state!=="matched" || unchanged){
        const reason=sample.state==="limit"?"材质或贴图受限":sample.state==="review"&&!result.warning?"采样需复核":"";
        notices.push([row.name+" #"+sample.material,reason,result.warning,unchanged?"未优于原值，保留原输入":"",
          "最佳 ΔE00 "+error.toFixed(2),"输入 "+sample.value].filter(Boolean).join(" · "));
      }
      draft=withSample(draft,row.key,p,c,sample);
      count++;
    }
    try {
      const progress=(s:string)=>{if(!signal.aborted)setMessage(s);};
      progress("正在校色…");
      if(batch || scope==="stale"){
        const list=rows.filter(row=>scope!=="empty" || !original.sku_colors[row.key]);
        if(!list.length){setMessage("所有颜色已设置");return;}
        const jobs=scope==="stale"?staleSamples(original,lighting):[];
        const shots=batch?await readLids(list,[...tools.detailImages,...tools.galleryUrls],signal,progress,rows,analyzer,tools.spuId):undefined;
        if(shots)tools.onMissing?.(list.filter(r=>!shots.has(r.key)).map(r=>r.key));
        for(const row of list){
          const items=shots?[{pose:"closed" as const,channel:"base",record:undefined}]:jobs.filter(j=>j.key===row.key);
          for(const item of items){
            const ref=item.record?reference(row.key,item.record):shots?.get(row.key);
            if(!ref){skipped.push(row.name+" · "+missingPhoto);continue;}
            progress("校色 · "+row.name);
            await new Promise(resolve=>setTimeout(resolve,0));
            signal.throwIfAborted();
            try{solve(row,item.pose,item.channel,ref,item.record?.material);}
            catch(err){skipped.push(row.name+" "+(err as Error).message);}
          }
        }
      } else {
        let ref:Sample|undefined;
        if(scope==="target"){
          if(record)ref=reference(key,record);
        } else if(url){
          progress("正在定位当前参考图…");
          ref=await sampleSelected(url,selected,pose,rows,signal,picked);
          if(tools.spuId && channel==="base")ref={...ref,origin:record?.origin?.source_image_url===url?record.origin:
            {kind:"own",pose:"closed",color_name:selected.name,
            source_spu_id:tools.spuId,source_size_label:"",source_image_url:url}};
        }
        if(!ref)throw Error("请选择参考图或已有目标色");
        solve(selected,pose,channel,ref,scope==="target"?record?.material:undefined);
      }
      signal.throwIfAborted();
      if(notices.length && !automatic && !window.confirm(notices.join("\n")+"\n采用本次校色结果？")){setMessage("已保留原配色");return;}
      if(count)commit(draft);
      setMessage((count && (batch||scope==="stale")?"已校色 "+count+" 项":"")+(skipped.length?" 未调整："+skipped.join("、"):""));
    } catch(err) {
      if(!controller.signal.aborted)setMessage(signal.aborted?"校色超时":(err as Error).message);
    } finally {
      if(abort.current===controller){abort.current=null;setProcessing(false);tools.setMatching(false);}
    }
  }
  const error=live?.seen && record?delta(record.target,live.seen):undefined;
  const hasTarget=record && pose==="closed" && channel!=="lining";
  return <div className="mc-workspace">
    <div className="mc-bar">
      <Button type="button" variant={displayed?"secondary":"outline"} aria-pressed={displayed}
        disabled={!photos.length} onClick={()=>{setAdjusting(false);setCompare(!compare);}}><Columns2/>实拍对照</Button>
      {changePose && (pose!=="closed" || (openness??0)>0) && <Button variant="outline" disabled={processing} onClick={()=>changePose("closed")}>合上礼盒</Button>}
      <span>{label}</span>
      <div className="mc-history">
        <Button type="button" size="icon" variant="ghost" title="撤销上次取色" aria-label="撤销上次取色"
          disabled={!undo || locked} onClick={()=>{if(undo && window.confirm("恢复到上次取色前的配色草稿？")){
            tools.applyConfig(undo);setUndo(undefined);refresh(v=>v+1);
          }}}><Undo2/></Button>
      </div>
      {hasTarget && <Button type="button" variant="outline" disabled={locked}
        onClick={()=>void run("target")}><RotateCcw/>按原目标重校</Button>}
      {processing ? <Button type="button" variant="outline" onClick={stop}><Loader2 className="product-model-preview-spin"/>停止</Button> :
      <DropdownMenu><DropdownMenuTrigger asChild>
        <Button type="button" disabled={locked}><WandSparkles/>自动取色<ChevronDown/></Button>
      </DropdownMenuTrigger><DropdownMenuContent align="end">
        <DropdownMenuItem disabled={!url} onSelect={()=>void run("current")}>识别当前参考图 · {label}</DropdownMenuItem>
        {!!tools.staleCount && <DropdownMenuItem onSelect={()=>void run("stale")}>按原目标批量重校 · {tools.staleCount}</DropdownMenuItem>}
        <DropdownMenuItem onSelect={()=>void run("empty")}>补齐未识别基础色</DropdownMenuItem>
        <DropdownMenuItem onSelect={()=>void run("all")}>重新识别图库 · 全部基础色</DropdownMenuItem>
        <DropdownMenuItem disabled={!tools.initialConfig} onSelect={()=>{
          if(tools.initialConfig && window.confirm("恢复全部原配色及材质选择？"))commit(tools.initialConfig);
        }}>恢复原配色</DropdownMenuItem>
      </DropdownMenuContent></DropdownMenu>}
    </div>
    <div className="mc-stage" data-compare={displayed}>
      {displayed && <SampleView key={[key,pose,channel,revision,record?.image].join(":")} name={selected.name}
        pose={pose} record={record?{...record,source}:undefined} photos={photos} locked={locked}
        picker={{active:!!tools.visible,disabled:locked,all,setAll,
          gallery:galleryPhotos(tools.mainImages,record?.origin?[...tools.detailImages,record.origin.source_image_url]:tools.detailImages,rows,selected,stored)}}
        choice={choice} fallback={selected.image} onAdjust={()=>setAdjusting(true)}
        onChoose={src=>{setAdjusting(false);setChoice(src);setMessage("");}}
        onMeasure={point=>void run("current",point)}/>}
      {children}
    </div>
    <div className="mc-swatches">
      {displayed && url && !processing && (!record || choice) &&
        <button type="button" disabled={locked} onClick={()=>void run("current")}>识别当前参考图</button>}
      {record && !choice && !adjusting && <>
        <span><i style={{background:record.target}}/>{source==="flat"?"2D 同步":"实拍"} {record.target}</span>
        <span><i style={{background:record.value}}/>输入 #{record.material}　{record.value}</span>
        {live?.seen && error!==undefined && <>
          <span><i style={{background:live.seen}}/>渲染 {live.seen}</span>
          <span className={error>4?"mc-review":undefined}>{error<=4?"已收敛":record.state==="limit" && live.seen===record.seen?"材质 / 贴图受限 · 最佳可达":"当前视角偏差较大"} · 实时 ΔE00 {error.toFixed(2)}</span>
        </>}
        {live && !live.seen && <span>请旋转模型以显示受光面</span>}
        {stale && <span>灯光已更新，请按原目标重校</span>}
      </>}
      {record?.origin && <span>{sourceLabel(record.origin)}</span>}
      <span role="status">{previewing?"灯光预览中，请先发布或取消":message || (!published?"等待全局灯光加载":"") ||
        (!indices.length && channel!=="lining"?"请先勾选换色材质":"")}</span>
    </div>
  </div>;
}
