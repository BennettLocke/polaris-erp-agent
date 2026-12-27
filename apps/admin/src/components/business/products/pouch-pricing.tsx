import { useEffect, useState } from "react";
import { Calculator, Check, Factory, Plus, Printer, Trash2, ExternalLink, RefreshCw } from "lucide-react";
import { request } from "@/api";
import type { SalesFormLine } from "../sales-create/types";
import { Button, type ButtonProps } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Checkbox } from "@/components/ui/checkbox";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Toolbar } from "@/components/layout/toolbar";
import { range, type Color, type Tier } from "./pouch-print";
import "./pouch-pricing.css";

const styles = {center_seal:"15CM 中封泡袋", side_seal:"15CM 侧封泡袋"};
type Style = keyof typeof styles;
type Service = {sku_id?:number;sku_no:string;title?:string;color?:string;retail_price:number|null;error?:string};
type PriceTier = Tier & {services:Service[]};
type Options = {enabled:boolean;colors:Color[];safe_inset_mm?:number;allow_custom_color?:boolean};
export type Project = {code:string; name:string; saved:boolean; bag_styles:Style[]; config:Options; tiers:PriceTier[];
  models:Partial<Record<Style,{asset_id:number}>>; skus:{id:number;sku_no:string;color:string;bag_style:Style}[]};
type Quote = {is_stock_item:number; tiers:PriceTier[]; pricing_sku_no:string; title:string; sku_id:number|null; matched_tier:Tier|null; unit_price:number; plate_fee:number; total_price:number; min_qty_warning?:string};
function Action(props:ButtonProps) {
  return <Button className="whitespace-nowrap shrink-0" {...props}/>;
}

function Choice({label,value,items,change}:{
  label:string;value:string;items:[string,string][];change:(value:string)=>void
}) {
  return <Select value={value} onValueChange={change}>
    <SelectTrigger className="whitespace-nowrap shrink-0" aria-label={label}><SelectValue/></SelectTrigger>
    <SelectContent>{items.map(([id,text])=><SelectItem key={id} value={id}>{text}</SelectItem>)}</SelectContent>
  </Select>;
}
const defaultHex = () => getComputedStyle(document.documentElement).getPropertyValue("--sj-muted").trim();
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
    {!selected && <Toolbar>{projects.map((project,i)=><Action key={project.code} disabled={saving}
      variant={i===index ? "default" : "outline"} aria-pressed={i===index}
      onClick={()=>{
        if (i!==index && (!dirty || window.confirm("放弃该项目未保存的修改？"))) {setIndex(i);setDirty(false);}
      }}>{i===0 ? <Printer size={16}/> : <Factory size={16}/>}{project.name}</Action>)}</Toolbar>}
    {error || (projects[index] && <Editor key={projects[index].code} project={projects[index]} onAdd={onAdd}
      dirty={dirty} setDirty={setDirty} saving={saving} setSaving={setSaving} saved={setProjects}/>)}
  </div>;
}

