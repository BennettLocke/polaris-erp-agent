import { useEffect, useState } from "react";
import { Check, Layers, Plus, Printer, Trash2, Leaf, Package, ShoppingBag, Tag } from "lucide-react";
import { request } from "@/api";
import type { SalesFormLine } from "../sales-create/types";
import { Input } from "@/components/ui/input";
import { Checkbox } from "@/components/ui/checkbox";
import { Toolbar } from "@/components/layout/toolbar";
import { PouchModels, type ServiceModel } from "./pouch-models";
import { factoryColors, type Color, type Tier } from "./pouch-print";
import { Action, Choice } from "./pouch-controls";
import { MakingQuote } from "../sales-create/making-quote";
import { groupProjects } from "./making-groups";
import "./pouch-pricing.css";
import { FoilSwatches } from "./foil-swatches";

type PriceTier = Omit<Tier, "max_qty"> & {max_qty?:number|null};
type Options = {enabled:boolean;tiers:PriceTier[]};
type PouchOptions = Options & {colors:Color[];safe_inset_mm?:number;allow_custom_color?:boolean};
export type PouchProject = {code:"pouch_hotstamp_small"|"pouch_hotstamp_factory"|"pouch_uv"|"pouch_hotstamp_small_batch";
  category:"pouch"; allows_side:boolean; uses_store_blank_bag:boolean; supports_sides_pricing:boolean; craft_finish:"flat"|"uv_color"|"hotstamp_foil"; name:string; saved:boolean; bag_styles:string[]; config:PouchOptions;
  models:Record<string,ServiceModel>; skus:{id:number;spu_id:number;sku_no:string;color:string;bag_style:string}[]};
export type UnitTierProject = {code:"tea_packing_machine"|"tea_packing_manual"|"label_print";name:string;saved:boolean;config:Options & {unit:string;note:string}};
export type ServiceSpec = {code:string;name:string;unit_price:number};
export type SpecProject = {code:"shrink_wrap"|"bag_uv";name:string;saved:boolean;config:{enabled:boolean;unit:string;note:string;specs:ServiceSpec[]}};
export type Project = PouchProject | UnitTierProject | SpecProject;
const defaultHex = () => getComputedStyle(document.documentElement).getPropertyValue("--sj-muted").trim();
const url = "/api/making/projects";
export function MakingPage(props:{selected:Project;customerId?:number;onAdd:(line:SalesFormLine)=>void} | {selected?:never;onAdd?:never}) {
  return props.selected ? <MakingQuote customerId={props.customerId} project={props.selected} onAdd={props.onAdd}/> : <Settings/>;
}

const icons = {泡袋:Printer, 包茶:Leaf, 烫膜:Package, 提袋UV:ShoppingBag, 标签:Tag};

export function MakingTabs({projects,selected,change,disabled,foil}:{
  projects:Project[];selected?:Project;change:(p:Project)=>void;disabled?:boolean;foil?:{active:boolean;open:()=>void}
}) {
  const groups = groupProjects(projects);
  const active = groups.find(g=>g.projects.some(p=>p.code===selected?.code));
  return <nav className="pp-tabs" aria-label="加工服务">
    <div className="pp-categories">{groups.map(group=>{
      const Icon = icons[group.name];
      return <Action key={group.name} disabled={disabled || !group.projects.length}
        variant={group===active ? "default":"outline"} aria-pressed={group===active}
        onClick={()=>{if (group!==active) change(group.projects[0]);}}><Icon/>{group.name}</Action>;
    })}
      {foil && <Action disabled={disabled} variant={foil.active ? "default":"outline"}
        aria-pressed={foil.active} onClick={foil.open}><Layers/>烫金箔色卡</Action>}
    </div>
    {active?.nested && <div className="pp-crafts">{active.projects.map(p=>
      <Action key={p.code} disabled={disabled} variant="ghost" aria-pressed={p.code===selected?.code}
        onClick={()=>change(p)}>{p.name}</Action>)}</div>}
  </nav>;
}

