import { RotateCcw } from "lucide-react";
import { Button } from "@/components/ui/button";
import type { Scan } from "../workbench-scene";
import { BAG_ALLOWANCE, STRAP, bagDimensions, type BagSettings } from "./paper-bag.js";
import "./panel.css";

export const defaultBag: BagSettings = {
  view: "both", strap: STRAP, extra: BAG_ALLOWANCE,
  finish: { mode: "cover", roughness: .79, metalness: 0 }
};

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
  const dims = bagDimensions(scan.box, extra);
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
      {slider("单条全长", strap.length, 360, 720, length => handles({ length }))}
    </>}
    {swatch(inside ? "织带" : "提绳", strap.color, color => handles({ color }))}
    {swatch(inside ? "铆钉" : "扣眼", strap.metal, metal => handles({ metal }))}
    <details><summary>预留空间</summary>
      {([["width","袋宽增加",60],["height","袋高增加",100],["depth","侧宽增加",60]] as const).map(([key,label,max]) =>
        <div key={key}>{slider(label, extra[key], 2, max, n => change({ ...value, extra: { ...extra, [key]: n } }))}</div>)}
    </details>
    <div className="wb-row"><small>提袋调整仅用于本次预览</small>
      <Button type="button" size="sm" variant="outline" onClick={() => change(defaultBag)}><RotateCcw/>恢复默认</Button>
    </div>
  </div>;
}
