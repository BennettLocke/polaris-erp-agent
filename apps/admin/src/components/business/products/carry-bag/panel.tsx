import { designMargins } from "../workbench-layout";
import { RotateCcw } from "lucide-react";
import { Button } from "@/components/ui/button";
import type { Scan } from "../workbench-scene";
import { BAG_ALLOWANCE, STRAP, defaultStrap, bagDimensions, type BagSettings } from "./paper-bag.js";
import "./panel.css";

export function defaultBag(box?: Scan["box"]): BagSettings {
  const dims=box && bagDimensions(box);
  return {
    view: "both", strap: box ? defaultStrap(bagDimensions(box)) : STRAP,
    extra: BAG_ALLOWANCE, margins:dims?designMargins(dims.width,dims.height,50):[50,50,50,50],
    finish: { mode: "cover", roughness: .79, metalness: 0 }
  };
}

function slider(label: string, value: number, min: number, max: number, change: (n: number) => void, step = 1) {
  return <div className="wb-bag-slider">
    <label className="wb-row">{label}
      <input type="number" min={min} max={max} step={step} key={value} defaultValue={value}
        onKeyDown={e => { if (e.key === "Enter") { e.preventDefault(); e.currentTarget.blur(); } }}
        onBlur={e => {
          const n = e.target.valueAsNumber;
          const next = Number.isFinite(n) ? Math.max(min, Math.min(max, Math.round(n / step) * step)) : value;
          e.target.value = String(+next.toFixed(2));
          if (next !== value) change(+next.toFixed(2));
        }} />
      {step === 1 && <small>mm</small>}
    </label>
    <input type="range" aria-label={label} min={min} max={max} step={step} value={value}
      onChange={e => change(e.target.valueAsNumber)} />
  </div>;
}

function swatch(label: string, value: string, change: (hex: string) => void) {
  return <label className="wb-row">{label}<output>{value.toUpperCase()}</output>
    <input type="color" aria-label={label} value={value} onChange={e => change(e.target.value)} />
  </label>;
}

export function BagPanel({ scan, cover, value, change }: {
  scan?: Scan; cover: string; value: BagSettings; change: (v: BagSettings) => void;
}) {
  if (!scan) return <span>识别闭盒尺寸中…</span>;
  if (!scan.box) return <span>无法识别闭盒尺寸，暂不可生成提袋。</span>;
  const { extra, strap, finish, view } = value;
  const box=scan.box;
  const dims = bagDimensions(box, extra);
  function resize(key:keyof BagSettings["extra"],n:number){
    const extra={...value.extra,[key]:n};
    const next=bagDimensions(box,extra);
    const defaults=designMargins(dims.width,dims.height,50);
    const followsDefault=value.margins.every((v,i)=>v===defaults[i]);
    change({...value,extra,margins:followsDefault?designMargins(next.width,next.height,50):value.margins});
  }
  const [top,right,bottom,left]=value.margins;
  const w=+(dims.width-right-left).toFixed(2), h=+(dims.height-top-bottom).toFixed(2);
  const custom = finish.mode === "custom" || !scan.hasCover;
  const inside = strap.type === "inside";
  const body = custom ? value.body ?? cover : cover;
  const handles = (changes: Partial<typeof strap>) => change({ ...value, strap: { ...strap, ...changes } });
  const material = (changes: Partial<typeof finish>) => change({ ...value, finish: { ...finish, ...changes } });
  return <div className="wb-bag">
    <div className="wb-seg">
      <button type="button" aria-pressed={view === "both"} onClick={() => change({ ...value, view: "both" })}>礼盒与提袋</button>
      <button type="button" aria-pressed={view === "bag"} onClick={() => change({ ...value, view: "bag" })}>仅提袋</button>
    </div>
    <div className="wb-row"><strong>袋身尺寸</strong><small>mm</small></div>
    <div className="wb-bag-size">
      {([["width","袋宽"],["height","袋高"],["depth","侧宽"]] as const).map(([key,label]) =>
        <div key={key}><small>{label}</small><b>{+dims[key].toFixed(1)}</b></div>)}
    </div>
    <div className="wb-row"><small>闭盒</small><small>{[scan.box.length,scan.box.width,scan.box.height].join(" × ")} mm</small></div>
    <div className="wb-row"><strong>正反面设计区域</strong>
      {w>=1 && h>=1 ? <small>{w} × {h} mm</small> : <small className="form-error">请减少留白</small>}
    </div>
    <div className="wb-row"><small>默认 5 cm · 单位 mm</small>
      <Button type="button" variant="outline" className="whitespace-nowrap shrink-0"
        onClick={()=>change({...value,margins:designMargins(dims.width,dims.height,50)})}>按默认留边重算</Button>
    </div>
    <div className="wb-bag-edges">
      {["上","右","下","左"].map((label,i)=><label key={label}>{label}
        <input type="number" min={0} max={1000} step={.1} aria-label={"提袋"+label+"留白"}
          value={value.margins[i]} onChange={e=>{
            const n=Math.min(1000,Math.max(0,e.target.valueAsNumber||0));
            change({...value,margins:value.margins.map((v,j)=>i===j?+n.toFixed(2):v)});
          }}/>
      </label>)}
    </div>
    <strong>袋身材质</strong>
    <select aria-label="袋身材质" value={custom ? "custom" : finish.mode} onChange={e => {
      const mode = e.target.value as typeof finish.mode;
      change({ ...value, body: value.body ?? cover, finish: { ...finish, mode } });
    }}>
      <option value="cover" disabled={!scan.hasCover}>跟随盒盖材质</option>
      <option value="color" disabled={!scan.hasCover}>仅跟随盒盖颜色</option>
      <option value="custom">自定义材质</option>
    </select>
    {swatch("袋身", body, body => change({ ...value, body, finish: { ...finish, mode: "custom" } }))}
    {custom && <>
      {slider("粗糙度", finish.roughness, 0, 1, roughness => material({ roughness }), .01)}
      {slider("金属度", finish.metalness, 0, 1, metalness => material({ metalness }), .01)}
    </>}
    <strong>提手</strong>
    <div className="wb-seg">
      <button type="button" aria-pressed={inside} onClick={() => handles({ type: "inside" })}>内扣织带</button>
      <button type="button" aria-pressed={!inside} onClick={() => handles({ type: "cord" })}>穿绳式</button>
    </div>
    {inside && <>
      {slider("织带宽度", strap.width, 12, 45, width => handles({ width }))}
      {slider("单条全长", strap.length, Math.min(360, strap.length, Math.max(240, defaultStrap(dims).length - 60)), 720, length => handles({ length }))}
    </>}
    {swatch(inside ? "织带" : "提绳", strap.color, color => handles({ color }))}
    {swatch(inside ? "铆钉" : "扣眼", strap.metal, metal => handles({ metal }))}
    <details><summary>预留空间</summary>
      {([["width","袋宽增加",60],["height","袋高增加",100],["depth","侧宽增加",60]] as const).map(([key,label,max]) =>
        <div key={key}>{slider(label, extra[key], 2, max, n => resize(key,n))}</div>)}
    </details>
    <div className="wb-row"><small>四边留白 · mm</small>
      <Button type="button" size="sm" variant="outline" onClick={() => change({ ...defaultBag(scan.box), view })}><RotateCcw/>恢复默认</Button>
    </div>
  </div>;
}