function Settings() {
  const [projects, setProjects] = useState<Project[]>([]);
  const [index, setIndex] = useState(0);
  const [error, setError] = useState("");
  const [dirty, setDirty] = useState(false);
  const [saving, setSaving] = useState(false);
  useEffect(()=>{
    request<Project[]>(url).then(setProjects).catch(e=>setError(e.message));
  },[]);
  function select(next:number) {
    if (next!==index && (!dirty || window.confirm("放弃该项目未保存的修改？"))) {
      setIndex(next);
      setDirty(false);
    }
  }
  return <div className="pp-page pp-settings">
    <MakingTabs projects={projects} selected={projects[index]} disabled={saving}
      foil={{active:index===-1,open:()=>select(-1)}} change={p=>select(projects.indexOf(p))}/>
    {index===-1 ? <FoilSwatches/> : error || (projects[index] && <Editor key={projects[index].code} project={projects[index]}
      dirty={dirty} setDirty={setDirty} saving={saving} setSaving={setSaving} saved={setProjects}/>)}
  </div>;
}

function Editor({project,dirty,setDirty,saving,setSaving,saved}:{
  project:Project;dirty:boolean;setDirty:(v:boolean)=>void;saving:boolean;setSaving:(v:boolean)=>void;saved:(p:Project[])=>void
}) {
  const small = "bag_styles" in project && project.uses_store_blank_bag;
  const [config,setConfig] = useState(project.config);
  const [available,setAvailable] = useState(!("bag_styles" in project) ? [] : project.bag_styles);
  const [notice,setNotice] = useState("");
  const draft = !("bag_styles" in project) ? {config} : {bag_styles:available,config};
  useEffect(()=>{
    if (!dirty) return;
    const leave=(e:BeforeUnloadEvent)=>e.preventDefault();
    window.addEventListener("beforeunload",leave);
    return ()=>window.removeEventListener("beforeunload",leave);
  },[dirty]);
  function edit(apply:(d:typeof config)=>void) {
    const next=structuredClone(config);
    apply(next);setConfig(next);setDirty(true);setNotice("");
  }
  async function save() {
    setSaving(true);
    try {
      const result=await request<Project[]>(url+"/"+project.code,{method:"PUT",body:JSON.stringify(draft)});
      saved(result);
      const updated = result.find(p=>p.code===project.code)!;
      setConfig(updated.config);
      if ("bag_styles" in updated) setAvailable(updated.bag_styles);
      setDirty(false);setNotice("已保存");
    } catch(e) {setNotice((e as Error).message);}
    finally {setSaving(false);}
  }

  return <fieldset disabled={saving}>
      <Toolbar title={project.name} actions={<>
        <small role="status">{notice || (dirty ? "未保存" : project.saved ? "已同步" : "默认配置")}</small>
        <Action variant="default" onClick={save}><Check/>保存配置</Action>
      </>}>
        {"bag_styles" in project && <small>{project.allows_side ? "支持侧面 · 厂家包袋" : "仅正/反面 · 店里空白袋"}</small>}
        <label><Checkbox checked={config.enabled} onCheckedChange={v=>edit(d=>d.enabled=v===true)}/>启用</label>
      </Toolbar>
    {"bag_styles" in project && "colors" in config && <section>
      <Toolbar title="泡袋公共配置" actions={
        <label>安全留边<Input type="number" min={0} step="any" aria-label="安全留边" value={config.safe_inset_mm ?? ""}
          onChange={e=>edit(d=>{if ("colors" in d) d.safe_inset_mm=e.target.valueAsNumber;})}/>mm</label>
      }><small>四种工艺共用袋型 · 各袋型按下方阶梯价计费</small></Toolbar>
      <PouchModels models={project.models} available={available} toggle={(s,checked)=>{
        setAvailable(checked ? [...available,s] : available.filter(x=>x!==s));setDirty(true);setNotice("");
      }} refresh={async()=>{
        const updated=await request<Project[]>(url);
        saved(updated);
        const current=updated.find(p=>p.code===project.code);
        if (current && "bag_styles" in current) setAvailable(current.bag_styles);
      }} busy={setSaving} dirty={dirty}/>
    </section>}
    {"specs" in config ? <SpecTable specs={config.specs} unit={config.unit}
      change={apply=>edit(d=>{if ("specs" in d) apply(d.specs);})}/> :
    <TierTable factory={project.code==="pouch_hotstamp_factory"} sided={"bag_styles" in project && project.supports_sides_pricing} label={project.code==="label_print"} unit={"unit" in config ? config.unit : undefined} tiers={config.tiers}
      change={apply=>edit(d=>{if ("tiers" in d) apply(d.tiers);})}/>}
    <section>
      {"unit" in config ? <>
        <div className="pp-row">
          <label>计价单位<Input aria-label="计价单位" value={config.unit} maxLength={12}
            onChange={e=>edit(d=>{if ("unit" in d) d.unit=e.target.value;})}/></label>
          {project.code!=="label_print" && !("specs" in config) && <a href="/admin/orders?line=tea">查看包茶工单 →</a>}
        </div>
        <div className="pp-row">
          <Input aria-label="服务说明" placeholder="服务说明或备注（选填）" maxLength={500} value={config.note}
            onChange={e=>edit(d=>{if ("note" in d) d.note=e.target.value;})}/>
        </div>
      </> : "bag_styles" in project && <PouchSettings project={project} config={config} small={small}
        edit={apply=>edit(d=>{if ("colors" in d) apply(d);})}/>}
    </section>
  </fieldset>;
}

