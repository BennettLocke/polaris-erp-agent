import "./product-proof.css";
import {BagPanel,defaultBag} from "./carry-bag/panel";
import {bagDimensions,type BagSettings} from "./carry-bag/paper-bag.js";
import {useMemo,useRef,useState,type ReactNode} from "react";
import {Box,Palette,ScanLine,Layers,View,Undo2,Redo2,Save,Sun,Plus,Trash2,MousePointer2,ArrowUp,ArrowDown,RotateCw,X,ShoppingBag} from "lucide-react";
import {Badge} from "@/components/ui/badge";
import {Button} from "@/components/ui/button";
import {Switch} from "@/components/ui/switch";
import {Dialog,DialogContent,DialogTitle} from "@/components/ui/dialog";
import type {ProductModelAsset,ProductModelConfig} from "@/types";
import {sameBoard} from "./proof-geometry/proof-material.js";
import {ModelViewport} from "./product-model-preview";
import type {Comparison} from "./product-model-compare";
import {Boundary,Edges,startView} from "./workbench-boundary";
import {bounds,clip,faceInset,boxCut,defaultCut,initialCut,layout,matchesSheet,type Face,type Cut,type Settings,type Pattern} from "./workbench-layout";
import type {Scan} from "./workbench-scene";
import type {Changes} from "./workbench-save";

