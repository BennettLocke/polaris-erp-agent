import "./product-proof.css";
import {useMemo,useRef,useState,type ReactNode} from "react";
import {Box,Palette,ScanLine,Layers,View,Undo2,Redo2,Save,Sun} from "lucide-react";
import {Button} from "@/components/ui/button";
import {Switch} from "@/components/ui/switch";
import {Dialog,DialogContent,DialogTitle} from "@/components/ui/dialog";
import type {ProductModelAsset,ProductModelConfig} from "@/types";
import {sameBoard} from "./proof-geometry/proof-material.js";
import {ModelViewport} from "./product-model-preview";
import type {Comparison} from "./product-model-compare";
import {Boundary,Edges,startView} from "./workbench-boundary";
import {bounds,clip,defaultCut,faceLabel,layout,type Cut,type Settings,type Pattern} from "./workbench-layout";
import type {Scan} from "./workbench-scene";

const tabs=[["模型",Box],["配色",Palette],["区域",ScanLine],["打样",Layers],["预览",View],["灯光",Sun]] as const;
const patterns=[["off","原模型"],["solid","满版"],["checker","棋盘格"],["grid","毫米网格"],["edge","描边"],["text","文字"]] as const;
type Props={
  model:ProductModelAsset;config:ProductModelConfig;activeColor?:string;comparison:Comparison;children:ReactNode;
  settings:Settings;colorDirty:boolean;busy:boolean;invalid:boolean;title?:string;file?:File;progress?:ReactNode;
  onOpenChange:(open:boolean)=>void;onSave:(settings:Settings|undefined,now:boolean)=>Promise<void>;
  onColor:(key:string)=>void;onPick:(i:number)=>void;
};
type Draft={cuts:Cut[];mode:Settings["mode"];visible:boolean;enabled:boolean};
export default function Workbench({settings:s,model,config,activeColor,comparison,children,progress,title,file,colorDirty,busy,invalid,onOpenChange,onSave,onColor,onPick}:Props){
  const [tab,go]=useState(0),[index,select]=useState(0),[pattern,test]=useState<Pattern>("edge");
  const [scan,inspect]=useState<Scan>(),[view,setView]=useState(startView);
  const [edit,setEdit]=useState<Draft>(),[error,fail]=useState(""),[pick,show]=useState("");
  const [history]=useState(()=>({past:[] as Draft[],future:[] as Draft[],group:""}));
  const saving=useRef(false);
  const faces=scan?.faces??[],face=faces[index];
  const compatible=faces.slice(3).every(f=>sameBoard(faces[2],f));
  const initial=useMemo<Draft>(()=>({
    cuts:(scan?.faces??[]).map((f,i)=>s.layout?.surfaces.find(r=>r.id===f.key)?.cut??defaultCut(f,i?undefined:s.margins)),
    mode:compatible?s.mode:"individual",visible:s.visible!==false,enabled:s.enabled
  }),[s,scan,compatible]);
  const draft=edit??initial,cut=draft.cuts[index];
  const dirty=JSON.stringify(draft)!==JSON.stringify(initial);
  const previewLocked=busy&&tab===1;
  const check=useMemo(()=>{
    if(!face||!cut)return {};
    try{return {mask:clip(face,cut)};}catch(e){return {issue:(e as Error).message};}
  },[face,cut]);
  const {mask,issue}=check;
  function update(fields:Partial<Draft>,group=""){
    if(!group||group!==history.group)history.past=[...history.past.slice(-59),draft];
    history.group=group;history.future=[];setEdit({...draft,...fields});fail("");
  }
  function change(value:Cut,group?:string){
    update({cuts:draft.cuts.map((v,i)=>i===index||i>=2&&index>=2&&draft.mode==="shared"?value:v)},group);
  }
  function travel(back:boolean){
    const [from,to]=back?[history.past,history.future]:[history.future,history.past];
    if(!from.length)return;
    history.group="";to.push(draft);setEdit(from.pop());fail("");
  }
  function shared(){
    const different=draft.cuts.slice(3).some(c=>JSON.stringify(c)!==JSON.stringify(draft.cuts[2]));
    if(different&&!window.confirm("将所有小盒同步为小盒 1 的设计区域？"))return;
    update({mode:"shared",cuts:draft.cuts.map((c,i)=>i>2?draft.cuts[2]:c)});
  }
  async function save(now:boolean){
    if(saving.current||busy)return;
    fail("");saving.current=true;
    try{
      let data:Settings|undefined;
      if(dirty){
        data={...s,visible:draft.visible,enabled:draft.enabled};
        if(faces.length&&(draft.enabled&&!s.enabled||draft.mode!==initial.mode||JSON.stringify(draft.cuts)!==JSON.stringify(initial.cuts))){
          data={...data,mode:draft.mode,boards:faces.map(f=>f.board),margins:[0,0,0,0],layout:layout(faces,draft.cuts,draft.mode)};
        }else if(draft.enabled&&!s.enabled)throw Error("请先识别设计面");
      }
      await onSave(data,now);
    }catch(e){fail((e as Error).message);}finally{saving.current=false;}
  }
  function close(){if(!busy&&(!(dirty||colorDirty)||window.confirm("放弃工作台内未暂存的修改？")))onOpenChange(false);}
  const rows=faces.map((f,i)=><button type="button" key={f.key} aria-pressed={index===i}
    onClick={()=>{select(i);setView({...view,zoom:1,dx:0,dy:0});}}>
    {faceLabel(f.key)}<small>{f.board.join(" × ")}</small></button>);
  const sheets=faces.length>2&&draft.mode==="shared"?3:faces.length;
  const mode=faces.length>2&&<div className="wb-seg">
    <button type="button" disabled={!compatible} aria-pressed={draft.mode==="shared"} onClick={shared}>统一设计</button>
    <button type="button" aria-pressed={draft.mode==="individual"} onClick={()=>update({mode:"individual"})}>独立设计</button>
  </div>;
  const visibility=<div className="wb-row"><strong>小程序展示 3D</strong><Switch aria-label="小程序展示 3D" checked={draft.visible} onCheckedChange={visible=>update({visible})}/></div>;
  return <Dialog open onOpenChange={open=>{if(!open)close();}}>
    <DialogContent className="product-model-preview-dialog wb" aria-describedby={undefined} onInteractOutside={e=>e.preventDefault()}>
      <header className="wb-row">
        <DialogTitle>3D 工作台</DialogTitle><span title={title}>{title||model.file_name}</span>
        <Button variant="ghost" size="icon-sm" title="撤销区域或展示修改" disabled={!history.past.length||busy} onClick={()=>travel(true)}><Undo2/></Button>
        <Button variant="ghost" size="icon-sm" title="重做" disabled={!history.future.length||busy} onClick={()=>travel(false)}><Redo2/></Button>
        <Button variant="outline" size="sm" disabled={busy||invalid||!!issue} onClick={()=>void save(false)}>暂存返回</Button>
        <Button size="sm" disabled={busy||invalid||!!issue} onClick={()=>void save(true)}><Save/>保存商品</Button>
      </header>
      <div className="wb-layout">
        <nav>{tabs.map(([label,Icon],i)=><button type="button" key={label} disabled={previewLocked} aria-pressed={tab===i} onClick={()=>go(i)}><Icon/>{label}</button>)}</nav>
        <ModelViewport model={model} config={config} file={file} digest={model.sha256} activeColor={activeColor}
          comparison={comparison} compare={tab===1} globalEdit={tab===5}
          tools={{inspect,focus:tab===2?face?.key:undefined,viewport:view,key:face?.key,mask,pattern:tab===4?pattern:"off",
            pick:tab!==1||busy?undefined:(i,n)=>{show("材质 #"+i+" · "+n+" 个部件共用");onPick(i);}}}
          overlay={tab===2&&face&&cut&&<Boundary face={face} cut={cut} change={change} mask={mask} view={view} setView={setView}/>}
          extra={<div className="wb-chips">{comparison.colors.map(c=>config.sku_colors[c.key]&&<button type="button" aria-label={c.name} title={c.name} key={c.key}
            disabled={busy} aria-pressed={comparison.selectedKey===c.key} onClick={()=>onColor(c.key)} style={{backgroundColor:config.sku_colors[c.key]}}/>)}</div>}/>
        <aside key={tab}>
          <h3>{["模型信息","材质与配色","设计区域","Illustrator 打样","贴合检查","全局灯光"][tab]}</h3>
          {progress}
          {(issue||error||invalid)&&<div role="alert" className="form-error">{issue||error||"请检查配色参数"}</div>}
          {tab===0&&<>
            <strong>{model.file_name}</strong>
            <span>{(model.byte_size/1048576).toFixed(2)} MB · {model.materials.length} 个材质 · {model.animation_count} 段动画</span>
            <div className="wb-row">模型闭盒尺寸<b>{scan?scan.dimensions.join(" × ")+" mm":"识别中"}</b></div>
            {visibility}
            <div className="wb-row">已配色<b>{Object.keys(config.sku_colors).length} / {comparison.colors.length}</b></div>
            <div className="wb-row">设计面<b>{faces.length} 个 · 小盒 {Math.max(0,faces.length-2)} 个</b></div>
            <div className="wb-row">打样<b>{draft.enabled?"已开启":"未开启"}</b></div>
            <Button variant="outline" onClick={()=>go(1)}><Palette/>检查配色</Button>
            <Button variant="outline" onClick={()=>go(2)} disabled={!face}><ScanLine/>编辑设计区域</Button>
          </>}
          {tab===1&&<>{pick&&<strong role="status">{pick}</strong>}{children}</>}
          {tab!==1&&tab!==5&&scan?.error&&<div className="form-error">{scan.error}</div>}
          {(tab===2||tab===4)&&face&&<>
            <div className="wb-faces">{rows}</div>
            {tab===2&&<>{mode}<Edges key={face.key} face={face} cut={cut} change={change} mask={mask}/>
              <Button onClick={()=>go(4)} disabled={!mask}><View/>检查贴合</Button></>}
            {tab===4&&<><div className="wb-faces">{patterns.map(([key,label])=><button type="button" key={key} aria-pressed={pattern===key} onClick={()=>test(key)}>{label}</button>)}</div>
              {mask&&<span>有效尺寸 {bounds(mask.outline).slice(2).join(" × ")} mm</span>}
              <Button variant="outline" onClick={()=>go(2)}>调整区域</Button></>}
          </>}
          {tab===3&&<>
            <div className="wb-row"><strong>加入网站打样库</strong><Switch aria-label="加入网站打样库" checked={draft.enabled} disabled={!face&&!draft.enabled} onCheckedChange={enabled=>update({enabled})}/></div>
            {mode}<span>{sheets} 张画板 · {faces.length} 个设计面 · 版本 {s.revision}</span>
            {faces.map((f,i)=><div className="wb-row" key={f.key}>{faceLabel(f.key)}<b>{f.board.join(" × ")} mm</b><span>画板 {draft.mode==="shared"&&i>=2?3:i+1}</span></div>)}
            {visibility}
          </>}
          {tab===5&&<><strong>网站模型、小程序与打样库共用</strong><span>全局方案单独生效，不随商品暂存或撤销。</span></>}
        </aside>
      </div>
    </DialogContent>
  </Dialog>;
}
