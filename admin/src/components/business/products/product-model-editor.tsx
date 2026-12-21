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
import { productModelMaterialIndices, withProductModelMaterials } from "./product-model-material-selection";
import { sampleImage } from "./product-model-sample-id";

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
  const values = Object.values(config.sku_colors);
  return values.every(isProductModelHex) && Object.values(config.material_colors ?? {}).every(
    map => Object.values(map).every(isProductModelHex)
  ) && (config.version === 2 || !values.length || productModelMaterialIndices(config).length > 0);
}

function ModelSkuColor({ name, image, value, inherited, active, onSelect, disabled, onChange }: { inherited?:string; image?: string; active: boolean; onSelect: () => void; name: string; value: string; disabled: boolean; onChange: (value: string) => void }) {
  const picker = useRef<HTMLInputElement>(null);
  const valid = isProductModelHex(value);
  const invalid = Boolean(value) && !valid;
  return (
    <Field className="product-model-color-row" data-active={active} onFocus={onSelect} data-invalid={invalid || undefined}>
      <button type="button" className="product-model-color-name" aria-label={`预览${name}`} aria-pressed={active} disabled={disabled} onClick={onSelect}>
        {image && <img alt="" loading="lazy" src={image} />}<span>{name}</span>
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
  title?:string;
  proof?:Settings;
  staged?:boolean;
  spuId?:number;
  onPersisted:(config?:ProductModelConfig)=>void;
  onCommit:(config:ProductModelConfig|undefined,proof:Settings|undefined,now:boolean)=>Promise<void>;
  detailImages?:string[];
  loading?: boolean;
  model: ProductModelAsset | null;
  config: ProductModelConfig | null;
  colors: Array<{ key: string; name: string; image?: string }>;
  onConfigChange: (config: ProductModelConfig | null) => void;
  disabled: boolean;
  onChange: (model: ProductModelAsset | null) => void;
  onUploaded: (model: ProductModelAsset) => void;
  onBusyChange: (busy: boolean) => void;
};

export function ProductModelEditor({ model, config, title, proof, staged, spuId, onPersisted, onCommit, colors, detailImages=[], loading = false, disabled, onChange, onConfigChange, onUploaded, onBusyChange }: Props) {
  const inputRef = useRef<HTMLInputElement>(null);
  const uploadLock = useRef(false);
  const active = useRef(true);
  const [uploading, setUploading] = useState(false);
  const [progress, setProgress] = useState(0);
  const [error, setError] = useState("");
  const [draft, setDraft] = useState<ProductModelConfig | null>(null);
  const [pending,setPending]=useState<{file:File;id:number}>();
  const [status,setStatus]=useState("");
  const [running,setRunning]=useState(false);
  const [channel,setChannel]=useState("base");
  const task=useRef<AbortController | null>(null);
  const inputs=JSON.stringify([model?.id,colors,detailImages]);
  const [activeKey, setActiveKey] = useState<string | null>(null);
  const [removeOpen, setRemoveOpen] = useState(false);
  const latestDraft = useRef({ config, colors });
  latestDraft.current = { config, colors };
  const [loaded,load]=useState<Snapshot>();
  const [retry,reload]=useState(0);
  const [local,setLocal]=useState<{file:File;id:number}>();
  const settings=proof??(loaded?.proof.assetId===model?.id?loaded?.proof:undefined);
  useEffect(()=>{
    if(!model||proof||loading)return;
    setError("");
    if(staged){
      load({config:null,skuKeys:[],proof:{assetId:model.id,sha256:model.sha256,spuId:0,revision:0,visible:true,enabled:false,mode:"shared",margins:[0,0,0,0],boards:[]}});
      return;
    }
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
    return () => { active.current = false; };
  }, []);

  // Only an upload creates a pending job. Never infer one from a saved binding.
  useEffect(()=>{
    if (!pending || model?.id!==pending.id || config?.asset_id!==pending.id || disabled)return;
    if(!colors.length || !detailImages.length){
      setStatus("等待商品颜色与闭盒实拍图");return;
    }
    const controller=new AbortController();
    task.current=controller;
    const signal=AbortSignal.any([controller.signal,AbortSignal.timeout(150000)]);
    setRunning(true);onBusyChange(true);setStatus("准备外盖校色…");
    const progress=(s:string)=>{if(!signal.aborted)setStatus(s);};
    const timer=setTimeout(async()=>{
      try{
        const {calibrate,chooseMaterials}=await import("./product-model-calibration");
        signal.throwIfAborted();
        const indices=chooseMaterials(model.materials);
        if(!indices.length)throw Error("未识别到盒面材质，请在设置颜色中选择");
        const base=withProductModelMaterials(config,indices);
        onConfigChange(base);setDraft(d=>d?base:null);
        const result=await calibrate(model,base,colors,detailImages,signal,progress,pending.file);
        signal.throwIfAborted();
        const count=Object.keys(result.base).length;
        const calibrated=reconcileProductModelConfig({...base,sku_colors:{...base.sku_colors,...result.base},
          material_colors:{...base.material_colors,...result.maps},samples:{...base.samples,...result.samples}},colors);
        onConfigChange(calibrated);setDraft(d=>d?calibrated:null);
        setStatus("已校色 "+count+" / "+colors.length+" 款"+(result.missing.length?" · 请手选闭盒图："+result.missing.join("、"):"")+
          (result.review.length?" · 待复核："+result.review.join("、"):""));
      }catch(err){
        if(!controller.signal.aborted)setStatus(signal.aborted?"校色超时，请检查颜色":err instanceof Error?err.message:"校色失败，请手动检查");
      }finally{
        if(task.current===controller){
          task.current=null;setPending(undefined);setRunning(false);onBusyChange(false);
        }
      }
    },350);
    return ()=>{
      clearTimeout(timer);controller.abort();
      if(task.current===controller){task.current=null;setRunning(false);onBusyChange(false);}
    };
  },[pending,inputs,disabled]);

  async function upload(file?: File) {
    if (!file || disabled || uploadLock.current) return;
    if (!/\.glb$/i.test(file.name)) { setError("只支持贴图内嵌的 GLB 模型"); return; }
    if (!file.size || file.size > MAX_MODEL_BYTES) { setError("请选择不超过 50MB 的非空 GLB 文件"); return; }
    uploadLock.current = true;
    onBusyChange(true);
    setUploading(true);
    setProgress(0);
    setError("");
    try {
      const asset = await api.uploadProductModel(file, (value) => { if (active.current) setProgress(value); });
      if (!active.current) {
        await api.deletePendingProductModel(asset.id).catch(() => undefined);
        return;
      }
      onUploaded(asset);
      onChange(asset);
      const next=reconcileProductModelConfig(replaceProductModelConfig(latestDraft.current.config, asset.id), latestDraft.current.colors);
      onConfigChange(next);setLocal({file,id:asset.id});setChannel("base");setActiveKey(null);setDraft(next);
      if(asset.materials?.length){setStatus("");setPending({file,id:asset.id});}
    } catch (err) {
      if (active.current) setError(err instanceof Error ? err.message : "模型上传失败");
    } finally {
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
  const configuredColors = colors.filter(({ key }) => isProductModelHex(draft?.sku_colors[key] || ""));
  const defaultKey = configuredColors.some(({ key }) => key === draft?.default_sku_key) ? draft!.default_sku_key! : configuredColors[0]?.key;
  const selectedKey = activeKey ?? defaultKey ?? colors[0]?.key;
  const overrideKey=selectedMaterials.some(i=>String(i)===channel)?channel:"base";
  function applySamples(values: Record<string, string>, previousDefault?:string|null, maps?:Record<string,Record<string,string>>,
    samples?:ProductModelConfig["samples"]) {
    if (!draft) return;
    setStatus("");
    const sku_colors = { ...draft.sku_colors };
    for (const [key, value] of Object.entries(values)) {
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
    setActiveKey(key);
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
            <span>{(model.byte_size / 1024 / 1024).toFixed(2)} MB <Badge variant="secondary">{model.animation_count ? `${model.animation_count} 段动画` : "静态模型"}</Badge></span>
            <span>{Object.keys(config?.sku_colors??{}).length} 款配色 · {settings?(settings.enabled?"打样已开启":"未开启打样")+(settings.visible===false?" · 小程序已隐藏":" · 小程序可见"):"读取设置中"}{settings?.boards.length?" · "+settings.boards.length+" 个设计面":""}</span>
          </div>
          <div className="product-model-actions">
            <Button type="button" size="sm" disabled={busy||!settings} onClick={()=>{setPending(undefined);setChannel("base");setActiveKey(null);setDraft(config??replaceProductModelConfig(null,model.id));}}><Palette/>进入工作台</Button>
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
        <Empty>
          <EmptyHeader><Box aria-hidden="true" /><EmptyTitle>未绑定模型</EmptyTitle></EmptyHeader>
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
            busy={busy} invalid={!isProductModelConfigValid(draft)} onColor={setActiveKey}
            progress={status&&<div className="product-model-progress">{status}{running&&<Button variant="outline" size="sm" onClick={()=>{task.current?.abort();setPending(undefined);setStatus("已停止校色");}}>停止</Button>}</div>}
            onPick={i=>{if(model.materials.some(m=>m.index===i)){
              if(!selectedMaterials.includes(i))setDraft(withProductModelMaterials(draft,[...selectedMaterials,i]));
              setChannel(String(i));
              document.getElementById(materialId+"-"+i)?.scrollIntoView({block:"nearest"});
            }}}
            onPersist={staged||!loaded?undefined:async(patch,saveColors)=>{
              if(saveColors && (colors.length!==loaded.skuKeys.length || colors.some(c=>!loaded.skuKeys.includes(c.key))))
                throw Error("商品规格有变动，请先保存商品或重新打开后再保存配色");
              const snapshot=await persistWorkbench({...loaded,config},patch,saveColors?reconcileProductModelConfig(draft,colors)!:undefined);
              load(snapshot);
              const saved=saveColors?snapshot.config??undefined:undefined;
              if(saved)setDraft(saved);
              onPersisted(saved);
            }}
            onSave={async(data,now)=>{await onCommit(JSON.stringify(config??replaceProductModelConfig(null,model.id))===JSON.stringify(draft)?undefined:draft,data,now);setDraft(null);}}
            onOpenChange={(open) => { if (!open) { setMatching(false); setDraft(null); } }} model={model}
            comparison={{ model, detailImages, colors, selectedKey, applySamples, setMatching, initial: config?.sku_colors ?? {},
              channel:overrideKey, initialMaps: config?.material_colors, initialSamples:config?.samples, disabled:disabled||running }}
            config={draft} activeColor={selectedKey && isProductModelHex(draft.sku_colors[selectedKey] || "") ? draft.sku_colors[selectedKey] : undefined}>
            <FieldGroup className="product-model-config">
              <FieldSet className="product-model-materials" disabled={busy}>
                <FieldLegend>换色材质</FieldLegend>
                <div className="product-model-material-toolbar">
                  <span role="status">已选 {selectedMaterials.length} 个</span>
                  <div>
                    <Button type="button" variant="ghost" size="sm" disabled={busy || !model.materials.length || selectedMaterials.length === model.materials.length} onClick={() => setDraft(withProductModelMaterials(draft, model.materials.map(material => material.index)))}>全选</Button>
                    <Button type="button" variant="ghost" size="sm" disabled={busy || !selectedMaterials.length} onClick={() => setDraft(withProductModelMaterials(draft, []))}>清空</Button>
                  </div>
                </div>
                <div className="product-model-material-list">
                  {model.materials.map((material) => <Field key={material.index} orientation="horizontal" className="product-model-material-row" data-selected={selectedMaterials.includes(material.index)} data-current={String(material.index)===overrideKey}>
                    <Checkbox id={`${materialId}-${material.index}`} checked={selectedMaterials.includes(material.index)} disabled={busy}
                      onCheckedChange={(checked) => setDraft(withProductModelMaterials(draft, checked === true ? [...selectedMaterials, material.index] : selectedMaterials.filter(index => index !== material.index)))} />
                    <FieldLabel htmlFor={`${materialId}-${material.index}`}><span>{material.name.trim() || "未命名材质"}</span><span className="product-model-material-index">#{material.index}</span></FieldLabel>
                  </Field>)}
                </div>
                {!model.materials.length ? <span className="product-model-material-empty">此模型没有可选材质</span> : null}
              </FieldSet>
              <FieldSet className="product-model-skus">
                <FieldLegend>商品颜色</FieldLegend>
                {draft.version===2 && selectedMaterials.length>0 && <Select value={overrideKey} disabled={busy} onValueChange={setChannel}>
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
                {colors.map(({ key, name }) => <ModelSkuColor key={key}
                  image={draft.samples?.[key]?.closed && sampleImage(detailImages,draft.samples[key].closed.image)}
                  name={name} active={key === selectedKey} onSelect={() => setActiveKey(key)}
                  value={(overrideKey==="base"?draft.sku_colors[key]:draft.material_colors?.[key]?.[overrideKey]) ?? ""}
                  inherited={overrideKey==="base"?undefined:draft.sku_colors[key]}
                  disabled={busy || (overrideKey!=="base"&&!draft.sku_colors[key])} onChange={value=>editTone(key,value)} />)}
              </FieldSet>
              <Field>
                <FieldLabel htmlFor={defaultId}>默认颜色</FieldLabel>
                <Select value={defaultKey ?? ""} disabled={busy || !configuredColors.length} onValueChange={(key) => { setActiveKey(key); setDraft({ ...draft, default_sku_key: key }); }}>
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
