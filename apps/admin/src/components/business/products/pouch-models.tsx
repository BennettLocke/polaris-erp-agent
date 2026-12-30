import { useEffect, useState } from "react";
import { ArrowDown, ArrowUp, Box, ImagePlus, Pencil, Plus, RefreshCw } from "lucide-react";
import { request } from "@/api";
import { Switch } from "@/components/ui/switch";
import { Badge } from "@/components/ui/badge";
import { regenerate, TemplateDialog, templatesUrl, type Template } from "./pouch-template-dialog";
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

export function PouchModels({models, available, toggle, refresh, busy, dirty}:{
  models:Record<string,ServiceModel>; available:string[]; toggle:(s:string,checked:boolean)=>void;
  refresh:()=>Promise<void>; busy:(v:boolean)=>void; dirty:boolean
}) {
  const [preview,setPreview]=useState<Standard>();
  const [editing,setEditing]=useState<Template|null>();
  const [rows,setRows]=useState<Template[]>([]);
  const [error,setError]=useState("");
  const [notice,setNotice]=useState("");
  const missing=rows.filter(row=>row.model_asset_id && !row.thumbnail);
  async function generate(targets:Template[]) {
    busy(true);
    setError("");
    const failed:string[]=[];
    try {
      for(const [i,row] of targets.entries()){
        setNotice(`正在生成 ${i+1}/${targets.length} · ${row.label}`);
        try {
          const saved=await regenerate(row);
          setRows(prev=>prev.map(r=>r.bag_style===row.bag_style ? saved : r));
        } catch {failed.push(row.label);}
      }
      setNotice(`已生成 ${targets.length-failed.length}/${targets.length} 张缩略图`);
      if(failed.length)setError("生成失败，请重试 · "+failed.join("、"));
      await reload();
    } catch(e) {setError((e as Error).message);}
    finally {busy(false);}
  }
  useEffect(()=>{
    const controller=new AbortController();
    request<Template[]>(templatesUrl,{signal:controller.signal}).then(setRows)
      .catch(e=>{if(!controller.signal.aborted)setError(e.message);});
    return ()=>controller.abort();
  },[]);
  async function reload() {
    setRows(await request<Template[]>(templatesUrl));
    await refresh();
  }
  async function update(key:string,body:object) {
    busy(true);setError("");
    try {
      await request(templatesUrl+"/"+key,{method:"POST",body:JSON.stringify(body)});
      await reload();
    } catch(e) {setError((e as Error).message);}
    finally {busy(false);}
  }
  function move(from:number,to:number) {
    const styles=rows.map(r=>r.bag_style);
    [styles[from],styles[to]]=[styles[to],styles[from]];
    void update("sort",{styles});
  }
  const legacy=Object.entries(styleLabels(models)).filter(([key])=>!rows.some(r=>r.bag_style===key && r.model_asset_id));
  return <>
    <div className="pp-template-bar">
      <small>{dirty ? "请先保存当前工艺配置，再修改模板" : "模板变更立即生效，停用后历史订单仍可查看"}</small>
      <div className="pp-row">
        <Action variant="outline" disabled={dirty || !missing.length} onClick={()=>generate(missing)}>
          <ImagePlus/>一键补齐缩略图{missing.length ? " ("+missing.length+")" : ""}
        </Action>
        <Action variant="outline" disabled={dirty} onClick={()=>setEditing(null)}><Plus/>新增泡袋模板</Action>
      </div>
    </div>
    {notice && <p role="status">{notice}</p>}
    {error && <p role="alert">{error}</p>}
    <div className="pp-models">
      {rows.map((row,i)=>{
        const key=row.bag_style;
        const model=models[key];
        return <div className="pp-model-row" key={key}>
          <div className="pp-row">
            <Action size="icon-sm" variant="ghost" aria-label={"上移"+row.label} disabled={dirty || !i} onClick={()=>move(i,i-1)}><ArrowUp/></Action>
            <Action size="icon-sm" variant="ghost" aria-label={"下移"+row.label} disabled={dirty || i===rows.length-1} onClick={()=>move(i,i+1)}><ArrowDown/></Action>
          </div>
          {row.thumbnail ? <img src={row.thumbnail} alt={row.label+"缩略图"}/> :
            <span className="pp-thumb-empty" aria-label="暂无缩略图"><Box size={18}/></span>}
          <div><strong>{row.label}</strong><br/><small>{row.dimensions_mm.join(" × ")} mm</small></div>
          {row.model_asset_id ? <a href={row.url} target="_blank" rel="noreferrer">
            <i style={{backgroundColor:row.default_color}}/>五面 · GLB #{row.model_asset_id}</a> : <small>待绑定 GLB</small>}
          <div className="pp-row">
            <Badge variant={row.enabled?"secondary":"outline"}>{row.enabled?"已启用":"已停用"}</Badge>
            <Switch checked={row.enabled} aria-label={"启用"+row.label} disabled={dirty || !row.model_asset_id}
              onCheckedChange={enabled=>update(key,{enabled})}/>
          </div>
          <div className="pp-row">
            {!!row.model_asset_id && <Action variant="ghost" disabled={dirty} onClick={()=>generate([row])}>
              <RefreshCw/>{row.thumbnail?"重新生成":"生成缩略图"}</Action>}
            {model?.dimensions_mm && <Action variant="ghost" onClick={()=>setPreview(model)}><Box/>3D 预览</Action>}
            <Action variant="outline" disabled={dirty} onClick={()=>setEditing(row)}><Pencil/>编辑</Action>
          </div>
        </div>;
      })}
    </div>
    {!!rows.length && !!legacy.length && <div className="pp-row">
      <small>历史袋型</small>
      {legacy.map(([key,label])=><label key={key}><Checkbox checked={available.includes(key)}
        onCheckedChange={v=>toggle(key,v===true)}/>{label}</label>)}
    </div>}
    <Dialog open={editing!==undefined} onOpenChange={open=>{if(!open)setEditing(undefined);}}>
      {editing!==undefined && <TemplateDialog initial={editing ?? undefined} close={()=>setEditing(undefined)} saved={async warning=>{setNotice(warning);setError("");await reload();}}/>}
    </Dialog>
    <Dialog open={!!preview} onOpenChange={open=>{if(!open)setPreview(undefined);}}>
      {preview && <Preview model={preview}/>}
    </Dialog>
  </>;
}
