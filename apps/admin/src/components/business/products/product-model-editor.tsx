import { lazy, Suspense, useEffect, useId, useRef, useState } from "react";
import type {Settings} from "./workbench-layout";
import {loadWorkbench,persistWorkbench,type Snapshot} from "./workbench-save";
import { Box, Palette, Loader2, Pipette, Trash2, Upload, X } from "lucide-react";

import { api } from "@/api";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Skeleton } from "@/components/ui/skeleton";
import { AlertDialog, AlertDialogContent, AlertDialogHeader, AlertDialogTitle, AlertDialogDescription, AlertDialogFooter, AlertDialogCancel, AlertDialogAction } from "@/components/ui/alert-dialog";
import { Empty, EmptyContent, EmptyHeader, EmptyTitle } from "@/components/ui/empty";
import { Field, FieldGroup, FieldLabel, FieldSet, FieldLegend } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import type { ProductModelAsset, ProductModelConfig } from "@/types";
import "./product-model-editor.css";
import { chooseMaterials, productModelMaterialIndices, withProductModelMaterials } from "./product-model-material-selection";
import { analyzer } from "./model-analysis";
import { sampleImage, staleSamples } from "./product-model-sample-id";
import { ProductModelLining } from "./product-model-lining";

const ProductModelPreview = lazy(() => import("./product-proof"));
const MAX_MODEL_BYTES = 50 * 1024 * 1024;

export function isProductModelHex(value: string) {
  return /^#[0-9a-f]{6}$/i.test(value);
}

export function reconcileProductModelConfig(config: ProductModelConfig | null, colors: Array<{ key: string; name: string }>): ProductModelConfig | null {
  if (!config) return null;
  const sku_colors = Object.fromEntries(colors.filter(({ key }) => Object.prototype.hasOwnProperty.call(config.sku_colors, key)).map(({ key }) => [key, config.sku_colors[key]]));
  const configuredKeys = colors.filter(({ key }) => isProductModelHex(sku_colors[key] || "")).map(({ key }) => key);
  return {
    ...config,
    sku_colors,
    ...(config.version===2 && config.samples ? {samples:Object.fromEntries(
      Object.entries(config.samples).filter(([key])=>sku_colors[key]).map(([key,pair])=>[
        key,Object.fromEntries(Object.entries(pair).filter(([,s])=>config.material_indices.includes(s.material) &&
          s.value===(config.material_colors?.[key]?.[s.material]??sku_colors[key]).toUpperCase()))
      ]))}:{}),
    ...(config.version===2 && config.material_colors ? { material_colors: Object.fromEntries(Object.entries(config.material_colors)
      .filter(([key, values]) => sku_colors[key] && Object.keys(values).length)) } : {}),
    default_sku_key: config.default_sku_key && configuredKeys.includes(config.default_sku_key) ? config.default_sku_key : configuredKeys[0] ?? null,
  };
}

export function replaceProductModelConfig(config: ProductModelConfig | null, assetId: number): ProductModelConfig {
  return {
    version: 2,
    asset_id: assetId,
    material_indices: [],
    sku_colors: { ...config?.sku_colors },
    default_sku_key: config?.default_sku_key ?? null,
    camera_direction: null,
    default_pose: "open",
  };
}

export function updateProductModelColor(config: ProductModelConfig, key: string, value: string, colors?: Array<{ key: string; name: string }>): ProductModelConfig {
  const sku_colors = { ...config.sku_colors };
  if (value === "") delete sku_colors[key];
  else sku_colors[key] = value;
  return reconcileProductModelConfig({ ...config, sku_colors }, colors ?? Object.keys(sku_colors).map((key) => ({ key, name: key })))!;
}

export function isProductModelConfigValid(config: ProductModelConfig | null) {
  if (!config) return true;
  if (config.lining && (config.version !== 2 || !isProductModelHex(config.lining.color)
    || !config.lining.indices.length || config.lining.indices.some(i => config.material_indices.includes(i)))) return false;
  const values = Object.values(config.sku_colors);
  return values.every(isProductModelHex) && Object.values(config.material_colors ?? {}).every(
    map => Object.values(map).every(isProductModelHex)
  ) && (config.version === 2 || !values.length || productModelMaterialIndices(config).length > 0);
}