function Editor({project,onAdd,dirty,setDirty,saving,setSaving,saved}:Props & {
  project:Project;dirty:boolean;setDirty:(v:boolean)=>void;saving:boolean;setSaving:(v:boolean)=>void;saved:(p:Project[])=>void
}) {
  const small = project.code==="pouch_hotstamp_small";
  const [revision,refresh] = useState(0);
  const [config,setConfig] = useState(project.config);
  const [available,setAvailable] = useState(project.bag_styles);
  const [style,setStyle] = useState(project.bag_styles[0]);
  const [selection, select] = useState(0);
  const [customName,setCustom] = useState("");
  const [sides, setSides] = useState(1);
  const [qty, setQty] = useState(small ? 500 : project.tiers[0].min_qty);
  const [quote,setQuote] = useState<Quote>();
  const [tiers,setTiers] = useState(project.tiers);
  const [notice,setNotice] = useState("");
  const [warning,warn] = useState("");
  const colors = config.colors;
  const custom = !small && config.allow_custom_color && (selection===-1 || !colors.length);
  const chosen = colors[selection] ?? colors[0];
  const color = custom ? customName.trim() : chosen?.name ?? "";
  const draft = {bag_styles:available,config};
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
        .then(r=>{
          if (controller.signal.aborted) return;
          setQuote(r);
          setTiers(r.tiers);
        })
        .catch(async e=>{
          if (controller.signal.aborted) return;
          warn(e.message);
          // A service may have been removed or repriced since the page opened.
          if (onAdd) return;
          const latest = await request<Project[]>(url,{signal:controller.signal}).catch(()=>[]);
          const current = latest.find(p=>p.code===project.code);
          if (!controller.signal.aborted && current) setTiers(current.tiers);
        });
    },150);
    return ()=>{window.clearTimeout(timer);controller.abort();};
  },[body,qty,revision,project.code,!!onAdd]);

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
      refresh(n=>n+1);
      setDirty(false);setNotice("已保存");
    } catch(e) {setNotice((e as Error).message);}
    finally {setSaving(false);}
  }
  function add() {
    if (!quote?.total_price || !quote.sku_id || !color || !onAdd) return;
    onAdd({making,making_total:quote.total_price,product_id:quote.sku_id,
      title:quote.title,spec:color,swatch:custom ? undefined : chosen?.hex,unit_id:1,warehouse_id:2,buy_number:qty,price:quote.unit_price,
      price_source:"making",price_policy:"off",is_stock_item:quote.is_stock_item});
  }

  return <fieldset disabled={saving}>
    <div className="pp-layout">
      {!onAdd && <div className="pp-settings">
        <section>
          <Toolbar title="阶梯售价" actions={<Action variant="outline" asChild>
            <a href="/admin/products" target="_blank" rel="noopener noreferrer"><ExternalLink/>去商品库改价</a>
          </Action>}>
            <Badge variant="outline">只读</Badge>
          </Toolbar>
          <p>来自商品库实时售价 · {small ? "含空白泡袋" : "含泡袋及版费，满版含正背"} · 不另收版费</p>
          <table><thead><tr><th>数量（个）</th><th>{small ? "单面" : "满版双面"}</th>{small && <th>正反双面</th>}</tr></thead>
            <tbody>{tiers.map(t=><tr key={t.min_qty}>
              <td>{range(t)}</td>
              {t.services.map(s=><td key={s.sku_no} title={[s.title,s.color].filter(Boolean).join(" · ")}>
                {s.error || s.retail_price == null ? <span role="alert">{s.error || s.sku_no+" 售价不可用"}</span> :
                  <div className="pp-row"><strong>{money(s.retail_price)}</strong><small>{s.sku_no}</small>
                    {quote?.pricing_sku_no===s.sku_no && <Badge>当前</Badge>}</div>}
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
              setAvailable(next);if(!next.includes(style)) setStyle(next[0]);setDirty(true);setNotice("");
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
      </div>}
      <Card className="pp-preview">
        <Toolbar title={<span className="pp-row"><Calculator size={17}/>实时试算</span>}
          actions={<Action variant="ghost" onClick={()=>refresh(n=>n+1)}><RefreshCw/>重算</Action>}/>
        <div><small>袋型</small>
          <Choice label="袋型" value={style || ""} items={available.map(s=>[s,styles[s]])} change={v=>{
            setStyle(v as Style);
            if (small) select(Math.max(0,colors.findIndex(c=>!c.sku_id || project.skus.some(s=>s.id===c.sku_id && s.bag_style===v))));
          }}/>
        </div>
        <div><small>{small ? "空白袋颜色" : "厂家专色"}　{custom ? "" : chosen?.stock_hint || chosen?.note}</small>
          <div className="pp-row">{colors.map((c,i)=><Action key={i}
            disabled={!!c.sku_id && !project.skus.some(s=>s.id===c.sku_id && s.bag_style===style)}
            variant={!custom && chosen===c ? "default":"outline"} aria-pressed={!custom && chosen===c}
            onClick={()=>select(i)}><i style={{background:c.hex}}/>{c.name}</Action>)}
            {!small && config.allow_custom_color && <Action variant={custom ? "default":"outline"} aria-pressed={custom}
              onClick={()=>select(-1)}>自定义专色</Action>}
          </div>
          {custom && <Input placeholder="输入专色名称" value={customName} onChange={e=>setCustom(e.target.value)}/>}
        </div>
        <div><small>印刷面</small>{small ? <div className="pp-row">{[1,2].map(n=>
          <Action key={n} variant={sides===n ? "default":"outline"} aria-pressed={sides===n}
            onClick={()=>setSides(n)}>{n===1 ? "仅正面" : "正反双面"}</Action>)}</div> : <b>满版含正背</b>}</div>
        <div><small>数量（个）{!small && " · "+project.tiers[0].min_qty+" 个起订"}</small>
          <Input type="number" min={1} step={1} aria-label="下单数量" value={Number.isNaN(qty) ? "" : qty}
            onChange={e=>setQty(e.target.valueAsNumber)}/></div>
        <div className="pp-result" aria-live="polite">{quote?.matched_tier ? <>
          <div>命中档位<b>{range(quote.matched_tier)} 个</b></div>
          <div>计价 SKU<b>{quote.pricing_sku_no}</b></div>
          <div>商品库售价<b>{money(quote.unit_price)} / 个</b></div>
          <div>版费<b>{money(quote.plate_fee)}</b></div>
          <div>预估总价<output>{money(quote.total_price)}</output></div>
        </> : warning || quote?.min_qty_warning || "试算中…"}</div>
        {onAdd && small && quote?.matched_tier && !quote.sku_id && <span role="alert">请先为当前颜色关联空白袋 SKU</span>}
        {onAdd && <Action variant="default" disabled={!quote?.total_price || !quote.sku_id || !color} onClick={add}><Plus/>加入本单明细</Action>}
      </Card>
    </div>
  </fieldset>;
}