const tabs=[["模型",Box],["配色",Palette],["区域",ScanLine],["打样",Layers],["预览",View],["灯光",Sun],["提袋",ShoppingBag]] as const;
const patterns=[["off","原模型"],["solid","满版"],["checker","棋盘格"],["grid","毫米网格"],["edge","描边"],["text","文字"]] as const;
type Props={
  model:ProductModelAsset;config:ProductModelConfig;activeColor?:string;comparison:Comparison;children:ReactNode;
  uploading:boolean;calibrating:boolean;settings:Settings;colorDirty:boolean;busy:boolean;invalid:boolean;title?:string;file?:File;progress?:ReactNode;
  onOpenChange:(open:boolean)=>void;onSave:(settings:Settings|undefined,now:boolean)=>Promise<void>;
  onPersist?:(patch:Changes,colors:boolean)=>Promise<void>;
  onColor:(key:string)=>void;onPick:(i:number)=>void;
};
type Draft={faces:Face[];links:string[];cuts:Cut[];mode:Settings["mode"];visible:boolean;enabled:boolean;bag:BagSettings};
const groupLabels={exterior:"外观",interior:"内面",insert:"内盒",pouch:"泡袋"};
const actions=["保存展示设置","保存配色","保存设计区域","保存打样设置","","","保存提袋设置"];
export default function Workbench({uploading,calibrating,settings,model,config,activeColor,comparison,children,progress,title,file,colorDirty,busy,invalid,onOpenChange,onSave,onPersist,onColor,onPick}:Props){
  // Keep the original scan mounted, even when a save returns a new template.
  const [s]=useState(settings);
  const [saved,setSaved]=useState<Draft>();
  const [pending,setPending]=useState(false);
  const [typing,setTyping]=useState(false);
  const [notice,notify]=useState("");
  const [tab,go]=useState(0),[selected,select]=useState(0),[pattern,test]=useState<Pattern>("edge");
  const [scan,inspect]=useState<Scan>(),[view,setView]=useState(startView);
  const [bagView,setBagView]=useState<BagSettings["view"]>("both"),[cover,setCover]=useState("#af0007");
  const [edit,setEdit]=useState<Draft>(),[error,fail]=useState(""),[pick,show]=useState("");
  const [history]=useState(()=>({past:[] as Draft[],future:[] as Draft[],group:""}));
  const saving=useRef(false);
  const [adding,add]=useState("");
  const faces=edit?.faces??scan?.faces??[],index=Math.min(selected,Math.max(0,faces.length-1)),face=faces[index];
  const compatible=useMemo(()=>!scan||scan.faces.slice(3).every(f=>sameBoard(scan.faces[2],f)),[scan]);
  const initial=useMemo<Draft>(()=>({
    bag:s.bag?{...s.bag,view:"both"}:defaultBag(scan?.box),
    faces:scan?.faces??[],
    links:(scan?.faces??[]).map((f,i)=>s.layout?.placements.find(p=>p.face===f.key)?.sheet??(s.mode==="shared"&&compatible&&i>=2?"inner1":f.key)),
    cuts:(scan?.faces??[]).map((f,i)=>initialCut(f,s,i)),
    mode:!scan?.faces.length||scan.error||s.mode==="mapped"?"mapped":compatible?s.mode:"individual",visible:s.visible!==false,enabled:s.enabled
  }),[s,scan,compatible]);
  const draft=edit??initial,cut=draft.cuts[index];
  const bag=useMemo(()=>({...draft.bag,view:bagView}),[draft.bag,bagView]);
  function setBag(next:BagSettings){
    setBagView(next.view);
    if(next.view!==bagView)return;
    update({bag:{...next,view:"both"}});
  }
  const base=saved??initial;
  const changed=(key:keyof Draft)=>draft[key]!==base[key]&&JSON.stringify(draft[key])!==JSON.stringify(base[key]);
  const mappingChanged=changed("faces")||changed("mode")||changed("links");
  const layoutChanged=mappingChanged||changed("cuts");
  const changes=[changed("visible"),colorDirty,layoutChanged,changed("enabled")||mappingChanged,false,false,changed("bag")];
  const dirty=typing||changes.some(Boolean);
  const firstBag=tab===6&&!settings.bag&&!!scan?.box;
  const firstArea=tab===2&&!settings.layout&&faces.length>0;
  const previewLocked=busy||pending;
  const saveLocked=previewLocked||uploading||calibrating;
  const check=useMemo(()=>{
    if(!face||!cut)return {};
    try{return {mask:clip(face,cut)};}catch(e){return {issue:(e as Error).message};}
  },[face,cut]);
  const {mask,issue}=check;
  const mapped=draft.mode==="mapped";
  const links=mapped?draft.links:faces.map((f,i)=>i>=2&&draft.mode==="shared"?"inner1":f.key);
  const own=faces.filter((f,i)=>links[i]===f.key);
  const masks=useMemo(()=>tab===3&&mapped?faces.map((f,i)=>{
    try{return clip(f,draft.cuts[i]);}catch{return undefined;}
  }):[],[faces,draft.cuts,tab,mapped]);
  function compatibleWith(i:number,j:number){
    const a=masks[i],b=masks[j];
    return !!a&&!!b&&matchesSheet(faces[i],a,faces[j],b);
  }
  function update(fields:Partial<Draft>,group=""){
    notify("");
    if(!group||group!==history.group)history.past=[...history.past.slice(-59),draft];
    history.group=group;history.future=[];setEdit({...draft,...fields});fail("");
  }
  function change(value:Cut,group?:string){
    update({cuts:draft.cuts.map((v,i)=>links[i]===links[index]?value:v)},group);
  }
  function travel(back:boolean){
    notify("");
    const [from,to]=back?[history.past,history.future]:[history.future,history.past];
    if(!from.length)return;
    history.group="";to.push(draft);setEdit(from.pop());fail("");add("");select(0);
  }
  function shared(){
    const different=draft.cuts.slice(3).some(c=>JSON.stringify(c)!==JSON.stringify(draft.cuts[2]));
    if(different&&!window.confirm("将所有小盒同步为小盒 1 的设计区域？"))return;
    update({mode:"shared",cuts:draft.cuts.map((c,i)=>i>2?draft.cuts[2]:c)});
  }
  function choose(f?:Face,why?:string){
    if(!f)return fail(why||"未识别到平面");
    if(faces.length>=24)return fail("最多支持 24 个设计面");
    let n=1;
    while(faces.some(v=>v.key==="panel"+n))n++;
    const key="panel"+n;
    const label=adding==="自定义"?"设计面 "+n:faces.some(v=>v.label===adding)?adding+" "+n:adding;
    update({faces:[...faces,{...f,key,label}],cuts:[...draft.cuts,defaultCut(f)],mode:"mapped",links:[...links,key]});
    select(faces.length);add("");setView(startView);go(2);
  }
  function move(i:number,offset:number|null){
    if(offset===null&&!window.confirm("移除「"+faces[i].label+"」及其边界？"))return;
    const order=faces.map((_,j)=>j);
    order.splice(i,1);
    if(offset!==null)order.splice(i+offset,0,i);
    const next=order.map(j=>faces[j]);
    update({faces:next,cuts:order.map(j=>draft.cuts[j]),
      links:order.map(j=>faces[order.find(k=>links[k]===links[j])!].key)});
    select(Math.max(0,Math.min(next.length-1,i+(offset||0))));
  }
  function mapSheet(i:number,key:string){
    const owner=links[i]===faces[i].key;
    update({links:links.map((v,j)=>j===i||owner&&v===links[i]?key:v)});
  }
  function rename(i:number,fields:Partial<Face>){
    update({faces:faces.map((f,k)=>i===k?{...f,...fields}:f)},fields.label!==undefined?"name"+i:"");
  }
  function rotate(i:number){
    if(!scan?.turn)return;
    if(JSON.stringify(defaultCut(faces[i]))!==JSON.stringify(draft.cuts[i])&&!window.confirm("旋转会重置该面的边界，继续？"))return;
    try{
      const next=scan.turn(faces[i]);
      update({faces:faces.map((f,k)=>i===k?next:f),cuts:draft.cuts.map((c,k)=>i===k?defaultCut(next):c)});
      select(i);go(2);setView(startView);
    }catch(e){fail((e as Error).message);}
  }
  async function save(scope:"all"|"section"|"stage"){
    if(saving.current||saveLocked)return;
    fail("");notify("");saving.current=true;setPending(true);
    try{
      const all=scope!=="section";
      const include=(i:number)=>all||tab===i;
      if(scan?.error && (scan.faces.length||s.layout) &&
        (include(2)&&(layoutChanged||firstArea)||include(3)&&(mappingChanged||draft.enabled&&!base.enabled)))
        throw Error("请先修复未通过的设计面，已保存的画板不会被覆盖");
      const colors=include(1)&&colorDirty;
      if(colors&&invalid)throw Error("请检查配色参数");
      const patch:Changes={},next={...base};
      if(include(0)&&changes[0])patch.visible=next.visible=draft.visible;
      if(include(3)&&draft.enabled!==base.enabled)patch.enabled=next.enabled=draft.enabled;
      if(include(6)&&(changes[6]||firstBag)){
        if(!scan?.box)throw Error("无法识别闭盒尺寸");
        const {extra,strap,finish,margins,body}=bag;
        const dimensions=bagDimensions(scan.box,extra);
        const [top,right,bottom,left]=margins;
        if(+(dimensions.width-left-right).toFixed(8)<1 || +(dimensions.height-top-bottom).toFixed(8)<1)
          throw Error("请减少提袋留白，至少保留 1 mm 设计区域");
        patch.bag={version:1,dimensions,extra,strap,finish,margins,
          ...(finish.mode==="custom"?{body:body??cover}:{})};
        next.bag=draft.bag;
      }
      // Mapping and cuts form one consistent layout. Never implicitly enable publishing.
      if((include(2)&&(layoutChanged||firstArea)) || (include(3)&&mappingChanged) || (patch.enabled&&!settings.layout)){
        if(!faces.length)throw Error("请先选择设计面");
        Object.assign(patch,{mode:draft.mode,boards:faces.map(f=>f.board),margins:[0,0,0,0],layout:layout(faces,draft.cuts,draft.mode,links)});
        Object.assign(next,{mode:draft.mode,faces,links:draft.links,cuts:draft.cuts});
      }
      if(!onPersist){
        await onSave(Object.keys(patch).length?{...settings,...patch}:undefined,scope==="all");
        return;
      }
      if(!Object.keys(patch).length&&!colors)return;
      await onPersist(patch,colors);
      notify(all?"全部已保存":tabs[tab][0]+"已保存");
      if(Object.keys(patch).length){
        setSaved(next);history.past=[];history.future=[];history.group="";
      }
    }catch(e){fail((e as Error).message);}finally{saving.current=false;setPending(false);}
  }
  function close(){if(!busy&&!uploading&&!saving.current&&(!dirty||window.confirm("放弃工作台内尚未保存的修改？")))onOpenChange(false);}
  const rows=faces.map((f,i)=><button type="button" key={f.key} aria-pressed={index===i}
    onClick={()=>{select(i);setView({...view,zoom:1,dx:0,dy:0});}}>
    {f.label}<small>{f.board.join(" × ")}</small></button>);
  const sheets=new Set(links.filter((_,i)=>faces[i].contract?.enabled!==false)).size;
  const mode=!mapped&&faces.length>2&&<div className="wb-seg">
    <button type="button" disabled={!compatible} aria-pressed={draft.mode==="shared"} onClick={shared}>统一设计</button>
    <button type="button" aria-pressed={draft.mode==="individual"} onClick={()=>update({mode:"individual"})}>独立设计</button>
  </div>;
  const visibility=<div className="wb-row"><strong>小程序展示 3D</strong><Switch aria-label="小程序展示 3D" checked={draft.visible} disabled={!scan||busy} onCheckedChange={visible=>update({visible})}/></div>;
  return <Dialog open onOpenChange={open=>{if(!open)close();}}>
    <DialogContent className="product-model-preview-dialog wb" aria-describedby={undefined} onInteractOutside={e=>e.preventDefault()}>
      <header className="wb-row">
        <DialogTitle>3D 工作台</DialogTitle><span title={title}>{title||model.file_name}</span>
        <small role="status" className="wb-status" data-staged={!onPersist} data-dirty={dirty}>{pending?"保存中…":!onPersist?"待绑定":dirty?"有未保存修改":notice||"已保存"}</small>
        <Button type="button" variant="ghost" size="icon-sm" title="撤销工作台修改" disabled={!history.past.length||previewLocked} onClick={()=>travel(true)}><Undo2/></Button>
        <Button type="button" variant="ghost" size="icon-sm" title="重做" disabled={!history.future.length||previewLocked} onClick={()=>travel(false)}><Redo2/></Button>
        {!onPersist&&<Button type="button" variant="outline" size="sm" disabled={saveLocked||invalid} onClick={()=>void save("stage")}>暂存返回</Button>}
        <Button type="button" size="sm" disabled={saveLocked||!!onPersist&&!dirty&&!firstBag&&!firstArea} onClick={()=>void save("all")}><Save/>{onPersist?"全部保存":"保存商品并绑定"}</Button>
      </header>
      <div className="wb-layout" inert={pending}>
        <nav>{tabs.map(([label,Icon],i)=><button type="button" key={label} data-dirty={changes[i]} disabled={previewLocked} aria-pressed={tab===i} onClick={()=>{go(i);add("");fail("");}}><Icon/>{label}</button>)}</nav>
        <ModelViewport model={model} config={config} file={file} digest={model.sha256} activeColor={activeColor}
          comparison={{...comparison,visible:tab===1}} compare={tab===1} globalEdit={tab===5}
          tools={{inspect,calibrating:tab===1,layout:s.layout,choose:tab===3&&adding&&!busy?choose:undefined,occupied:faces.map(f=>f.sourceKey),open:typeof face?.pose==="number"?face.pose:face?.pose==="open",
            followPose:tab===3&&!!face?.contract,bag:tab===6?bag:undefined,onCoverColor:setCover,
            focus:tab===2?face?.sourceKey:undefined,viewport:view,key:face?.sourceKey,mask,pattern:tab===4?pattern:"off",
            pick:tab!==1||busy||calibrating?undefined:(i,n)=>{show("材质 #"+i+" · "+n+" 个部件共用");onPick(i);}}}
          overlay={tab===2&&face&&cut&&<Boundary face={face} cut={cut} change={change} mask={mask} view={view} setView={setView}/>}
          extra={<div className="wb-chips">{comparison.colors.map(c=>config.sku_colors[c.key]&&<button type="button" aria-label={c.name} title={c.name} key={c.key}
            disabled={busy} aria-pressed={comparison.selectedKey===c.key} onClick={()=>onColor(c.key)} style={{backgroundColor:config.sku_colors[c.key]}}/>)}</div>}/>
        <aside key={tab} onChange={e=>{
          notify("");fail("");
          // Numeric fields commit on blur. The very first click must be able to focus Save.
          if(e.target instanceof HTMLInputElement && e.target.closest(".wb-bag-slider,.wb-fields") && e.target.type==="number")setTyping(true);
        }} onBlurCapture={()=>setTyping(false)}>
          <div className="wb-actions">
            <div className="wb-row">
              <h3>{["模型信息","材质与配色","设计区域","设计打样","贴合检查","全局灯光","提袋设计"][tab]}</h3>
              {onPersist&&actions[tab]&&<Button type="button" size="sm" disabled={saveLocked||(!typing&&!changes[tab]&&!firstBag&&!firstArea)}
                onClick={()=>void save("section")}><Save/>{actions[tab]}</Button>}
            </div>
            {!onPersist&&<small>新模型须先随商品保存，绑定后可分项保存。</small>}
            {notice&&dirty&&<small className="wb-status" role="status">{notice}，其他修改已保留</small>}
            {(tab===2||tab===3)&&mappingChanged&&<small>画板映射与设计区域将一起保存。</small>}
            {(error||(tab===2&&issue)||(tab===1&&invalid))&&<div role="alert" className="form-error">{error||issue||"请检查配色参数"}</div>}
          </div>
          {tab===6&&<BagPanel scan={scan} cover={cover} value={bag} change={setBag}/>}
          {progress}
          {(uploading||calibrating)&&<small role="status">{scan?"设计面 "+scan.faces.length+" · "+(scan.box?"提袋就绪":"请核对尺寸"):"正在识别设计区域"} · 配色 {Object.keys(config.sku_colors).length} / {comparison.colors.length}</small>}
          {tab===0&&<>
            <strong>{model.file_name}</strong>
            <span>{(model.byte_size/1048576).toFixed(2)} MB · {model.materials.length} 个材质 · {model.animation_count} 段动画</span>
            {(model.schemaVersion===3||model.schemaVersion===4) && <>
              <div className="wb-row"><Badge variant="secondary">V{model.schemaVersion} 自动识别</Badge>
                <span>外纸 {model.auto_material_indices?.join("、")} · 内衬 {model.auto_lining_indices?.join("、")||"无"}</span>
              </div>
              {model.size_mm && <div className="wb-row">标称尺寸<b>{model.size_mm.join(" × ")} mm</b></div>}
            </>}
            <div className="wb-row">模型闭盒尺寸<b>{scan?scan.dimensions.join(" × ")+" mm":"识别中"}</b></div>
            {settings.migration?.reviews.map(v=><small key={v.regionKey}>{v.regionKey} · {v.reason}</small>)}
            {visibility}
            <div className="wb-row">已配色<b>{Object.keys(config.sku_colors).length} / {comparison.colors.length}</b></div>
            {!!comparison.staleCount&&<div className="wb-row mc-review">灯光已更新<b>{comparison.staleCount} 款需重新校色</b></div>}
            <div className="wb-row">设计面<b>{faces.length} 个 · 画板 {sheets} 张</b></div>
            <div className="wb-row">打样<b>{draft.enabled?"已开启":"未开启"}</b></div>
            <Button variant="outline" onClick={()=>go(1)}><Palette/>检查配色</Button>
            <Button type="button" variant="outline" disabled={busy||!scan?.box} onClick={()=>go(6)}><ShoppingBag/>预览配套提袋</Button>
            <Button variant="outline" onClick={()=>go(face?2:3)}><ScanLine/>{face?"编辑设计区域":"选择设计面"}</Button>
          </>}
          {tab===1&&<>{pick&&<strong role="status">{pick}</strong>}{children}</>}
          {tab!==1&&tab!==5&&tab!==6&&scan?.error&&<div className="form-error">{scan.error}。{scan.faces.length||s.layout?"请修复后再保存整套画板。":"可在打样中手动选面。"}</div>}
          {tab===2&&!face&&<Button onClick={()=>go(3)}><Plus/>添加设计面</Button>}
          {(tab===2||tab===4)&&face&&<>
            <div className="wb-faces">{rows}</div>
            {tab===2&&<>{mode}
              {mapped&&<div className="wb-row"><Button variant="outline" onClick={()=>go(3)}><Layers/>画板映射</Button>
                <span>画板 {own.findIndex(f=>f.key===links[index])+1} · {links.filter(l=>l===links[index]).length} 面联动</span></div>}
              <div className="wb-row"><small>{face.key.startsWith("inner")?"小盒":"主盒"}默认 {faceInset(face.key)} mm</small>
                <Button type="button" variant="outline" className="whitespace-nowrap shrink-0"
                  onClick={()=>update({cuts:faces.map((f,i)=>({...boxCut(f),holes:draft.cuts[i].holes}))})}>按默认留边重算</Button>
              </div>
              <Edges key={face.key} face={face} cut={cut} change={change} mask={mask}/>
              <Button onClick={()=>go(4)} disabled={!mask}><View/>检查贴合</Button></>}
            {tab===4&&<><div className="wb-faces">{patterns.map(([key,label])=><button type="button" key={key} aria-pressed={pattern===key} onClick={()=>test(key)}>{label}</button>)}</div>
              {mask&&<span>有效尺寸 {bounds(mask.outline).slice(2).join(" × ")} mm</span>}
              <Button variant="outline" onClick={()=>go(2)}>调整区域</Button></>}
          </>}
          {tab===3&&<>
            <div className="wb-row"><strong>加入网站打样库</strong><Switch aria-label="加入网站打样库" checked={draft.enabled} disabled={busy||!scan||!face&&!draft.enabled} onCheckedChange={enabled=>update({enabled})}/></div>
            {mode}<span>{sheets} 张画板 · {faces.length} 个设计面 · 版本 {settings.revision}</span>
            {!mapped&&<Button variant="outline" disabled={!scan} onClick={()=>update({mode:"mapped",links})}><Layers/>自定义设计面与画板</Button>}
            {mapped&&scan&&<>
              {model.schemaVersion!==4&&<div className="wb-seg">{["上盖","下盖","自定义"].map(name=><button type="button" key={name} disabled={busy||faces.length>=24}
                aria-pressed={adding===name} onClick={()=>{add(adding===name?"":name);fail("");}}><Plus/>{name}</button>)}</div>}
              {adding&&<div className="wb-row wb-pick" role="status"><MousePointer2 size={16}/>点选{adding}平面
                <Button variant="ghost" size="icon-xs" title="取消选面" onClick={()=>add("")}><X/></Button></div>}
              <div className="wb-plates">{faces.map((f,i)=>{
                const shared=links.filter(l=>l===links[i]).length>1;
                return <div className="wb-plate" key={f.key}>
                {f.contract?.group&&<div className="wb-row">
                  <Badge variant="secondary">{groupLabels[f.contract.group]} · {f.key}</Badge>
                  <label>{f.contract.required?"必印":"启用"}<Switch aria-label={"启用"+f.label}
                    checked={f.contract.enabled} disabled={busy||f.contract.required}
                    onCheckedChange={enabled=>{select(i);rename(i,{contract:{...f.contract!,enabled}});}}/></label>
                </div>}
                <div className="wb-row">
                  <input aria-label={"面名称 "+(i+1)} maxLength={24} value={f.label} onChange={e=>rename(i,{label:e.target.value})}/>
                  {!f.contract&&<><Button variant="ghost" size="icon-xs" title="上移" disabled={!i} onClick={()=>move(i,-1)}><ArrowUp/></Button>
                  <Button variant="ghost" size="icon-xs" title="下移" disabled={i===faces.length-1} onClick={()=>move(i,1)}><ArrowDown/></Button>
                  <Button variant="ghost" size="icon-xs" title="移除设计面" disabled={faces.length===1} onClick={()=>move(i,null)}><Trash2/></Button></>}
                </div>
                <div className="wb-row">
                  <small>{f.board.join(" × ")} mm</small>
                  <select aria-label={f.label+"查看状态"} value={f.pose} onChange={e=>rename(i,{pose:e.target.value==="closed"||e.target.value==="open"?e.target.value:Number(e.target.value)})}>
                    <option value="closed">闭盒</option>{(!f.contract||model.animation_count>0)&&<option value="open">开盒</option>}
                    {typeof f.contract?.pose==="number"&&<option value={f.contract.pose}>{f.contract.pose}°</option>}</select>
                  {"mesh" in f.binding&&<Button variant="ghost" size="icon-xs" title={shared?"请先改为独立画板":"画板转向 90°"} disabled={shared} onClick={()=>rotate(i)}><RotateCw/></Button>}
                </div>
                <div className="wb-row">
                  <select aria-label={f.label+"画板"} value={links[i]} onChange={e=>mapSheet(i,e.target.value)}>
                    <option value={f.key}>独立画板{links[i]===f.key?" "+(own.indexOf(f)+1):""}</option>
                    {faces.slice(0,i).map((g,j)=>links[j]===g.key&&<option key={g.key} value={g.key} disabled={!compatibleWith(i,j)}>
                      共用 {own.indexOf(g)+1} · {g.label}{compatibleWith(i,j)?"":"（边界不同）"}</option>)}
                  </select>
                  <Button size="sm" variant="outline" onClick={()=>{select(i);go(2);add("");setView(startView);}}><ScanLine/>区域</Button>
                </div>
              </div>;})}</div>
            </>}
            {!mapped&&faces.map((f,i)=><div className="wb-row" key={f.key}>{f.label}<b>{f.board.join(" × ")} mm</b><span>画板 {draft.mode==="shared"&&i>=2?3:i+1}</span></div>)}
          </>}
          {tab===5&&<><strong>网站模型、套装预览与打样库共用</strong><span>全局方案单独发布，已冻结的设计单保留原方案。</span></>}
        </aside>
      </div>
    </DialogContent>
  </Dialog>;
}