function ModelSkuColor({ name, image, status, value, inherited, active, onSelect, disabled, onChange }: { status?:string; inherited?:string; image?: string; active: boolean; onSelect: () => void; name: string; value: string; disabled: boolean; onChange: (value: string) => void }) {
  const picker = useRef<HTMLInputElement>(null);
  const valid = isProductModelHex(value);
  const invalid = Boolean(value) && !valid;
  return (
    <Field className="product-model-color-row" data-active={active} onFocus={onSelect} data-invalid={invalid || undefined}>
      <button type="button" className="product-model-color-name" aria-label={`预览${name}`} aria-pressed={active} disabled={disabled} onClick={onSelect}>
        {image && <img alt="" loading="lazy" src={image} />}<span>{name}{status&&<small data-review={status.includes("复核")||status==="需重新校色"}>{status}</small>}</span>
      </button>
      <div className="product-model-color-inputs">
        <input ref={picker} type="color" hidden value={valid ? value : inherited || "#000000"} disabled={disabled} aria-label={`${name}模型颜色取色器`} onChange={(event) => onChange(event.currentTarget.value)} />
        <Button type="button" variant="outline" size="icon-sm" disabled={disabled} aria-label={`${name}模型颜色`} title={`${name}模型颜色`} onClick={() => picker.current?.click()}>
          {valid || inherited ? <span className="product-model-color-chip" style={{ backgroundColor: value||inherited }} /> : <Pipette />}
        </Button>
        <Input className="product-model-hex" value={value} placeholder={inherited?"跟随基础色":"未设置"} aria-label={`${name} HEX 色值`} aria-invalid={invalid} disabled={disabled} spellCheck={false} autoComplete="off" onChange={(event) => onChange(event.currentTarget.value)} />
        <Button type="button" variant="ghost" size="icon-sm" disabled={disabled || !value} aria-label={`清除${name}颜色`} title={`清除${name}颜色`} onClick={() => onChange("")}><X /></Button>
      </div>
      {invalid ? <span className="form-error" role="alert">请输入完整的 #RRGGBB 颜色</span> : null}
    </Field>
  );
}

type Props = {
  lightingId?:string;
  title?:string;
  proof?:Settings;
  staged?:boolean;
  spuId?:number;
  onPersisted:(config?:ProductModelConfig)=>void;
  onCommit:(config:ProductModelConfig|undefined,proof:Settings|undefined,now:boolean)=>Promise<void>;
  mainImages?:string[]; detailImages?:string[];
  loading?: boolean;
  model: ProductModelAsset | null;
  config: ProductModelConfig | null;
  colors: Array<{ key: string; name: string; image?: string; target?:string }>;
  onConfigChange: (config: ProductModelConfig | null) => void;
  disabled: boolean;
  onChange: (model: ProductModelAsset | null) => void;
  onMeasured?: (sizes:Record<string,number[]>)=>void;
  onUploaded: (model: ProductModelAsset) => void;
  onBusyChange: (busy: boolean) => void;
};

export function ProductModelEditor({ model:bound, config, title, proof, staged, spuId, onPersisted, onCommit, colors, mainImages=[], detailImages=[], loading = false, disabled, onChange, onConfigChange, onUploaded, onMeasured, onBusyChange, lightingId }: Props) {
  const inputRef = useRef<HTMLInputElement>(null);
  const uploadLock = useRef(false);
  const active = useRef(true);
  const [uploading, setUploading] = useState(false);
  const [progress, setProgress] = useState(0);
  const [error, setError] = useState("");
  const [draft, setDraft] = useState<ProductModelConfig | null>(null);
  const [lighting,setLighting]=useState<string>();
  const stale=new Set(staleSamples(draft??config,draft?lighting??lightingId:lightingId??lighting).map(s=>s.key));
  const [preview,setPreview]=useState<ProductModelAsset>();
  const model=preview??bound;
  const [pending,setPending]=useState<{file:File;base:ProductModelConfig}>();
  const [onlyReview,filter]=useState(false);
  const [focus,focusClosed]=useState(0);
  const [liningFocus, focusLining] = useState(0);
  const [original, setOriginal] = useState<{asset:string;colors:Record<number,string>}>();
  const [uploadError,setUploadError]=useState("");
  const touched=useRef(new Set<string>());
  const preflight=useRef<AbortController|null>(null);
  const [status,setStatus]=useState("");
  const [running,setRunning]=useState(false);
  const [channel,setChannel]=useState("base");
  const task=useRef<AbortController | null>(null);
  const galleryUrls=[...mainImages,...detailImages,...colors.flatMap(row=>row.image?[row.image]:[])];
  const inputs=JSON.stringify([colors,detailImages]);
  const [activeKey, setActiveKey] = useState<string | null>(null);
  const [removeOpen, setRemoveOpen] = useState(false);
  const latestDraft = useRef({ config, colors });
  latestDraft.current = { config, colors };
  const [loaded,load]=useState<Snapshot>();
  const [retry,reload]=useState(0);
  const [local,setLocal]=useState<{file:File;id:number}>();
  const settings:Settings|undefined=model&&(preview||staged&&!proof)
    ? {assetId:model.id,sha256:model.sha256,spuId:0,revision:0,visible:true,enabled:false,mode:"shared",margins:[0,0,0,0],boards:[]}
    : proof??(loaded?.proof.assetId===model?.id?loaded?.proof:undefined);
  useEffect(()=>{
    if(!model||proof||loading||preview||staged)return;
    setError("");
    const abort=new AbortController();
    load(undefined);
    loadWorkbench(model.id,abort.signal).then(data=>{
      if(data.proof.sha256!==model.sha256 || (spuId && data.proof.spuId!==spuId))throw Error("模型已变更，请重新打开商品");
      if(!abort.signal.aborted)load(data);
    }).catch(e=>{if(!abort.signal.aborted)setError(e.message);});
    return ()=>abort.abort();
  },[model?.id,model?.sha256,spuId,proof,staged,retry,loading]);
  const materialId = useId();
  const defaultId = useId();

  useEffect(() => {
    active.current = true;
    return () => { active.current = false; preflight.current?.abort(); };
  }, []);

  // Only an upload creates a pending job. Never infer one from a saved binding.
  useEffect(()=>{
    if(!pending||!model)return;
    const rows=colors.filter(row=>!pending.base.sku_colors[row.key]&&!touched.current.has(row.key));
    if(!rows.length){setPending(undefined);setStatus(colors.length?"已保留原配色":"暂无商品颜色");return;}
    if(!productModelMaterialIndices(pending.base).length){setPending(undefined);setStatus("未识别到盒面材质，请在配色中勾选");return;}
    if(!detailImages.length && !rows.some(r=>r.target)){setPending(undefined);setStatus("缺少闭盒实拍图");return;}
    const controller=new AbortController();
    task.current=controller;
    const signal=AbortSignal.any([controller.signal,AbortSignal.timeout(150000)]);
    setRunning(true);setStatus("准备外盖校色…");
    const progress=(s:string)=>{if(!signal.aborted)setStatus(s);};
    const timer=setTimeout(async()=>{
      try{
        const {calibrate}=await import("./product-model-calibration");
        signal.throwIfAborted();
        const result=await calibrate(model,pending.base,rows,detailImages,signal,progress,pending.file,colors,(key,closed)=>{
          if(signal.aborted||touched.current.has(key))return;
          setDraft(d=>!d||touched.current.has(key)?d:reconcileProductModelConfig({...d,
            sku_colors:{...d.sku_colors,[key]:closed.value},default_sku_key:pending.base.default_sku_key,
            samples:{...d.samples,[key]:{closed}}},colors));
        });
        signal.throwIfAborted();
        setStatus(result.missing.length?"请手选闭盒图："+result.missing.join("、"):"自动校色完成");
      }catch(err){
        if(!controller.signal.aborted)setStatus(signal.aborted?"校色超时，可补齐未识别颜色":err instanceof Error?err.message:"校色失败，请手动检查");
      }finally{
        if(task.current===controller){task.current=null;setPending(undefined);setRunning(false);}
      }
    },0);
    return ()=>{
      clearTimeout(timer);controller.abort();
      if(task.current===controller){task.current=null;setRunning(false);}
    };
  },[pending,inputs]);

  function openLocal(file:File,asset:ProductModelAsset,indices:number[]){
    const next=reconcileProductModelConfig(replaceProductModelConfig(latestDraft.current.config,asset.id),latestDraft.current.colors)!;
    const base=withProductModelMaterials(next,indices);
    touched.current.clear();filter(false);
    setLocal({file,id:asset.id});setDraft(base);setActiveKey(null);setChannel("base");
    setPending({file,base});setStatus("");
  }

  async function upload(file?: File) {
    if (!file || disabled || uploadLock.current) return;
    const retry=!!preview && file===local?.file;
    if (!/\.glb$/i.test(file.name)) { setError("只支持贴图内嵌的 GLB 模型"); return; }
    if (!file.size || file.size > MAX_MODEL_BYTES) { setError("请选择不超过 50MB 的非空 GLB 文件"); return; }
    uploadLock.current = true;
    onBusyChange(true);
    setUploading(true);setUploadError("");
    setProgress(0);
    setError("");
    let succeeded=false;
    try {
      const controller=new AbortController();
      preflight.current=controller;
      const worker=retry?undefined:analyzer(controller.signal);
      if(worker)void import("./product-proof").catch(()=>undefined);
      let localAsset:ProductModelAsset|undefined=retry?preview:undefined;
      const localTask=worker?.model(file).then(asset=>{
        if(!asset||!active.current||controller.signal.aborted)return;
        localAsset=asset;setPreview(asset);openLocal(file,asset,chooseMaterials(asset.materials));
      }).catch(()=>undefined).finally(()=>worker.close());
      const asset = await api.uploadProductModel(file, (value) => { if (active.current) setProgress(value); });
      controller.abort();
      await localTask;
      if (asset.modelFamily === "pouch") {
        await api.deletePendingProductModel(asset.id);
        throw Error("请在空白泡袋分类中绑定定制泡袋模型");
      }
      if (!active.current || (localAsset&&localAsset.sha256!==asset.sha256)) {
        await api.deletePendingProductModel(asset.id).catch(() => undefined);
        if(active.current)throw Error("上传内容与本地文件不一致，请重新选择");
        return;
      }
      succeeded=true;
      onUploaded(asset);
      onChange(asset);
      if(onMeasured){
        const scan = await import("./workbench-scene").then(module=>module.scanFile(file,new AbortController().signal)).catch(()=>null);
        if(!active.current)return;
        if(scan)onMeasured(Object.fromEntries(Object.entries(scan.faces).map(([key,face])=>[key,face.region.board])));
      }
      const next=reconcileProductModelConfig(replaceProductModelConfig(latestDraft.current.config, asset.id), latestDraft.current.colors);
      onConfigChange(next);
      if(localAsset){
        setDraft(d=>d?{...d,asset_id:asset.id}:null);
        setLocal({file,id:asset.id});
        if(retry&&draft)setPending({file,base:{...draft,asset_id:asset.id}});
      } else openLocal(file,asset,chooseMaterials(asset.materials));
    } catch (err) {
      task.current?.abort();setPending(undefined);setStatus("");
      if(active.current){
        const reason=err instanceof Error ? err.message : "模型上传失败";
        setError(reason);setUploadError(reason);
      }
    } finally {
      preflight.current?.abort();
      if(succeeded)setPreview(undefined);
      uploadLock.current = false;
      if (active.current) {
        setUploading(false);
        onBusyChange(false);
      }
    }
  }

  const [matching, setMatching] = useState(false);
  const busy = disabled || uploading || matching || running;
  const selectedMaterials = productModelMaterialIndices(draft);
  const review=colors.filter(({key})=>{
    const sample=draft?.samples?.[key]?.closed;
    return !stale.has(key) && sample && selectedMaterials.includes(sample.material) && (sample.state==="review"||sample.state==="limit");
  });
  const reviewing=onlyReview&&review.length>0;
  function confirmColors(keys:string[]){
    if(!draft)return;
    const samples={...draft.samples};
    for(const key of keys){
      const closed=samples[key]?.closed;
      if(!closed)continue;
      touched.current.add(key);
      samples[key]={...samples[key],closed:{...closed,state:"confirmed"}};
    }
    setDraft({...draft,samples});
    setActiveKey(review.find(r=>!keys.includes(r.key))?.key??selectedKey??null);
    focusClosed(i=>i+1);
    if(keys.length===review.length)filter(false);
  }
  const configuredColors = colors.filter(({ key }) => isProductModelHex(draft?.sku_colors[key] || ""));
  const defaultKey = configuredColors.some(({ key }) => key === draft?.default_sku_key) ? draft!.default_sku_key! : configuredColors[0]?.key;
  const selectedKey = reviewing&&!review.some(r=>r.key===activeKey)?review[0].key:activeKey ?? defaultKey ?? colors[0]?.key;
  const overrideKey=selectedMaterials.some(i=>String(i)===channel)?channel:"base";
  function applySamples(values: Record<string, string>, previousDefault?:string|null, maps?:Record<string,Record<string,string>>,
    samples?:ProductModelConfig["samples"]) {
    if (!draft) return;
    setStatus("");
    const sku_colors = { ...draft.sku_colors };
    for (const [key, value] of Object.entries(values)) {
      touched.current.add(key);
      if (value) sku_colors[key] = value;
      else delete sku_colors[key];
    }
    const updated=samples && draft.version===1 ? withProductModelMaterials(draft,selectedMaterials) : draft;
    setDraft(reconcileProductModelConfig({ ...updated, sku_colors,
      ...(maps && updated.version===2 ?{material_colors:{...updated.material_colors,...maps}}:{}),
      ...(samples ? {samples:{...updated.samples,...samples}} : {}),
      default_sku_key:previousDefault === undefined ? draft.default_sku_key : previousDefault }, colors));
  }
  function editTone(key:string,value:string){
    if(!draft)return;
    touched.current.add(key);
    setActiveKey(key);filter(false);
    if(overrideKey==="base"){
      setDraft(updateProductModelColor(draft,key,value,colors));
      return;
    }
    const tones={...draft.material_colors?.[key]};
    if(value)tones[overrideKey]=value;
    else delete tones[overrideKey];
    setDraft(reconcileProductModelConfig({...draft,material_colors:{...draft.material_colors,[key]:tones}},colors));
  }
  return (
    <section className="product-model-editor" aria-label="商品 3D 模型">
      <input ref={inputRef} type="file" accept=".glb,model/gltf-binary" aria-label="选择 GLB 模型" hidden disabled={busy} onChange={(event) => {
        const file = event.currentTarget.files?.[0];
        event.currentTarget.value = "";
        void upload(file);
      }} />
      {model ? (
        <div className="product-model-file">
          {colors.find(c=>c.image)?.image?<img alt="" width={66} height={66} style={{objectFit:"cover",borderRadius:5}} src={colors.find(c=>c.image)?.image}/>:<Box aria-hidden="true"/>}
          <div className="product-model-meta">
            <strong>{model.file_name}</strong>
            {!!stale.size && <span className="mc-review">灯光已更新 · {stale.size} 款需重新校色</span>}
            <span>{(model.byte_size / 1024 / 1024).toFixed(2)} MB <Badge variant="secondary">{model.animation_count ? `${model.animation_count} 段动画` : "静态模型"}</Badge></span>
            <span>{Object.keys(config?.sku_colors??{}).length} 款配色 · {settings?(settings.enabled?"打样已开启":"未开启打样")+(settings.visible===false?" · 小程序已隐藏":" · 小程序可见"):"读取设置中"}{settings?.boards.length?" · "+settings.boards.length+" 个设计面":""}</span>
          </div>
          <div className="product-model-actions">
            <Button type="button" size="sm" disabled={busy||!settings} onClick={()=>{setPending(undefined);filter(false);setChannel("base");setActiveKey(null);setDraft(config??replaceProductModelConfig(null,model.id));}}><Palette/>进入工作台</Button>
            {error&&!settings&&<Button type="button" variant="outline" onClick={()=>reload(retry+1)}>重试</Button>}
            <details><summary style={{cursor:"pointer",padding:"6px 10px"}}>更多</summary>
              <Button type="button" variant="outline" size="sm" disabled={busy} onClick={()=>inputRef.current?.click()}><Upload/>更换</Button>
              <a href={model.url} download={model.file_name} target="_blank" rel="noreferrer"> 下载 </a>
              <Button type="button" variant="ghost" size="sm" disabled={busy} onClick={()=>setRemoveOpen(true)}><Trash2/>解除绑定</Button>
            </details>
          </div>
        </div>
      ) : loading ? (
        <div className="product-model-loading" role="status" aria-label="正在加载模型资料"><Skeleton className="product-model-loading-icon" /><div><Skeleton /><Skeleton /></div></div>
      ) : (
        <Empty className="model-upload">
          <Box aria-hidden="true" />
          <EmptyHeader>
            <EmptyTitle>3D 模型（可选）</EmptyTitle>
            <span>可稍后上传 GLB 模型，不影响 2D 设计。</span>
          </EmptyHeader>
          <EmptyContent><Button type="button" variant="outline" disabled={busy} onClick={() => inputRef.current?.click()}><Upload data-icon="inline-start" />上传 GLB 模型</Button></EmptyContent>
        </Empty>
      )}
      {uploading ? (
        <div className="product-model-progress" role="status">
          <span><Loader2 className="product-model-spinner" />{progress < 100 ? `正在上传文件 ${progress}%` : "正在保存模型…"}</span>
          <progress max={100} value={progress} aria-label="模型文件上传进度" />
        </div>
      ) : null}
      {model && status && <div className="product-model-progress" role="status"><span>
        {running && <Loader2 className="product-model-spinner" />}{status}
        {running && <Button type="button" variant="outline" size="sm" onClick={()=>{task.current?.abort();setPending(undefined);setStatus("已停止校色");}}>停止</Button>}
      </span></div>}
      {error ? <div className="form-error" role="alert">{error}</div> : null}
      <AlertDialog open={removeOpen} onOpenChange={setRemoveOpen}>
        <AlertDialogContent>
          <AlertDialogHeader><AlertDialogTitle>解除模型绑定？</AlertDialogTitle><AlertDialogDescription>保存商品后将解除模型绑定，商品图片和其他资料不受影响。取消编辑不会删除模型。</AlertDialogDescription></AlertDialogHeader>
          <AlertDialogFooter><AlertDialogCancel>保留模型</AlertDialogCancel><AlertDialogAction disabled={busy} onClick={() => { setError(""); setDraft(null); setRemoveOpen(false); setPending(undefined); setStatus(""); onChange(null); onConfigChange(null); }}>确认解除</AlertDialogAction></AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
      {draft && settings && model && draft.asset_id === model.id ? (
        <Suspense fallback={<div role="status">正在加载预览…</div>}>
          <ProductModelPreview settings={settings} title={title} file={local?.id===model.id?local.file:undefined}
            colorDirty={JSON.stringify(config??replaceProductModelConfig(null,model.id))!==JSON.stringify(draft)}
            busy={disabled} uploading={uploading} calibrating={matching||running||!!pending||!!preview} invalid={!isProductModelConfigValid(draft)}
            onColor={key=>{filter(false);setActiveKey(key);}}
            progress={(uploading||status||uploadError)&&<div className="product-model-progress" role="status">
              {uploadError&&local&&<span role="alert">{uploadError}<Button size="sm" type="button" onClick={()=>void upload(local.file)}>重试上传</Button></span>}
              {uploading&&<span>{progress<100?"正在上传 "+progress+"%":"正在校验并保存模型"}</span>}
              {status&&<span>{running&&<Loader2 className="product-model-spinner"/>}{status}
                {running&&<Button type="button" variant="outline" size="sm" onClick={()=>{task.current?.abort();setPending(undefined);setStatus("已停止校色");}}>停止</Button>}</span>}
            </div>}
            onPick={i=>{if(model.materials.some(m=>m.index===i&&!/设计区域|定位面/.test(m.name))){
              if (draft.lining?.indices.includes(i)) {
                document.getElementById(materialId+"-lining")?.focus();
                return;
              }
              if(!selectedMaterials.includes(i))setDraft(withProductModelMaterials(draft,[...selectedMaterials,i]));
              setChannel(String(i));
              document.getElementById(materialId+"-"+i)?.scrollIntoView({block:"nearest"});
            }}}
            onPersist={preview||staged||!loaded?undefined:async(patch,saveColors)=>{
              if(saveColors && (colors.length!==loaded.skuKeys.length || colors.some(c=>!loaded.skuKeys.includes(c.key))))
                throw Error("商品规格有变动，请先保存商品或重新打开后再保存配色");
              const snapshot=await persistWorkbench({...loaded,config},patch,saveColors?reconcileProductModelConfig(draft,colors)!:undefined);
              load(snapshot);
              const saved=saveColors?snapshot.config??undefined:undefined;
              if(saved)setDraft(saved);
              onPersisted(saved);
            }}
            onSave={async(data,now)=>{await onCommit(JSON.stringify(config??replaceProductModelConfig(null,model.id))===JSON.stringify(draft)?undefined:draft,data,now);setDraft(null);}}
            onOpenChange={(open) => { if (!open) {
              task.current?.abort();setPending(undefined);setMatching(false);setStatus("");
              setPreview(undefined);setUploadError("");setDraft(null);
            } }} model={model}
            comparison={{ model, focus, liningFocus, onLighting:setLighting, staleCount:stale.size, onOriginalColors:setOriginal, mainImages, galleryUrls, detailImages, colors, selectedKey, applySamples, setMatching, initial: config?.sku_colors ?? {},
              channel:overrideKey, initialMaps: config?.material_colors, initialSamples:config?.samples, disabled:disabled||running }}
            config={draft} activeColor={selectedKey && isProductModelHex(draft.sku_colors[selectedKey] || "") ? draft.sku_colors[selectedKey] : undefined}>
            <FieldGroup className="product-model-config">
              <FieldSet className="product-model-materials" disabled={disabled||matching||running}>
                <FieldLegend>换色材质</FieldLegend>
                <div className="product-model-material-toolbar">
                  <span role="status">已选 {selectedMaterials.length} 个</span>
                  <div>
                    <Button type="button" variant="ghost" size="sm" disabled={busy || model.materials.every(m=>/设计区域|定位面/.test(m.name)||selectedMaterials.includes(m.index)||draft.lining?.indices.includes(m.index))} onClick={() => setDraft(withProductModelMaterials(draft, model.materials.filter(m=>!/设计区域|定位面/.test(m.name)).map(material => material.index)))}>全选</Button>
                    <Button type="button" variant="ghost" size="sm" disabled={busy || !selectedMaterials.length} onClick={() => setDraft(withProductModelMaterials(draft, []))}>清空</Button>
                  </div>
                </div>
                <div className="product-model-material-list">
                  {model.materials.filter(m=>!/设计区域|定位面/.test(m.name)||selectedMaterials.includes(m.index)).map((material) => <Field key={material.index} orientation="horizontal" className="product-model-material-row" data-selected={selectedMaterials.includes(material.index)} data-current={String(material.index)===overrideKey}>
                    <Checkbox id={`${materialId}-${material.index}`} checked={selectedMaterials.includes(material.index)} disabled={busy || draft.lining?.indices.includes(material.index)}
                      onCheckedChange={(checked) => setDraft(withProductModelMaterials(draft, checked === true ? [...selectedMaterials, material.index] : selectedMaterials.filter(index => index !== material.index)))} />
                    <FieldLabel htmlFor={`${materialId}-${material.index}`}><span>{material.name.trim() || "未命名材质"}</span><span className="product-model-material-index">#{material.index}</span></FieldLabel>
                  </Field>)}
                </div>
                {!model.materials.length ? <span className="product-model-material-empty">此模型没有可选材质</span> : null}
              </FieldSet>
              <ProductModelLining key={model.id} id={materialId+"-lining"} materials={model.materials}
                original={original && original.asset===model.sha256 ? original.colors : undefined}
                onInspect={()=>focusLining(i=>i+1)}
                shell={selectedMaterials} value={draft.lining} disabled={busy} onChange={lining=>{
                  const {lining: _previous, ...rest} = draft;
                  setDraft(lining ? {...withProductModelMaterials(rest,selectedMaterials),lining} : rest);
                }}/>
              <FieldSet className="product-model-skus">
                <FieldLegend>商品颜色</FieldLegend>
                {draft.version===2 && selectedMaterials.length>0 && <Select value={overrideKey} disabled={disabled||matching||running} onValueChange={setChannel}>
                  <SelectTrigger aria-label="调整材质"><SelectValue/></SelectTrigger>
                  <SelectContent>
                    <SelectGroup>
                    <SelectItem value="base">基础色 · 未单独设置的材质</SelectItem>
                    {model.materials.filter(m=>selectedMaterials.includes(m.index)).map(m=>
                      <SelectItem key={m.index} value={String(m.index)}>{m.name||"未命名"} #{m.index}
                        {Object.values(draft.material_colors??{}).some(row=>row[m.index])?" · 独立色":""}</SelectItem>)}
                    </SelectGroup>
                  </SelectContent>
                </Select>}
                {!colors.length ? <span className="product-model-material-empty">暂无商品颜色</span> : null}
                <div className="wb-review">
                  <span>已配色 {configuredColors.length} / {colors.length}</span>
                  {!!stale.size&&<span className="mc-review">灯光已更新 · {stale.size} 款需重新校色</span>}
                  {!!review.length&&<>
                    <button type="button" aria-pressed={reviewing} onClick={()=>{
                      filter(!reviewing);setChannel("base");setActiveKey(review[0].key);focusClosed(i=>i+1);
                    }}>{reviewing?"查看全部":"只看待复核 "+review.length}</button>
                    <Button type="button" variant="outline" size="sm" disabled={matching||running||!review.some(r=>r.key===selectedKey)}
                      onClick={()=>confirmColors([selectedKey!])}>确认当前颜色</Button>
                    <Button type="button" variant="outline" size="sm" disabled={matching||running}
                      onClick={()=>confirmColors(review.map(r=>r.key))}>确认全部候选</Button>
                  </>}
                </div>
                {(reviewing?review:colors).map(({ key, name }) => <ModelSkuColor key={key}
                  status={stale.has(key)?"需重新校色":review.some(r=>r.key===key)?(draft.samples?.[key]?.closed?.state==="limit"?"复核 · 材质受限":"待复核"):
                    draft.samples?.[key]?.closed?.state==="confirmed"?"已确认":!draft.sku_colors[key]?(running?"识别中":"未识别"):undefined}
                  image={draft.samples?.[key]?.closed && sampleImage(galleryUrls,draft.samples[key].closed.image)}
                  name={name} active={key === selectedKey} onSelect={() => {setActiveKey(key);if(review.some(r=>r.key===key))focusClosed(i=>i+1);}}
                  value={(overrideKey==="base"?draft.sku_colors[key]:draft.material_colors?.[key]?.[overrideKey]) ?? ""}
                  inherited={overrideKey==="base"?undefined:draft.sku_colors[key]}
                  disabled={disabled || matching || (overrideKey!=="base"&&!draft.sku_colors[key])} onChange={value=>editTone(key,value)} />)}
              </FieldSet>
              <Field>
                <FieldLabel htmlFor={defaultId}>默认颜色</FieldLabel>
                <Select value={defaultKey ?? ""} disabled={disabled||running||matching||!configuredColors.length} onValueChange={(key) => { filter(false);setActiveKey(key); setDraft({ ...draft, default_sku_key: key }); }}>
                  <SelectTrigger id={defaultId}><SelectValue placeholder="未设置" /></SelectTrigger>
                  <SelectContent><SelectGroup>{configuredColors.map(({ key, name }) => <SelectItem key={key} value={key}>{name}</SelectItem>)}</SelectGroup></SelectContent>
                </Select>
              </Field>
              {draft.version === 1 && Object.keys(draft.sku_colors).length > 0 && !selectedMaterials.length ? <div className="form-error" role="alert">请选择至少一个换色材质</div> : null}
            </FieldGroup>

          </ProductModelPreview>
        </Suspense>
      ) : null}
    </section>
  );
}
