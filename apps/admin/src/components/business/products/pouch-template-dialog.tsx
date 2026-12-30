import { useEffect, useRef, useState } from "react";
import { Box, Check, CircleCheck, Upload } from "lucide-react";
import { request, requestForm } from "@/api";
import { Badge } from "@/components/ui/badge";
import { DialogContent, DialogFooter, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { Action, Choice } from "./pouch-controls";
import type { PouchRegion } from "./pouch-model";
import type { Paint } from "./pouch-preview";
import { safeWindow } from "./pouch-print";

export const templatesUrl = "/api/making/pouches";
type Parsed = {
  dimensions_mm:number[]; seal_style:string; default_color:string;
  designRegions:PouchRegion[]; material_indices:number[]; linkedMaterialIndices:number[]; sha256:string;
};
export type Template = Parsed & {
  bag_style:string; label:string; enabled:boolean; model_asset_id:number|null;
  url?:string; thumbnail?:string|null; thumbnail_warning?:string; spu_id:number; sort_order:number;
};

const seals:[string,string][] = [["center_seal","中封"],["side_seal","侧封"],["quad_seal","四边封"]];
const faces:Record<string,string> = {front:"正面",backLeft:"背左",backRight:"背右",left:"左侧",right:"右侧"};

export async function regenerate(row:Template) {
  if(!row.url || !row.model_asset_id)throw Error("请先绑定 GLB");
  const form=new FormData();
  const {appendThumbnail}=await import("./pouch-preview");
  await appendThumbnail(form,row.url,row.default_color,row.linkedMaterialIndices??row.material_indices,row.sha256);
  form.set("expected_asset_id",String(row.model_asset_id));
  return requestForm<Template>(templatesUrl+"/"+row.bag_style+"/thumbnail",form);
}

function ModelView({source,color,slots}:{source:File|string;color:string;slots:number[]}) {
  const host=useRef<HTMLDivElement>(null);
  const [paint,setPaint]=useState<Paint>();
  const [error,setError]=useState("");
  useEffect(()=>{
    const controller=new AbortController();
    const url=typeof source==="string" ? source : URL.createObjectURL(source);
    const element=host.current!;
    setError("");
    setPaint(undefined);
    import("./pouch-preview").then(m=>m.preview(element,{url,schemaVersion:3},controller.signal,slots))
      .then(fn=>{if(!controller.signal.aborted)setPaint(()=>fn);})
      .catch(e=>{if(!controller.signal.aborted)setError(e.message);});
    return ()=>{
      controller.abort();
      if(typeof source!=="string")URL.revokeObjectURL(url);
    };
  },[source,slots]);
  useEffect(()=>{paint?.(color,{},false);},[paint,color]);
  return <>
    <div ref={host} className="pp-template-canvas"/>
    {error ? <span role="alert">{error}</span> : <small>{paint ? "拖动旋转 · 滚轮缩放" : "正在加载 3D 模型…"}</small>}
  </>;
}

export function TemplateDialog({initial,close,saved}:{
  initial?:Template; close:()=>void; saved:(warning:string)=>Promise<void>
}) {
  const input=useRef<HTMLInputElement>(null);
  const [file,setFile]=useState<File>();
  const [parsed,setParsed]=useState<Parsed|undefined>(initial?.model_asset_id ? initial : undefined);
  const [label,setLabel]=useState(initial?.label ?? "");
  const [enabled,setEnabled]=useState(initial?.enabled ?? true);
  const [seal,setSeal]=useState(initial?.seal_style ?? "center_seal");
  const [dims,setDims]=useState(initial?.dimensions_mm ?? [0,0,0]);
  const [color,setColor]=useState(initial?.default_color ?? "");
  const [error,setError]=useState("");
  const [busy,setBusy]=useState(false);
  const source=file ?? initial?.url;
  const custom=!seals.some(([id])=>id===seal);
  const mismatch=parsed && (seal!==parsed.seal_style || dims.some((d,i)=>d!==parsed.dimensions_mm[i]));

  async function inspect(glb:File) {
    setError("");setBusy(true);
    try {
      if(glb.size>50*1024*1024 || !glb.name.toLowerCase().endsWith(".glb")) throw Error("请选择 50 MB 以内的 GLB 文件");
      const form=new FormData();
      form.set("model",glb);
      const result=await requestForm<Parsed>(templatesUrl+"/inspect",form);
      setParsed(result);setFile(glb);
      setDims(result.dimensions_mm);setSeal(result.seal_style);setColor(result.default_color);
      if(!label.trim())setLabel(glb.name.replace(/\.glb$/i,"").slice(0,32));
    } catch(e) {setError((e as Error).message);}
    finally {setBusy(false);}
  }

  async function submit() {
    if(!parsed)return;
    setBusy(true);setError("");
    const path=templatesUrl+(initial ? "/"+initial.bag_style : "");
    const body=JSON.stringify({label,seal_style:seal,dimensions_mm:dims,enabled,default_color:color,
      expected_asset_id:initial?.model_asset_id});
    try {
      let warning="";
      const fallback="模板已保存，缩略图更新失败，请在列表中补图";
      if(file) {
        const form=new FormData();
        form.set("model",file);form.set("template",body);
        try {
          const {appendThumbnail}=await import("./pouch-preview");
          await appendThumbnail(form,file,color,parsed.linkedMaterialIndices??parsed.material_indices,parsed.sha256);
        } catch {warning=fallback;}
        const result=await requestForm<Template>(path,form);
        warning=result.thumbnail_warning || warning;
      } else {
        const row=await request<Template>(path,{method:"POST",body});
        if(color.toLowerCase()!==initial?.default_color.toLowerCase()){
          try {await regenerate(row);} catch {warning=fallback;}
        }
      }
      await saved(warning);
      close();
    } catch(e) {setError((e as Error).message);}
    finally {setBusy(false);}
  }

  return <DialogContent className="pp-template-dialog" aria-describedby={undefined} showCloseButton={!busy}>
    <DialogTitle>{initial ? "编辑" : "新增"}泡袋模板</DialogTitle>
    <div className="pp-template-grid">
      <fieldset disabled={busy}>
        <label>模板名称<Input value={label} maxLength={32} placeholder="例如 16CM 四边封" onChange={e=>setLabel(e.target.value)}/></label>
        <div className="pp-template-pair">
          <div>封口类型<Choice label="封口类型" value={custom ? "custom" : seal} items={[...seals,["custom","自定义"]]}
            change={v=>setSeal(v==="custom"?"":v)}/></div>
          {custom && <label>封口代码<Input maxLength={64} value={seal} placeholder="与 GLB 一致" onChange={e=>setSeal(e.target.value)}/></label>}
          {color && <label>默认膜色<div className="pp-template-color"><Input type="color" value={color}
            onChange={e=>setColor(e.target.value.toUpperCase())}/>{color}</div></label>}
        </div>
        <div className="pp-template-pair">{["宽","侧","高"].map((name,i)=>
          <label key={name}>{name}（mm）<Input type="number" min={1} step="any" value={dims[i] || ""}
            onChange={e=>setDims(dims.map((v,k)=>k===i ? e.target.valueAsNumber : v))}/></label>)}</div>
        <input type="file" hidden ref={input} accept=".glb" onChange={e=>{
          const glb=e.target.files?.[0];e.target.value="";
          if(glb)void inspect(glb);
        }}/>
        <div className="pp-template-upload">
          <Action variant="outline" onClick={()=>input.current?.click()}><Upload/>{parsed ? "重新上传" : "上传标准版 GLB"}</Action>
          <small>{file?.name ?? (initial?.model_asset_id ? "GLB #"+initial.model_asset_id : "V3 标准版 · 最大 50 MB")}</small>
        </div>
        {parsed && <>
          <div className="pp-template-status"><CircleCheck size={16}/>五面校验通过
            <Badge variant="secondary">外膜材质槽 {parsed.material_indices.join(" · ")}</Badge></div>
          <table><thead><tr><th>设计区</th><th>尺寸（mm）</th><th>安全区（mm）</th><th>材质槽</th></tr></thead>
            <tbody>{parsed.designRegions.map(r=>{
              const safe=safeWindow(r);
              const margins=r.sealMarginsMm ?? {};
              return <tr key={r.id}><td>{faces[r.id]}</td><td>{r.widthMm} × {r.heightMm}</td>
                <td title={`上 ${margins.top??0} 下 ${margins.bottom??0} 左 ${margins.left??0} 右 ${margins.right??0} 背封 ${margins.backSeam??0} mm`}>
                  {+safe.width.toFixed(3)} × {+safe.height.toFixed(3)}</td><td>{r.materialIndex}</td></tr>;
            })}</tbody>
          </table>
        </>}
      </fieldset>
      <div className="pp-template-preview">
        <span><Box size={16}/>3D 预览</span>
        {source && parsed ? <ModelView source={source} color={color} slots={parsed.linkedMaterialIndices??parsed.material_indices}/> : <small>上传后自动解析五面尺寸并预览</small>}
        {parsed && <div className="pp-thumb-note">
          {!file && initial?.thumbnail && initial.default_color===color && <img src={initial.thumbnail} alt="当前缩略图"/>}
          <small>512 × 512 缩略图 · 换模或换色后自动生成</small>
        </div>}
      </div>
    </div>
    {(error || mismatch) && <div role="alert">{error || "尺寸或封口类型与 GLB 不一致，请核对或重新上传。"}</div>}
    <DialogFooter>
      <label><Switch checked={enabled} disabled={busy} onCheckedChange={setEnabled}/>启用模板</label>
      <Action variant="outline" disabled={busy} onClick={close}>取消</Action>
      <Action disabled={busy || !label.trim() || !parsed || mismatch} onClick={submit}><Check/>{busy?"处理中…":"保存模板"}</Action>
    </DialogFooter>
  </DialogContent>;
}