function PouchSettings({project,config,small,edit}:{
  project:PouchProject;config:PouchOptions;small:boolean;
  edit:(apply:(d:PouchOptions)=>void)=>void
}) {
  return <>
      <Toolbar title={small ? "空白袋颜色" : "厂家专色"} actions={
        <Action variant="outline" onClick={()=>edit(d=>d.colors.push({name:"新颜色",hex:defaultHex()}))}>
          <Plus/>添加颜色</Action>}>
        {!small && <label><Checkbox checked={config.allow_custom_color} onCheckedChange={v=>edit(d=>d.allow_custom_color=v===true)}/>允许自定义专色</label>}
      </Toolbar>
      <p>{small ? "关联空白袋 SKU 后，按商品库库存设置扣减" : "三种外发工艺共用，不扣店里空白袋库存"}</p>
      {config.colors.map((c,i)=><div className={small ? "pp-color pp-stock" : "pp-color"} key={i}>
        <Input type="color" aria-label="取色" value={/^#[\da-f]{6}$/i.test(c.hex) ? c.hex : defaultHex()}
          onChange={e=>edit(d=>d.colors[i].hex=e.target.value.toUpperCase())}/>
        <Input aria-label="颜色名" value={c.name} onChange={e=>edit(d=>d.colors[i].name=e.target.value)}/>
        <Input aria-label="Hex" value={c.hex} maxLength={7} onChange={e=>edit(d=>d.colors[i].hex=e.target.value)}/>
        {small && <Choice label="关联 SKU" value={String(c.sku_id ?? 0)}
          items={[["0","未关联 SKU"],...project.skus.map((s):[string,string]=>[String(s.id),s.sku_no+" · "+s.color])]}
          change={v=>edit(d=>d.colors[i].sku_id=Number(v)||null)}/>}
        <Input aria-label={small ? "库存提示" : "专色备注"} placeholder={small ? "库存提示" : "专色备注"}
          value={(small ? c.stock_hint : c.note) ?? ""}
          onChange={e=>edit(d=>d.colors[i][small ? "stock_hint" : "note"]=e.target.value)}/>
        <Action variant="ghost" size="icon" aria-label="删除颜色" onClick={()=>edit(d=>d.colors.splice(i,1))}><Trash2/></Action>
      </div>)}
  </>;
}

function TierTable({factory,sided,label,unit,tiers,change}:{
  factory:boolean;sided:boolean;label:boolean;unit?:string;tiers:PriceTier[];change:(apply:(rows:PriceTier[])=>void)=>void
}) {
  const tea = unit !== undefined && !label;
  const bounds = tiers.map(t=>t.min_qty).sort((a,b)=>a-b);
  const columns = factory ? factoryColors : sided
    ? [{field:"single_side_price",label:"单面"},{field:"double_side_price",label:"正反双面"}] as const
    : [{field:"unit_price",label:label ? "标签" : tea ? "包茶" : ""}] as const;
  const [focus,setFocus] = useState("");
  function add() {
    const min_qty = Math.max(...bounds.filter(Number.isFinite),0) + (tea || label ? 1 : sided ? 500 : 1000);
    change(rows=>rows.push({min_qty,...Object.fromEntries(columns.map(({field})=>[field,0]))}));
  }
  function interval(start:number) {
    if (!Number.isFinite(start) || start<(tea ? 0 : 1) || (!tea && !Number.isInteger(start))) return "请检查数量";
    if (bounds.indexOf(start)!==bounds.lastIndexOf(start)) return "起订量重复";
    const end = bounds.find(n=>n>start);
    if (end===undefined) return start===0 ? "不限起订量" : start+" 及以上";
    return tea ? start+" 至不足 "+end : start+" – "+(end-1);
  }
  return <section>
    <Toolbar title="阶梯售价" actions={<Action variant="outline" onClick={add}><Plus/>添加档位</Action>}/>
    <p>{factory ? "按单色、双色、三色分别计价，含袋不另收版费。单价为 0 的色数档位暂不可开单。" : label ? "按数量匹配阶梯单价，起订量为正整数。单价为 0 的档位暂不可开单。" : tea ? "起订量填 0 表示不限起订量，数量最多支持三位小数。单价为 0 的档位暂不可开单。" :
      sided ? "按单面、双面分别计价，含袋不另收版费。单价为 0 的档位暂不可开单。" : "不分单双面，含袋不另收版费。单价为 0 的档位暂不可开单。"}</p>
    <div className={factory ? "pp-price-scroll" : undefined}>
    <table className={factory ? "pp-factory" : undefined}><thead><tr><th>起订数量（{unit || "个"}）</th><th>生效区间</th>
      {columns.map(({field,label})=><th key={field}>{label}{!factory && "单价"}（元/{unit || "个"}）</th>)}<th aria-label="操作">{factory && "删除"}</th></tr></thead>
      <tbody>{tiers.map((t,i)=><tr key={i}>
        <td><Input type="number" aria-label="起订数量" min={tea ? 0 : 1} step={tea ? .001 : 1}
          value={Number.isFinite(t.min_qty) ? t.min_qty : ""} onChange={e=>change(rows=>rows[i].min_qty=e.target.valueAsNumber)}/></td>
        <td><small>{interval(t.min_qty)}</small></td>
        {columns.map(({field,label})=>{
          const key=i+field, price=t[field];
          return <td key={field}><Input type="number" aria-label={label+"单价"} min={0} step=".01"
            value={price==null || !Number.isFinite(price) ? "" : focus===key ? price : price.toFixed(2)}
            onFocus={()=>setFocus(key)} onBlur={()=>setFocus("")}
            onChange={e=>change(rows=>rows[i][field]=e.target.valueAsNumber)}/></td>;
        })}
        <td><Action variant="ghost" size="icon" aria-label="删除档位" disabled={tiers.length===1}
          onClick={()=>change(rows=>rows.splice(i,1))}><Trash2/></Action></td>
      </tr>)}</tbody>
    </table>
    </div>
  </section>;
}

function SpecTable({specs,unit,change}:{
  specs:ServiceSpec[];unit:string;change:(apply:(rows:ServiceSpec[])=>void)=>void
}) {
  const [focus,setFocus] = useState("");
  function add() {
    const code = Array.from(crypto.getRandomValues(new Uint32Array(4))).join("-");
    change(rows=>rows.push({code,name:"",unit_price:0}));
  }
  return <section>
    <Toolbar title="规格售价" actions={<Action variant="outline" onClick={add}><Plus/>添加规格</Action>}/>
    <p>点击右上角「+ 添加规格」可随时新增盒型或品类；单价为 0 的规格暂不可开单。</p>
    <table className="pp-specs">
      <thead><tr><th>规格名称</th><th>单价（元/{unit || "个"}）</th><th aria-label="操作"/></tr></thead>
      <tbody>{specs.map((spec,i)=><tr key={spec.code}>
        <td><Input aria-label="规格名称" placeholder="输入规格名称" maxLength={60} value={spec.name}
          onChange={e=>change(rows=>rows[i].name=e.target.value)}/></td>
        <td><Input aria-label="规格单价" type="number" min={0} step=".01"
          value={!Number.isFinite(spec.unit_price) ? "" : focus===spec.code ? spec.unit_price : spec.unit_price.toFixed(2)}
          onFocus={()=>setFocus(spec.code)} onBlur={()=>setFocus("")}
          onChange={e=>change(rows=>rows[i].unit_price=e.target.valueAsNumber)}/></td>
        <td><Action variant="ghost" size="icon" aria-label="删除规格" disabled={specs.length===1}
          onClick={()=>change(rows=>rows.splice(i,1))}><Trash2/></Action></td>
      </tr>)}</tbody>
    </table>
  </section>;
}
