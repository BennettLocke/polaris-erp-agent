import { useEffect, useRef, useState } from "react";
import { ImagePlus, X, Upload } from "lucide-react";
import { Switch } from "@/components/ui/switch";
import { Select,SelectTrigger,SelectValue,SelectContent,SelectItem } from "@/components/ui/select";
import { safeWindow } from "./pouch-print";
import type { Paint, Artwork } from "./pouch-preview";
import { api } from "@/api";
import { Button } from "@/components/ui/button";
import type { ProductModelAsset, ProductModelConfig } from "@/types";
import { describePouchModel, filmSlots } from "./pouch-model";
import "./pouch-editor.css";

type Props = {
  model:ProductModelAsset | null;
  config:ProductModelConfig | null;
  colors:{key:string; name:string}[];
  servicePreview?:boolean;
  disabled:boolean;
  busy:(value:boolean) => void;
  change:(asset:ProductModelAsset | null, config:ProductModelConfig | null) => void;
};

export function PouchEditor({model, config, colors, disabled, busy, change, servicePreview}:Props) {
  const host = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const [error, setError] = useState("");
  const [selected, select] = useState("");
  const key = colors.find(c => c.key === selected)?.key ?? colors[0]?.key;
  const color = config?.sku_colors[key];
  const [paint, setPaint] = useState<Paint>();
  const [images,setImages]=useState<Artwork>({});
  const [active,setActive]=useState("front");
  const artwork=useRef<HTMLInputElement>(null);
  const shared=config?.pouch_shared_side!==false;
  const region=model?.designRegions?.find(r=>r.id===active);
  const safe=region && safeWindow(region);
  // The export may already exclude the folded strip from both printable panels.
  const fin=region?.id.startsWith("back") && !region.sealMarginsMm?.backSeam ? model?.fin?.width_mm : 0;
  const face=shared&&active==="right"?"left":active;
  const v3=(model?.schemaVersion===3||model?.schemaVersion===4);
  const indices=config?.version===2 ? config.material_indices : model?.linkedMaterialIndices ?? model?.auto_material_indices ?? filmSlots;
  const slotKey=indices.join("、");
  const live=useRef(new Set<string>());
  useEffect(()=>{
    const urls=new Set(Object.values(images).map(img=>img.src));
    for(const url of live.current)if(!urls.has(url))URL.revokeObjectURL(url);
    live.current=urls;
  },[images]);
  useEffect(()=>()=>live.current.forEach(url=>URL.revokeObjectURL(url)),[]);
  async function loadImage(file:File){
    const src=URL.createObjectURL(file);
    const img=new Image();
    try{
      img.src=src;await img.decode();
      if(img.naturalWidth*img.naturalHeight>32000000)throw Error();
      setImages(prev=>({...prev,[face]:img}));setError("");
    }catch{URL.revokeObjectURL(src);setError("请选择 3200 万像素以内的 PNG 或 JPEG 图片");}

  }
  const url = model?.modelFamily === "pouch" ? model.url : "";
  const spec = describePouchModel(model);
  useEffect(() => {
    setPaint(undefined);
    setImages({});setActive("front");
    if (!url || !host.current || !model) return;
    const element = host.current;
    const controller = new AbortController();
    import("./pouch-preview").then(m => m.preview(element, model, controller.signal, indices)).then(fn => {
      if (!controller.signal.aborted) setPaint(() => fn);
    }).catch(e => { if (!controller.signal.aborted) setError(e.message); });
    return () => controller.abort();
  }, [url,slotKey]);
  useEffect(() => { paint?.(color,images,shared); }, [paint, color,images,shared]);

  function bind(asset:ProductModelAsset, sku_colors = {...config?.sku_colors}) {
    if(asset.auto_config){
      change(asset,asset===model?{...asset.auto_config,...config,sku_colors,
        default_sku_key:config?.default_sku_key??Object.keys(sku_colors)[0]??null}:asset.auto_config);
      return;
    }
    change(asset, {version:2, asset_id:asset.id, material_indices:[...(asset.linkedMaterialIndices ?? asset.auto_material_indices ?? filmSlots)], sku_colors,
      default_sku_key:Object.keys(sku_colors)[0] ?? null, camera_direction:null, default_pose:"open"});
  }

  async function upload(file:File) {
    busy(true);
    setError("");
    try {
      if(file.size>50*1024*1024)throw Error("请选择 50 MB 以内的 GLB 文件");
      const asset = await api.uploadProductModel(file);
      if (asset.modelFamily !== "pouch") {
        await api.deletePendingProductModel(asset.id);
        throw Error("服务端未识别为定制泡袋");
      }
      bind(asset);
    } catch (e) { setError(e instanceof Error ? e.message : "上传失败"); }
    finally { busy(false); }
  }

  return <section className="pouch-editor">
    {!servicePreview && <header>
      <div><h3>定制泡袋 3D 模型</h3><small>{spec.subtitle}</small></div>
      <input hidden ref={input} type="file" accept=".glb" onChange={e => {
        const file = e.target.files?.[0]; e.target.value = ""; if (file) void upload(file);
      }}/>
      <Button type="button" className="whitespace-nowrap shrink-0" disabled={disabled} onClick={() => input.current?.click()}><Upload/>{model ? "更换模型" : "上传 GLB"}</Button>
      {model && <Button type="button" className="whitespace-nowrap shrink-0" disabled={disabled} variant="outline" onClick={() => change(null, null)}>解除绑定</Button>}
    </header>}
    {error && <p role="alert">{error}</p>}
    <div className="pouch-grid">
      <div className="pouch-view" ref={host}>{!paint && !error && <span>{url ? "正在加载模型…" : "上传模型后可旋转预览"}</span>}</div>
      <div>
        <strong>{url ? model?.file_name : "模型要求"}</strong>
        <small>五个设计区域（宽 × 高，mm）</small>
        {spec.rows.map(({id, name, size}) => <div className="pouch-region" key={id}>{v3?<Button type="button" size="sm" className="whitespace-nowrap shrink-0" variant={id===active?"secondary":"ghost"}
          aria-pressed={id===active} onClick={()=>setActive(id)}>{name} · #{model.designRegions?.find(r=>r.id===id)?.materialIndex}</Button>:<span>{name}</span>}<b>{size}</b></div>)}
        {model && url && key && <div className="pouch-color">
          <small>外膜联动换色 · 材质槽 {slotKey}</small>
          <Select value={key} onValueChange={select}><SelectTrigger aria-label="泡袋规格"><SelectValue/></SelectTrigger>
            <SelectContent>{colors.map(c=><SelectItem key={c.key} value={c.key}>{c.name}</SelectItem>)}</SelectContent>
          </Select>
          <input type="color" aria-label="外膜颜色" disabled={disabled} value={color || "#971932"}
            onChange={e => bind(model, {...config?.sku_colors, [key]:e.target.value})}/>
          <output>{color?.toUpperCase() || "原色"}</output>
        </div>}
      </div>
    </div>
    {v3 && region && safe && <div className="pouch-art">
      <svg aria-label={region.name+"热封安全线"} viewBox={`${region.id==="backRight"?-(fin||0):0} 0 ${region.widthMm+(fin||0)} ${region.heightMm}`}>
        <rect width={region.widthMm} height={region.heightMm} fill={color??"var(--sj-border)"}/>
        {images[face] && <image href={images[face].src} width={region.widthMm} height={region.heightMm} preserveAspectRatio="none"/>}
        {!!fin && <rect x={region.id==="backRight"?-fin:region.widthMm} width={fin} height={region.heightMm}
          fill="var(--sj-border)" stroke="var(--sj-heading)" strokeDasharray="4 4" vectorEffect="non-scaling-stroke"/>}
        <rect {...safe} fill="none" stroke="var(--sj-heading)" strokeWidth="2" vectorEffect="non-scaling-stroke"/>
        <rect {...safe} fill="none" stroke="var(--sj-surface)" strokeDasharray="4 4" vectorEffect="non-scaling-stroke"/>
      </svg>
      <div>
        <strong>{region.name} · UV0</strong>
        <small>热封与背封安全线 · 可用 {Number(safe.width.toFixed(3))} × {Number(safe.height.toFixed(3))} mm</small>
        {!!fin && <small>背封折边 {fin} mm · 已在画板外预留</small>}
        <label><Switch checked={shared} disabled={disabled} onCheckedChange={checked=>change(model,{...model.auto_config!,...config,pouch_shared_side:checked})}/>
          左右风琴{shared?"同图":"分图"}</label>
        <div className="pouch-color">
          <input hidden type="file" ref={artwork} accept="image/png,image/jpeg" onChange={e=>{
            const f=e.target.files?.[0];e.target.value="";if(f)void loadImage(f);
          }}/>
          <Button type="button" variant="outline" className="whitespace-nowrap shrink-0" onClick={()=>artwork.current?.click()}><ImagePlus/>试贴图片</Button>
          {images[face] && <Button type="button" variant="ghost" className="whitespace-nowrap shrink-0" onClick={()=>setImages(({[face]:_,...rest})=>rest)}><X/>移除</Button>}
        </div>
        <small>{servicePreview ? "拖动模型可旋转查看。试贴与换色仅在本次预览中生效。" :
          "试贴仅在本地预览。保存商品会记录风琴同图设置，正式印稿由设计工作台发布。"}</small>
      </div>
    </div>}
  </section>;
}
