import { useEffect, useState } from "react";
import { Box, Calculator, Check, Factory, Plus, Printer, Trash2 } from "lucide-react";
import { request } from "@/api";
import type { SalesFormLine } from "../sales-create/types";
import { addTier, palette, range, type Channel, type Config, type Tier } from "./pouch-print";
import "./pouch-pricing.css";

const styles = {center_seal:"15CM 中封泡袋", side_seal:"15CM 侧封泡袋"};
type Style = keyof typeof styles;
export type Project = {code:string; name:string; saved:boolean; bag_styles:Style[]; config:Config[Channel];
  models:Partial<Record<Style,{asset_id:number}>>; skus:{id:number;sku_no:string;color:string;bag_style:Style}[]};
type Quote = {title:string; sku_id:number|null; matched_tier:Tier|null; unit_price:number; plate_fee:number; total_price:number; min_qty_warning?:string};
const machine = "small_machine", factory = "factory_print";
const money = (n:number) => "¥" + n.toLocaleString("zh-CN", {minimumFractionDigits:2, maximumFractionDigits:6});
const url = "/api/making/projects";
type Props = {onAdd?:(line:SalesFormLine)=>void};

export function MakingPage({onAdd, selected}:Props & {selected?:Project}) {
  const [projects, setProjects] = useState<Project[]>(selected ? [selected] : []);
  const [index, setIndex] = useState(0);
  const [error, setError] = useState("");
  const [dirty, setDirty] = useState(false);
  const [saving, setSaving] = useState(false);
  useEffect(()=>{
    if (selected) return;
    request<Project[]>(url).then(setProjects).catch(e=>setError(e.message));
  },[selected]);
  return <div className={"pp-page " + (onAdd ? "pp-manual" : "")}>
    {!selected && <header>{projects.map((project,i)=><button key={project.code} disabled={saving}
      className={i===index ? "pp-dark" : ""} aria-pressed={i===index}
      onClick={()=>{
        if (i!==index && (!dirty || window.confirm("放弃该项目未保存的修改？"))) {setIndex(i);setDirty(false);}
      }}>{i===0 ? <Printer size={16}/> : <Factory size={16}/>}{project.name}</button>)}</header>}
    {error || (projects[index] && <Editor key={projects[index].code} project={projects[index]} onAdd={onAdd}
      dirty={dirty} setDirty={setDirty} saving={saving} setSaving={setSaving} saved={setProjects}/>)}
  </div>;
}

function editorConfig(value:Project["config"]):Config {
  const empty = {enabled:false,colors:[],tiers:[]};
  return {seal_style:"center_seal",
    small_machine:"safe_inset_mm" in value ? value : {...empty,safe_inset_mm:5},
    factory_print:"min_qty" in value ? value : {...empty,min_qty:3000,allow_custom_color:false}};
}

