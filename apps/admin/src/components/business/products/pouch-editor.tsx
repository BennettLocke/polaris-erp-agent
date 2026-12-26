import { useEffect, useRef, useState } from "react";
import { api } from "@/api";
import { Button } from "@/components/ui/button";
import type { ProductModelAsset, ProductModelConfig } from "@/types";
import { checkPouchFile, describePouchModel, filmSlots } from "./pouch-model";
import "./pouch-editor.css";

type Props = {
  model:ProductModelAsset | null;
  config:ProductModelConfig | null;
  colors:{key:string; name:string}[];
  disabled:boolean;
  busy:(value:boolean) => void;
  change:(asset:ProductModelAsset | null, config:ProductModelConfig | null) => void;
};

export function PouchEditor({model, config, colors, disabled, busy, change}:Props) {
  const host = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const [error, setError] = useState("");
  const [selected, select] = useState("");
  const key = colors.find(c => c.key === selected)?.key ?? colors[0]?.key;
  const color = config?.sku_colors[key];
  const [paint, setPaint] = useState<(hex?:string) => void>();
  const url = model?.modelFamily === "pouch" ? model.url : "";
  const spec = describePouchModel(model);
  useEffect(() => {
    setPaint(undefined);
    if (!url || !host.current) return;
    const element = host.current;
    const controller = new AbortController();
    import("./pouch-preview").then(m => m.preview(element, url, controller.signal)).then(fn => {
      if (!controller.signal.aborted) setPaint(() => fn);
    }).catch(e => { if (!controller.signal.aborted) setError(e.message); });
    return () => controller.abort();
  }, [url]);
  useEffect(() => { paint?.(color); }, [paint, color]);

  function bind(asset:ProductModelAsset, sku_colors = {...config?.sku_colors}) {
    change(asset, {version:2, asset_id:asset.id, material_indices:[...filmSlots], sku_colors,
      default_sku_key:Object.keys(sku_colors)[0] ?? null, camera_direction:null, default_pose:"open"});
  }

  async function upload(file:File) {
    busy(true);
    setError("");
    try {
      await checkPouchFile(file);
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
    <header>
      <div><h3>定制泡袋 3D 模型</h3><small>{spec.subtitle}</small></div>
      <input hidden ref={input} type="file" accept=".glb" onChange={e => {
        const file = e.target.files?.[0]; e.target.value = ""; if (file) void upload(file);
      }}/>
      <Button disabled={disabled} onClick={() => input.current?.click()}>{model ? "更换模型" : "上传 GLB"}</Button>
      {model && <Button disabled={disabled} variant="outline" onClick={() => change(null, null)}>解除绑定</Button>}
    </header>
    {error && <p role="alert">{error}</p>}
    <div className="pouch-grid">
      <div className="pouch-view" ref={host}>{!paint && <span>{url ? "正在加载模型…" : "上传模型后可旋转预览"}</span>}</div>
      <div>
        <strong>{url ? model?.file_name : "模型要求"}</strong>
        <small>五个设计区域（宽 × 高，mm）</small>
        {spec.rows.map(({id, name, size}) => <div className="pouch-region" key={id}><span>{name}</span><b>{size}</b></div>)}
        {model && url && key && <div className="pouch-color">
          <small>外膜联动换色 · 材质槽 0–5</small>
          <select aria-label="泡袋规格" value={key} onChange={e => select(e.target.value)}>
            {colors.map(c => <option key={c.key} value={c.key}>{c.name}</option>)}
          </select>
          <input type="color" aria-label="外膜颜色" disabled={disabled} value={color || "#971932"}
            onChange={e => bind(model, {...config?.sku_colors, [key]:e.target.value})}/>
          <output>{color?.toUpperCase() || "原色"}</output>
        </div>}
      </div>
    </div>
  </section>;
}
