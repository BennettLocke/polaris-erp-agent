import { useState } from "react";
import { Plus, RotateCcw, Trash2 } from "lucide-react";
import type { FlatFace } from "@/types";
import { Button } from "@/components/ui/button";
import { Card, CardAction, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import "./flat-panel.css";

export function FlatPanel({ faces, automatic, reset, change, disabled }: {
  faces: FlatFace[];
  automatic: boolean;
  reset?: () => void;
  change: (faces: FlatFace[]) => void;
  disabled: boolean;
}) {
  const [selected, select] = useState("");
  const current = faces.find(f => f.id === selected) ?? faces[0];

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
          <rect width="100%" height="100%" stroke="var(--sj-ring)" fill="var(--sj-surface)" vectorEffect="non-scaling-stroke" />
          <rect x="1.5" y="1.5" width={current.width - 3} height={current.height - 3}
            fill="none" stroke="currentColor" strokeDasharray="4 3" vectorEffect="non-scaling-stroke" />
        </svg> : <span>宽高至少为 4 mm</span>}
        <small>四边内留 1.5 mm</small>
      </figure>
    </CardContent>}
  </Card>;
}