function Editor({project,onAdd,dirty,setDirty,saving,setSaving,saved}:Props & {
  project:Project;dirty:boolean;setDirty:(v:boolean)=>void;saving:boolean;setSaving:(v:boolean)=>void;saved:(p:Project[])=>void
}) {
  const small = project.code==="pouch_hotstamp_small";
  const channel = small ? machine : factory;
  const [config,setConfig] = useState(()=>editorConfig(project.config));
  const [available,setAvailable] = useState(project.bag_styles);
  const [style,setStyle] = useState(project.bag_styles[0]);
  const [selection, select] = useState(0);
  const [customName,setCustom] = useState("");
  const [sides, setSides] = useState(1);
  const [qty, setQty] = useState(small ? 500 : config.factory_print.min_qty);
  const [quote,setQuote] = useState<Quote>();
  const [notice,setNotice] = useState("");
  const [warning,warn] = useState("");
  const colors = palette(config,channel);
  const custom = !small && config.factory_print.allow_custom_color && (selection===-1 || !colors.length);
  const chosen = colors[selection] ?? colors[0];
  const color = custom ? customName.trim() : chosen?.name ?? "";
  const draft = {bag_styles:available,config:config[channel]};
  const making = {project_code:project.code,bag_style:style,color_name:color,sides:small?sides:2,qty};
  const body = JSON.stringify({...making,draft:onAdd ? undefined : draft});
  useEffect(()=>{
    if (!dirty) return;
    const leave=(e:BeforeUnloadEvent)=>e.preventDefault();
    window.addEventListener("beforeunload",leave);
    return ()=>window.removeEventListener("beforeunload",leave);
  },[dirty]);
  useEffect(()=>{
    setQuote(undefined);warn("");
    if (!Number.isSafeInteger(qty) || qty<1) {warn("请填写正整数数量");return;}
    const controller=new AbortController();
    const timer=window.setTimeout(()=>{
      request<Quote>("/api/making/quote",{method:"POST",body,signal:controller.signal})
        .then(r=>{if(!controller.signal.aborted) setQuote(r);})
        .catch(e=>{if(!controller.signal.aborted) warn(e.message);});
    },150);
    return ()=>{window.clearTimeout(timer);controller.abort();};
  },[body,qty]);

  function edit(apply:(d:Config)=>void) {
    const next=structuredClone(config);
    apply(next);setConfig(next);setDirty(true);setNotice("");
  }
  async function save() {
    setSaving(true);
    try {
      const result=await request<Project[]>(url+"/"+project.code,{method:"PUT",body:JSON.stringify(draft)});
      saved(result);
      setConfig(editorConfig(result.find(p=>p.code===project.code)!.config));
      setDirty(false);setNotice("已保存");
    } catch(e) {setNotice((e as Error).message);}
    finally {setSaving(false);}
  }
  function add() {
    if (!quote?.total_price || !color || !onAdd) return;
    onAdd({making,making_total:quote.total_price,product_id:quote.sku_id || 0,
      title:quote.title,spec:color,swatch:custom ? undefined : chosen?.hex,unit_id:1,warehouse_id:2,buy_number:qty,price:quote.unit_price,
      price_source:"making",price_policy:"off",is_stock_item:quote.sku_id ? 1 : 0});
  }
  function panel(key:Channel) {
    const local = key === machine;
    const data = config![key];
    const {small_machine:m, factory_print:f} = config!;
    const priceKeys = local ? ["single_side_price","double_side_price"] as const : ["unit_price","plate_fee"] as const;
    const labels = local ? ["单面 / 元","正反双面 / 元"] : ["满版单价 / 元","版费 / 元"];
    return <section key={key}>
      <header>
        {local ? <Printer size={19}/> : <Factory size={19}/>}
        <h2>{local ? "小机器泡袋颜色" : "厂家泡袋颜色"}</h2>
        <small>{local ? "仓库空白袋现货" : "厂家专用色库 · 外协不扣库存"}</small>
        <label className="pp-end"><input type="checkbox" checked={data.enabled}
          onChange={e=>edit(d=>d[key].enabled=e.target.checked)}/>启用</label>
      </header>
      <div className="pp-options">
        {local ? <label>安全留边 <Numeric name="安全留边" price value={m.safe_inset_mm}
          change={v=>edit(d=>d.small_machine.safe_inset_mm=v)}/> mm</label> : <>
          <label>起订量 <Numeric name="厂家起订量" value={f.min_qty}
            change={v=>edit(d=>d.factory_print.min_qty=v)}/> 个</label>
          <label><input type="checkbox" checked={f.allow_custom_color}
            onChange={e=>edit(d=>d.factory_print.allow_custom_color=e.target.checked)}/>允许自定义专色</label>
        </>}
        <button className="pp-end" onClick={()=>edit(d=>d[key].colors.push({name:"新颜色",hex:"#AAAAAA"}))}>
          <Plus size={14}/>添加颜色</button>
      </div>
      {data.colors.map((color,i)=><div className={"pp-color " + (local ? "pp-stock" : "")} key={i}>
        <input type="color" aria-label="取色" value={/^#[\da-f]{6}$/i.test(color.hex) ? color.hex : "#000000"}
          onChange={e=>edit(d=>d[key].colors[i].hex=e.target.value.toUpperCase())}/>
        <input aria-label="颜色名" value={color.name} onChange={e=>edit(d=>d[key].colors[i].name=e.target.value)}/>
        <input aria-label="Hex" value={color.hex} maxLength={7} onChange={e=>edit(d=>d[key].colors[i].hex=e.target.value)}/>
        {local && <select aria-label="关联 SKU" value={color.sku_id ?? ""}
          onChange={e=>edit(d=>d[key].colors[i].sku_id=Number(e.target.value)||null)}>
          <option value="">未关联 SKU</option>
          {project.skus.map(s=><option key={s.id} value={s.id}>{s.sku_no} · {s.color}</option>)}
        </select>}
        <input aria-label={local ? "库存提示" : "专色备注"} placeholder={local ? "库存提示" : "专色备注"}
          value={(local ? color.stock_hint : color.note) ?? ""}
          onChange={e=>edit(d=>d[key].colors[i][local ? "stock_hint" : "note"]=e.target.value)}/>
        <button aria-label="删除颜色" onClick={()=>edit(d=>d[key].colors.splice(i,1))}><Trash2 size={14}/></button>
      </div>)}
      <div className="pp-sub"><b>{local ? "数量阶梯 × 单面 / 正反双面" : "厂家满版报价 · 含正背"}</b>
        <button className="pp-end" onClick={()=>edit(d=>addTier(d,key))}><Plus size={14}/>添加阶梯</button></div>
      <div className="pp-tier"><small>起始数量</small><small>截止数量</small><small>{labels[0]}</small><small>{labels[1]}</small></div>
      {data.tiers.map((tier,i)=><div key={i} className={"pp-tier " +
        (key===channel && quote?.matched_tier?.min_qty===tier.min_qty ? "pp-hit" : "")}>
        <Numeric name="起始数量" value={tier.min_qty} change={v=>edit(d=>d[key].tiers[i].min_qty=v)}/>
        <Numeric name="截止数量" optional value={tier.max_qty}
          change={v=>edit(d=>d[key].tiers[i].max_qty=Number.isNaN(v) ? null : v)}/>
        {priceKeys.map((field,j)=><Numeric key={field} name={labels[j]} price value={tier[field]}
          change={v=>edit(d=>d[key].tiers[i][field]=field==="plate_fee" && Number.isNaN(v) ? 0 : v)}/>)}
        <button aria-label="删除阶梯" onClick={()=>edit(d=>d[key].tiers.splice(i,1))}><Trash2 size={14}/></button>
      </div>)}
    </section>;
  }

  return <fieldset disabled={saving}>
    {!onAdd && <div className="pp-title"><h1>{project.name}</h1>
      <small className="pp-end" role="status">{notice || (dirty ? "未保存" : project.saved ? "已同步" : "示例配置 · 保存后生效")}</small>
      <button className="pp-dark" onClick={save}><Check size={15}/>保存配置</button></div>}
    <div className="pp-layout">
      {!onAdd && <div><section><header><Box size={18}/><h2>可用袋型</h2><small>两个项目共用模型</small></header>
        <div className="pp-options">{(Object.keys(styles) as Style[]).map(s=>
          <label key={s}><input type="checkbox" checked={available.includes(s)} onChange={e=>{
            const next=e.target.checked ? [...available,s] : available.filter(x=>x!==s);
            setAvailable(next);if(!next.includes(style)) setStyle(next[0]);setDirty(true);setNotice("");
          }}/>{styles[s]}<small>{project.models[s] ? "模型 #"+project.models[s]?.asset_id : "待绑模型"}</small></label>)}</div>
      </section>{panel(channel)}</div>}
      <aside>
        {!onAdd && <header><Calculator size={18}/><h2>实时试算预览</h2></header>}
        <div><small>袋型</small><select aria-label="袋型" value={style || ""} onChange={e=>{
            const next=e.target.value as Style;
            setStyle(next);
            if (small) select(Math.max(0,colors.findIndex(c=>!c.sku_id || project.skus.some(s=>s.id===c.sku_id && s.bag_style===next))));
          }}>
          {available.map(s=><option key={s} value={s}>{styles[s]}</option>)}</select></div>
        <div><small>{small ? "小机器专属颜色" : "厂家专属颜色"}　{custom ? "" : chosen?.stock_hint || chosen?.note}</small>
          <div className="pp-palette">{colors.map((c,i)=><button key={i}
            disabled={!!c.sku_id && !project.skus.some(s=>s.id===c.sku_id && s.bag_style===style)} aria-pressed={!custom && chosen===c}
            onClick={()=>select(i)}><i style={{background:c.hex}}/>{c.name}</button>)}
            {!small && config.factory_print.allow_custom_color && <button aria-pressed={custom} onClick={()=>select(-1)}>自定义专色</button>}
          </div>
          {custom && <input placeholder="输入专色名称" value={customName} onChange={e=>setCustom(e.target.value)}/>}
        </div>
        <div><small>印刷面</small>{small ? <div className="pp-switch">{[1,2].map(n=>
          <button key={n} aria-pressed={sides===n} onClick={()=>setSides(n)}>{n===1 ? "仅正面" : "正反双面"}</button>)}</div> : <b>满版含正背</b>}</div>
        <div><small>数量（个）{!small && " · "+config.factory_print.min_qty+" 个起订"}</small>
          <Numeric name="下单数量" value={qty} change={setQty}/></div>
        <div className="pp-result" aria-live="polite">{quote?.matched_tier ? <>
          <div>命中档位<b>{range(quote.matched_tier)} 个</b></div>
          <div>单价<b>{money(quote.unit_price)} / 个</b></div>
          {!small && <div>版费<b>{money(quote.plate_fee)}</b></div>}
          <div>预估总价<output>{money(quote.total_price)}</output></div>
        </> : warning || quote?.min_qty_warning || "试算中…"}</div>
        {onAdd && <button className="pp-dark" disabled={!quote?.total_price || !color} onClick={add}><Plus size={16}/>加入本单明细</button>}
      </aside>
    </div>
  </fieldset>;
}
function Numeric({name, value, change, optional=false, price=false}:{
  name:string; value?:number|null; change:(n:number)=>void; optional?:boolean; price?:boolean
}) {
  return <input aria-label={name} type="number" min={0} step={price ? "any" : 1}
    placeholder={optional ? "不限" : "必填"} value={value == null || Number.isNaN(value) ? "" : value}
    onChange={e => change(e.target.valueAsNumber)}/>;
}
