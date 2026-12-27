import { useEffect, useState } from "react";
import { Check, Factory, Plus, Printer, Trash2, ExternalLink } from "lucide-react";
import { request } from "@/api";
import type { SalesFormLine } from "../sales-create/types";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Checkbox } from "@/components/ui/checkbox";
import { Toolbar } from "@/components/layout/toolbar";
import { range, type Color, type Tier } from "./pouch-print";
import { Action, Choice, styles, money, type Style } from "./pouch-controls";
import { MakingQuote } from "../sales-create/making-quote";
import "./pouch-pricing.css";

type Service = {sku_id?:number;sku_no:string;title?:string;color?:string;retail_price:number|null;error?:string};
type PriceTier = Tier & {services:Service[]};
type Options = {enabled:boolean;colors:Color[];safe_inset_mm?:number;allow_custom_color?:boolean};
export type Project = {code:string; name:string; saved:boolean; bag_styles:Style[]; config:Options; tiers:PriceTier[];
  models:Partial<Record<Style,{asset_id:number}>>; skus:{id:number;sku_no:string;color:string;bag_style:Style}[]};
const defaultHex = () => getComputedStyle(document.documentElement).getPropertyValue("--sj-muted").trim();
const url = "/api/making/projects";
export function MakingPage(props:{selected:Project;onAdd:(line:SalesFormLine)=>void} | {selected?:never;onAdd?:never}) {
  return props.selected ? <MakingQuote project={props.selected} onAdd={props.onAdd}/> : <Settings/>;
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
  return <div className="pp-page pp-settings">
    <Toolbar>{projects.map((project,i)=><Action key={project.code} disabled={saving}
      variant={i===index ? "default" : "outline"} aria-pressed={i===index}
      onClick={()=>{
        if (i!==index && (!dirty || window.confirm("放弃该项目未保存的修改？"))) {setIndex(i);setDirty(false);}
      }}>{i===0 ? <Printer size={16}/> : <Factory size={16}/>}{project.name}</Action>)}</Toolbar>
    {error || (projects[index] && <Editor key={projects[index].code} project={projects[index]}
      dirty={dirty} setDirty={setDirty} saving={saving} setSaving={setSaving} saved={setProjects}/>)}
  </div>;
}

function Editor({project,dirty,setDirty,saving,setSaving,saved}:{
  project:Project;dirty:boolean;setDirty:(v:boolean)=>void;saving:boolean;setSaving:(v:boolean)=>void;saved:(p:Project[])=>void
}) {
  const small = project.code==="pouch_hotstamp_small";
  const [config,setConfig] = useState(project.config);
  const [available,setAvailable] = useState(project.bag_styles);
  const [notice,setNotice] = useState("");
  const colors = config.colors;
  const draft = {bag_styles:available,config};
  useEffect(()=>{
    if (!dirty) return;
    const leave=(e:BeforeUnloadEvent)=>e.preventDefault();
    window.addEventListener("beforeunload",leave);
    return ()=>window.removeEventListener("beforeunload",leave);
  },[dirty]);
  function edit(apply:(d:Options)=>void) {
    const next=structuredClone(config);
    apply(next);setConfig(next);setDirty(true);setNotice("");
  }
  async function save() {
    setSaving(true);
    try {
      const result=await request<Project[]>(url+"/"+project.code,{method:"PUT",body:JSON.stringify(draft)});
      saved(result);
      setConfig(result.find(p=>p.code===project.code)!.config);
      setDirty(false);setNotice("已保存");
    } catch(e) {setNotice((e as Error).message);}
    finally {setSaving(false);}
  }

  return <fieldset disabled={saving}>
    <section>
      <Toolbar title="阶梯售价" actions={<Action variant="outline" asChild>
        <a href="/admin/products" target="_blank" rel="noopener noreferrer"><ExternalLink/>去商品库改价</a>
      </Action>}>
        <Badge variant="outline">只读</Badge>
      </Toolbar>
      <p>来自商品库实时售价 · {small ? "含空白泡袋" : "含泡袋及版费，满版含正背"} · 不另收版费</p>
      <table><thead><tr><th>数量（个）</th><th>{small ? "单面" : "满版双面"}</th>{small && <th>正反双面</th>}</tr></thead>
        <tbody>{project.tiers.map(t=><tr key={t.min_qty}>
          <td>{range(t)}</td>
          {t.services.map(s=><td key={s.sku_no} title={[s.title,s.color].filter(Boolean).join(" · ")}>
            {s.error || s.retail_price == null ? <span role="alert">{s.error || s.sku_no+" 售价不可用"}</span> :
              <div className="pp-row"><strong>{money(s.retail_price)}</strong><small>{s.sku_no}</small></div>}
          </td>)}
        </tr>)}</tbody>
      </table>
    </section>
    <section>
      <Toolbar title="制作配置" actions={<>
        <small role="status">{notice || (dirty ? "未保存" : project.saved ? "已同步" : "默认配置")}</small>
        <Action variant="default" onClick={save}><Check/>保存配置</Action>
      </>}>
        <label><Checkbox checked={config.enabled} onCheckedChange={v=>edit(d=>d.enabled=v===true)}/>启用</label>
      </Toolbar>
      <div className="pp-row">{(Object.keys(styles) as Style[]).map(s=>
        <label key={s}><Checkbox checked={available.includes(s)} onCheckedChange={v=>{
          const next=v ? [...available,s] : available.filter(x=>x!==s);
          setAvailable(next);setDirty(true);setNotice("");
        }}/>{styles[s]}<small>{project.models[s] ? "模型 #"+project.models[s]?.asset_id : "待绑模型"}</small></label>)}</div>
      <div className="pp-row">{small ?
        <label>安全留边<Input type="number" min={0} step="any" aria-label="安全留边" value={config.safe_inset_mm ?? ""}
          onChange={e=>edit(d=>d.safe_inset_mm=e.target.valueAsNumber)}/>mm</label> :
        <label><Checkbox checked={config.allow_custom_color} onCheckedChange={v=>edit(d=>d.allow_custom_color=v===true)}/>允许自定义专色</label>}
      </div>
    </section>
    <section>
      <Toolbar title={small ? "空白袋颜色" : "厂家专色"} actions={
        <Action variant="outline" onClick={()=>edit(d=>d.colors.push({name:"新颜色",hex:defaultHex()}))}>
          <Plus/>添加颜色</Action>}/>
      <p>{small ? "关联空白袋 SKU 后，按商品库库存设置扣减" : "外协制作，按服务 SKU 开单，不扣空白袋库存"}</p>
      {colors.map((c,i)=><div className={small ? "pp-color pp-stock" : "pp-color"} key={i}>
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
        <Action variant="destructive" aria-label="删除颜色" onClick={()=>edit(d=>d.colors.splice(i,1))}><Trash2/></Action>
      </div>)}
    </section>
  </fieldset>;
}
