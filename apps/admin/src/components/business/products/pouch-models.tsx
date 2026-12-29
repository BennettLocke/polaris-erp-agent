import { useRef, useState } from "react";
import { Box, Replace } from "lucide-react";
import { requestForm } from "@/api";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent,
  AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import type { ProductModelAsset, ProductModelConfig } from "@/types";
import { Action } from "./pouch-controls";
import { PouchEditor } from "./pouch-editor";
import { styleLabels } from "./pouch-print";

type Standard = ProductModelAsset & {
  dimensions_mm:number[]; default_color:string; auto_config:ProductModelConfig;
  style_code:string; seal_style:string; label:string; asset_id:number;
};
export type ServiceModel = Standard | {
  asset_id:number; label:string; seal_style:string; dimensions_mm?:never;
};

function Preview({model}:{model:Standard}) {
  const [config, setConfig] = useState<ProductModelConfig|null>(model.auto_config);
  return <DialogContent className="pp-model-dialog" aria-describedby={undefined}>
    <DialogTitle>{model.label} · 3D 预览</DialogTitle>
    <small>{model.dimensions_mm.join(" × ")} mm　·　V3 标准版　·　五面独立 UV0</small>
    <PouchEditor servicePreview model={model} config={config} disabled={false}
      colors={[{key:model.auto_config.default_sku_key!, name:"标准色"}]}
      busy={()=>{}} change={(_,next)=>setConfig(next)}/>
  </DialogContent>;
}

export function PouchModels({models, available, toggle, refresh, busy}:{
  models:Record<string,ServiceModel>; available:string[]; toggle:(s:string,checked:boolean)=>void;
  refresh:()=>Promise<void>; busy:(v:boolean)=>void
}) {
  const [preview, setPreview]=useState<Standard>();
  const [target, setTarget]=useState<Standard>();
  const [choice, setChoice]=useState<File>();
  const [status, setStatus]=useState("");
  const file=useRef<HTMLInputElement>(null);
  async function replace(model:Standard, glb:File) {
    if (glb.size>50*1024*1024 || !glb.name.toLowerCase().endsWith(".glb")) {
      setStatus("请选择 50 MB 以内的 GLB 文件");return;
    }
    const form=new FormData();
    form.set("model",glb);
    form.set("expected_asset_id",String(model.asset_id));
    busy(true);setStatus("正在校验并替换模型…");
    try {
      await requestForm("/api/making/pouches/"+model.style_code+"/model",form);
      await refresh();
      setStatus(model.label+"已更新");
    } catch(e) {setStatus((e as Error).message);}
    finally {busy(false);}
  }
  return <>
    <input hidden ref={file} type="file" accept=".glb" onChange={e=>{
      const glb=e.target.files?.[0];e.target.value="";
      setChoice(glb);
    }}/>
    <AlertDialog open={!!choice} onOpenChange={open=>{if(!open)setChoice(undefined);}}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>替换{target?.label}模型</AlertDialogTitle>
          <AlertDialogDescription className="pp-replace-description">
            {choice?.name} 通过规格和五面校验后立即生效。已发布的设计保留原模型。
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel className="whitespace-nowrap shrink-0">取消</AlertDialogCancel>
          <AlertDialogAction className="whitespace-nowrap shrink-0" onClick={()=>{
            if(target && choice)void replace(target,choice);
          }}>确认替换</AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
    {status && <p role="status">{status}</p>}
    <div className="pp-models">
      {Object.entries(styleLabels(models)).map(([key,label])=>{
        const model=models[key];
        return <div className="pp-model-row" key={key}>
          <label><Checkbox checked={available.includes(key)} onCheckedChange={v=>toggle(key,v===true)}/>{label}</label>
          {model?.dimensions_mm ? <>
            <span>{model.dimensions_mm.join(" × ")} mm</span>
            <small>{key===model.seal_style ? "兼容旧键 "+key : "独立袋型"}</small>
            <a href={model.url} target="_blank" rel="noreferrer" title={model.file_name}>
              <i style={{backgroundColor:model.default_color}}/>GLB #{model.asset_id}</a>
            <div className="pp-row">
              <Action variant="outline" onClick={()=>setPreview(model)}><Box/>3D 预览</Action>
              <Action variant="ghost" onClick={()=>{setTarget(model);file.current?.click();}}><Replace/>替换</Action>
            </div>
          </> : <small>{model ? "历史模型 #"+model.asset_id : "待挂载模型"}</small>}
        </div>;
      })}
    </div>
    <Dialog open={!!preview} onOpenChange={open=>{if(!open)setPreview(undefined);}}>
      {preview && <Preview model={preview}/>}
    </Dialog>
  </>;
}
