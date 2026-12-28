import { useRef, useState } from "react";
import { Pipette, RotateCcw } from "lucide-react";
import type { ProductModelAsset, ProductModelConfig } from "@/types";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Field, FieldLabel, FieldLegend, FieldSet } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { chooseLiningMaterials } from "./product-model-material-selection";

type Props = {
  id: string;
  materials: ProductModelAsset["materials"];
  shell: number[];
  original?: Record<number,string>;
  disabled: boolean;
  value?: ProductModelConfig["lining"];
  onInspect: (indices:number[]) => void;
  onChange: (lining?: ProductModelConfig["lining"]) => void;
};

export function ProductModelLining({id, materials, shell, value, original, disabled, onChange, onInspect}: Props) {
  const picker = useRef<HTMLInputElement>(null);
  const [pending, setPending] = useState<number[]>();
  const available = materials.filter(m => !/设计区域|定位面/.test(m.name) && !shell.includes(m.index));
  const selected = value?.indices ?? pending ?? chooseLiningMaterials(available);
  const targets = available.filter(m => selected.includes(m.index));
  const indices = targets.map(m => m.index);
  const color = value?.color ?? "";
  const valid = /^#[0-9a-f]{6}$/i.test(color);
  const swatch = valid ? color : original?.[indices[0]];
  const locked = disabled || !indices.length;

  function edit(next: string) {
    setPending(indices);
    onChange(next ? {indices, color:next.toUpperCase()} : undefined);
  }
  function toggle(index: number, checked: boolean) {
    const next = checked ? [...indices, index] : indices.filter(i => i !== index);
    setPending(next);
    onInspect(next);
    if (value) onChange(next.length ? {...value, indices:next} : undefined);
  }

  return <FieldSet className="product-model-materials product-lining" disabled={disabled}
    onFocus={e=>{if (!e.currentTarget.contains(e.relatedTarget)) onInspect(indices);}}>
    <FieldLegend>内衬颜色 <small>全部规格共用</small></FieldLegend>
    <div className="product-model-color-inputs">
      <input type="color" hidden ref={picker} aria-label="内衬取色器" disabled={locked}
        value={swatch ?? "#ffffff"} onChange={e=>edit(e.currentTarget.value)}/>
      <Button type="button" variant="outline" size="icon-sm" disabled={locked} title="选取内衬颜色"
        aria-label="选取内衬颜色" onClick={()=>picker.current?.click()}>
        {swatch ? <span className="product-model-color-chip" style={{backgroundColor:swatch}}/> : <Pipette/>}
      </Button>
      <Input id={id} className="product-model-hex" value={color}
        placeholder={indices.length===1 && swatch ? "原色 "+swatch : "模型原色"} aria-label="内衬 HEX 色值"
        aria-invalid={!!color && !valid} disabled={locked} spellCheck={false} autoComplete="off"
        onChange={e=>edit(e.currentTarget.value)}/>
      <Button type="button" variant="ghost" size="icon-sm" disabled={disabled || !value} title="恢复内衬原色"
        aria-label="恢复内衬原色" onClick={()=>edit("")}><RotateCcw/></Button>
    </div>
    {color && !valid && <span className="form-error" role="alert">请输入完整的 #RRGGBB 颜色</span>}
    <details>
      <summary>{targets.length ? targets.map(m=>m.name || "#"+m.index).join("、") : "选择内衬材质"}</summary>
      <div className="product-model-material-list">
        {available.map(m=><Field key={m.index} orientation="horizontal" className="product-model-material-row">
          <Checkbox id={id+"-"+m.index} checked={indices.includes(m.index)} disabled={disabled}
            onCheckedChange={checked=>toggle(m.index,checked===true)}/>
          <FieldLabel htmlFor={id+"-"+m.index}><span>{m.name || "未命名材质"}</span>
            <span className="product-model-material-index">#{m.index}</span></FieldLabel>
        </Field>)}
      </div>
      {!available.length && <span className="product-model-material-empty">没有未参与换色的材质</span>}
    </details>
  </FieldSet>;
}
