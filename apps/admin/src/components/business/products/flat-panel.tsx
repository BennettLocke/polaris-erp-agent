import { useState } from "react";
import type { FlatFace } from "@/types";
import { Button } from "@/components/ui/button";
import { defaults } from "./flat-design";
import "./flat-panel.css";

export function FlatPanel({faces,dimensions,change,disabled}:{
  faces:FlatFace[]; dimensions:string[]; change:(faces:FlatFace[])=>void; disabled:boolean;
}) {
  const [selected,select]=useState("");
  const current=faces.find(f=>f.id===selected)??faces[0];
  const generated=defaults(dimensions);
  function add(){
    let n=1;
    while(faces.some(f=>f.id==="face"+n)) n++;
    const face={id:"face"+n,name:"新增面 "+n,width:100,height:100};
    change([...faces,face]);select(face.id);
  }
  return <fieldset disabled={disabled} className="flat-panel">
    <div className="flat-actions"><strong>2D 设计区域</strong>
      <Button type="button" size="sm" variant="outline" disabled={!generated.length} onClick={()=>{
        if(!faces.length || window.confirm("按商品尺寸重新生成将替换当前面位，继续吗？")){
          change(generated);select("front");
        }
      }}>按商品尺寸生成</Button>
      <Button type="button" size="sm" variant="outline" disabled={faces.length>=64} onClick={add}>＋ 添加面位</Button>
    </div>
    <p>{generated.length ? "生成时小盒按主盒对半排列估算，请核对实物尺寸。" : "填写商品长宽高后可自动生成，也可直接添加面位。"}四边向内留 1.5 mm，随商品保存。</p>
    {current && <div className="flat-grid">
      <div className="flat-list">
        <div className="flat-row"><span>面位</span><span>宽 mm</span><span>高 mm</span></div>
        {faces.map(face=>{
          const update=(patch:Partial<FlatFace>)=>change(faces.map(f=>f===face?{...f,...patch}:f));
          return <div key={face.id} className="flat-row" data-current={current===face} onFocus={()=>select(face.id)}>
            <input aria-label="面位名称" maxLength={32} value={face.name} onChange={e=>update({name:e.target.value})}/>
            {(["width","height"] as const).map(axis=><input key={axis} type="number" min={4} max={100000} step={0.01}
              aria-label={face.name+(axis==="width"?"宽度":"高度")} value={face[axis]||""}
              onChange={e=>update({[axis]:Number(e.target.value)})}/>)}
            <button type="button" aria-label={"删除"+face.name} onClick={()=>change(faces.filter(f=>f!==face))}>删除</button>
          </div>;
        })}
      </div>
      <figure>
        <figcaption>{current.name} · {current.width} × {current.height} mm</figcaption>
        {current.width>=4 && current.height>=4 ? <svg viewBox={`0 0 ${current.width} ${current.height}`} role="img" aria-label="整面尺寸与安全留边">
          <rect width="100%" height="100%" stroke="currentColor" strokeWidth="2" fill="white" vectorEffect="non-scaling-stroke"/>
          <rect x="1.5" y="1.5" width={current.width-3} height={current.height-3} fill="#f0fdfa" stroke="#0d9488" strokeDasharray="4 3" vectorEffect="non-scaling-stroke"/>
        </svg> : <p>宽高至少为 4 mm</p>}
        <small>┄┄ 1.5 mm 安全留边</small>
      </figure>
    </div>}
  </fieldset>;
}
