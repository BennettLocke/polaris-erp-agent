import { useEffect, useState } from "react";
import { Pipette, Plus, RotateCcw, Trash2 } from "lucide-react";
import { analyzer } from "./model-analysis";
import { photo, type Row } from "./product-model-lids";
import { extract, plausibleTone, previewInk } from "./product-model-sampling";
import type { FlatFace, ProductModelConfig } from "@/types";
import { Button } from "@/components/ui/button";
import { Card, CardAction, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import "./flat-panel.css";

export function FlatPanel({ faces, automatic, reset, change, disabled, colors, skuColors, fallback, onColor }: {
  colors: Row[];
  skuColors: Record<string,string>;
  fallback: ProductModelConfig | null;
  onColor: (key:string, value:string)=>void;
  faces: FlatFace[];
  automatic: boolean;
  reset?: () => void;
  change: (faces: FlatFace[]) => void;
  disabled: boolean;
}) {
  const [selected, select] = useState("");
  const current = faces.find(f => f.id === selected) ?? faces[0];

  const [active, setActive] = useState("");
  const [sampling, setSampling] = useState(false);
  const [message, setMessage] = useState("");
  const sku = colors.find(c=>c.key===active) ?? colors[0];
  const tone = (key:string) => skuColors[key] ?? fallback?.samples?.[key]?.closed?.target ?? fallback?.sku_colors[key];
  const fill = sku && tone(sku.key);
  const ink = fill ? previewInk(fill) : "var(--sj-muted)";

  useEffect(()=>{
    setMessage("");
    setSampling(false);
  }, [sku?.key, sku?.image, sku?.name]);

  useEffect(()=>{
    if(!sampling) return;
    if(!sku?.image || disabled) { setSampling(false); return; }
    const controller = new AbortController();
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(15000)]);
    async function sample(url:string) {
      let worker: ReturnType<typeof analyzer>;
      try {
        worker = analyzer(signal);
        const result = await photo(url, signal, false, worker, sku.name);
        signal.throwIfAborted();
        const candidate = result.tone ?? extract(result.data, sku.name);
        if(!plausibleTone(candidate.main, sku.name)) throw Error();
        onColor(sku.key, candidate.main);
        setMessage(candidate.uncertain ? "取色置信度较低，请核对" : "已取色，随商品保存");
      } catch {
        if(!controller.signal.aborted) setMessage("取色失败，请点击色块手动调整");
      } finally {
        worker?.close();
        if(!controller.signal.aborted) setSampling(false);
      }
    }
    void sample(sku.image);
    return ()=>controller.abort();
  }, [sampling, sku?.key, sku?.image, sku?.name, disabled]);

  function add() {
    let n = 1;
    while (faces.some(f => f.id === "face" + n)) n++;
    const face = { id: "face" + n, name: "新增面 " + n, width: 100, height: 100 };
    change([...faces, face]);
    select(face.id);
  }

  return <Card size="sm" className="flat-panel">
    <CardHeader>
      <CardTitle>2D 设计区域</CardTitle>
      <CardDescription>{automatic ? "已按商品尺寸自动生成，如需调整可直接修改并保存。" :
        faces.length ? "面位已自定义，修改后随商品保存。" : "可手动添加面位，或在基础信息中填写礼盒长宽。"}</CardDescription>
      <CardAction>
        {reset && !automatic && <Button size="sm" variant="ghost" type="button" disabled={disabled} onClick={() => {
          if (!faces.length || window.confirm("重置后将替换当前面位，继续吗？")) {
            reset();
            select("front");
          }
        }}><RotateCcw />重置为商品尺寸</Button>}
        <Button type="button" size="sm" variant="outline" disabled={disabled || faces.length >= 64} onClick={add}>
          <Plus />添加面位
        </Button>
      </CardAction>
    </CardHeader>
    {!!sku && <CardContent className="flat-colors">
      <div className="flat-swatches" role="group" aria-label="预览颜色">
        {colors.map(c=><button key={c.key} type="button" aria-pressed={sku.key===c.key}
          disabled={sampling} onClick={()=>setActive(c.key)}>
          <i style={{backgroundColor:tone(c.key)}}/>{c.name}
        </button>)}
      </div>
      <div className="flat-tools">
        <label title="微调底色">
          <input type="color" aria-label="微调底色" value={fill ?? "#FFFFFF"} disabled={disabled || sampling}
            onChange={e=>{onColor(sku.key,e.target.value.toUpperCase());setMessage("");}}/>
          {fill ?? "未取色"}
        </label>
        <Button type="button" variant="outline" size="sm" disabled={disabled || sampling || !sku.image}
          onClick={()=>setSampling(true)}><Pipette/>{sampling?"取色中…":"从实拍图取色"}</Button>
      </div>
      {(message || !sku.image) && <small role="status">{message || "请先添加该规格的实拍图"}</small>}
    </CardContent>}
    {current && <CardContent className="flat-grid">
      <div>
        <div className="flat-row flat-labels"><span>面位名称</span><span>宽度 (mm)</span><span>高度 (mm)</span></div>
        {faces.map(face => {
          const update = (patch: Partial<FlatFace>) => change(faces.map(f => f === face ? { ...f, ...patch } : f));
          return <div key={face.id} className="flat-row" data-current={current === face}
            onClick={() => select(face.id)} onFocus={() => select(face.id)}>
            <Input disabled={disabled} aria-label="面位名称" maxLength={32} value={face.name}
              onChange={e => update({ name: e.target.value })} />
            {(["width", "height"] as const).map(axis => <Input key={axis} type="number" disabled={disabled}
              min={4} max={100000} step={0.01} aria-label={face.name + (axis === "width" ? "宽度" : "高度")}
              value={face[axis] || ""} onChange={e => update({ [axis]: Number(e.target.value) })} />)}
            <Button type="button" size="icon-sm" variant="ghost" disabled={disabled} aria-label={"删除" + face.name}
              title={"删除" + face.name} onClick={() => change(faces.filter(f => f !== face))}><Trash2 /></Button>
          </div>;
        })}
      </div>
      <figure className="flat-preview">
        <figcaption>{current.name} <span>{current.width} × {current.height} mm</span></figcaption>
        {current.width > 3 && current.height > 3 ? <svg key={current.id} viewBox={`0 0 ${current.width} ${current.height}`}
          role="img" aria-label="整面尺寸与安全留边">
          <rect width="100%" height="100%" stroke="var(--sj-ring)" fill={fill ?? "var(--sj-surface)"} vectorEffect="non-scaling-stroke" />
          <rect x="1.5" y="1.5" width={current.width - 3} height={current.height - 3}
            fill="none" stroke={ink} strokeDasharray="4 3" vectorEffect="non-scaling-stroke" />
          {fill && <text x="50%" y="50%" textAnchor="middle" dominantBaseline="central" fill={ink}
            fontSize={Math.min(current.width/10, current.height/6)}>{fill}</text>}
        </svg> : <span>宽高至少为 4 mm</span>}
        <small>四边内留 1.5 mm</small>
      </figure>
    </CardContent>}
  </Card>;
}
