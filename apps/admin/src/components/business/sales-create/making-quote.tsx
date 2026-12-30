import { useEffect, useState } from "react";
import { Calculator, Plus, RefreshCw } from "lucide-react";
import { request } from "@/api";
import { labelPrice, validLabelPrice } from "./label-price";
import type { SalesFormLine } from "./types";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Toolbar } from "@/components/layout/toolbar";
import { factoryColors, factoryPriceWarning, matchesBlank, range, type Tier } from "../products/pouch-print";
import { Action, money } from "../products/pouch-controls";
import { styleLabels } from "../products/pouch-print";
import type { Project, UnitTierProject, PouchProject, SpecProject, ServiceSpec } from "../products/pouch-pricing";
import "./making-quote.css";

type Quote = {matched_spec?:ServiceSpec;is_stock_item:number; title:string; sku_id:number|null; matched_tier:Tier|null; unit_price:number; plate_fee:number; total_price:number; min_qty_warning?:string};

function isSpecProject(project:Project): project is SpecProject {
  return "specs" in project.config;
}

export function MakingQuote({project,onAdd,customerId}:{project:Project;customerId?:number;onAdd:(line:SalesFormLine)=>void}) {
  if (isSpecProject(project)) return <SpecQuote project={project} onAdd={onAdd}/>;
  if ("bag_styles" in project && !project.bag_styles.length) return <p role="status">暂无启用的泡袋模板</p>;
  return !("bag_styles" in project) ? <UnitTierQuote customerId={customerId} project={project} onAdd={onAdd}/> : <PouchQuote project={project} onAdd={onAdd}/>;
}

function PouchQuote({project,onAdd}:{project:PouchProject;onAdd:(line:SalesFormLine)=>void}) {
  const {config,bag_styles:available} = project;
  const styles = styleLabels(project.models);
  const {uses_store_blank_bag:small,supports_sides_pricing:sided} = project;
  const [revision,refresh] = useState(0);
  const [style,setStyle] = useState(project.bag_styles[0]);
  const [selection, select] = useState<number|"none"|"custom">(small ? 0 : "none");
  const [customName,setCustom] = useState("");
  const factory = project.code==="pouch_hotstamp_factory";
  const [ink,setInk] = useState<typeof factoryColors[number]>(factoryColors[0]);
  const [sides, setSides] = useState(1);
  const [qty, setQty] = useState(Math.max(small ? 500 : 1,config.tiers[0].min_qty));
  const colors = config.colors;
  const custom = !small && config.allow_custom_color && selection==="custom";
  const chosen = typeof selection==="number" ? colors[selection] : undefined;
  const color = custom ? customName.trim() : chosen?.name ?? "";
  const making = {project_code:project.code,bag_style:style,color_name:color,sides:sided?sides:2,qty,...(factory && {color_count:ink.count})};
  const {quote,warning} = useQuote(JSON.stringify(making),qty,revision);
  const priceWarning = factory && quote?.matched_tier && factoryPriceWarning(quote.matched_tier,ink);
  const ready = !priceWarning && quote?.matched_tier && quote.unit_price>0 && quote.total_price>0
    && (!small || quote.sku_id) && (selection==="none" || !!color);
  function add() {
    if (!ready || !quote) return;
    onAdd({making,making_total:quote.total_price,product_id:quote.sku_id ?? 0,
      title:quote.title,spec:styles[style] ?? style,swatch:custom ? undefined : chosen?.hex,unit_id:1,warehouse_id:2,buy_number:qty,price:quote.unit_price,
      price_source:"making",price_policy:"off",is_stock_item:quote.is_stock_item});
  }

  return <div className="pp-page pp-manual">
    <Card className="pp-preview">
      <Toolbar title={<span className="pp-row"><Calculator size={17}/>实时试算</span>}
        actions={<Action variant="ghost" onClick={()=>refresh(n=>n+1)}><RefreshCw/>重算</Action>}/>
      <div><small>袋型　{project.models[style]?.dimensions_mm?.join(" × ")}{project.models[style]?.dimensions_mm && " mm"}</small>
        <div className="pp-style-options" role="group" aria-label="袋型">
          {available.map(v=>
            <Action key={v} variant={style===v ? "default":"outline"} aria-pressed={style===v} onClick={()=>{
              setStyle(v);
              if (small && !matchesBlank(project.skus,chosen?.sku_id,v))
                select(Math.max(0,colors.findIndex(c=>matchesBlank(project.skus,c.sku_id,v))));
            }}>{styles[v] ?? v}</Action>)}
        </div>
      </div>
      <div><small>{small ? "空白袋颜色" : "厂家专色"}　{custom ? "" : chosen?.stock_hint || chosen?.note}</small>
        <div className="pp-row">
          {!small && <Action variant={selection==="none" ? "default":"outline"} aria-pressed={selection==="none"}
            onClick={()=>select("none")}>无专色</Action>}
          {colors.map((c,i)=><Action key={i}
          disabled={!matchesBlank(project.skus,c.sku_id,style)}
          variant={!custom && chosen===c ? "default":"outline"} aria-pressed={!custom && chosen===c}
          onClick={()=>select(i)}><i style={{background:c.hex}}/>{c.name}</Action>)}
          {!small && config.allow_custom_color && <Action variant={custom ? "default":"outline"} aria-pressed={custom}
            onClick={()=>select("custom")}>自定义专色</Action>}
        </div>
        {custom && <Input placeholder="输入专色名称" value={customName} onChange={e=>setCustom(e.target.value)}/>}
      </div>
      {factory ? <div><small>烫色数</small>
        <div className="pp-row pp-ink-count" role="group" aria-label="烫色数">{factoryColors.map(option=>
          <Action key={option.count} variant={ink===option ? "default":"outline"} aria-pressed={ink===option}
            onClick={()=>setInk(option)}>{option.label}</Action>)}</div>
      </div> : <div><small>印刷面</small>{sided ? <div className="pp-row">{[1,2].map(n=>
        <Action key={n} variant={sides===n ? "default":"outline"} aria-pressed={sides===n}
          onClick={()=>setSides(n)}>{n===1 ? "单面" : "正反双面"}</Action>)}</div> : <b>不分单双面</b>}</div>}
      <div><small>数量（个）{!small && " · "+config.tiers[0].min_qty+" 个起订"}</small>
        <Input type="number" min={1} step={1} aria-label="下单数量" value={Number.isNaN(qty) ? "" : qty}
          onChange={e=>setQty(e.target.valueAsNumber)}/></div>
      <div className="pp-result" aria-live="polite">{priceWarning || (quote?.matched_tier && quote.unit_price>0 ? <>
        <div>命中档位<b>{range(quote.matched_tier)} 个</b></div>
        <div>加工服务单价<b>{money(quote.unit_price)} / 个</b></div>
        <div>版费<b>{money(quote.plate_fee)}</b></div>
        <div>预估总价<output>{money(quote.total_price)}</output></div>
      </> : warning || quote?.min_qty_warning || (quote?.matched_tier ? "该工艺暂未设置单价，请先在加工服务页设置价格" : "试算中…"))}</div>
      {small && quote?.matched_tier && !quote.sku_id && <span role="alert">请先为当前颜色关联空白袋 SKU</span>}
      <Action variant="default" disabled={!ready} onClick={add}><Plus/>加入本单明细</Action>
    </Card>
  </div>;
}


function useQuote(body:string,qty:number,revision:number,tea=false) {
  const [quote,setQuote] = useState<Quote>();
  const [warning,warn] = useState("");
  useEffect(()=>{
    setQuote(undefined);warn("");
    if (!Number.isFinite(qty) || qty<=0 || (!tea && !Number.isSafeInteger(qty))) {
      warn(tea ? "请填写大于 0 的数量" : "请填写正整数数量");return;
    }
    const controller=new AbortController();
    const timer=window.setTimeout(()=>{
      request<Quote>("/api/making/quote",{method:"POST",body,signal:controller.signal})
        .then(r=>{
          if (controller.signal.aborted) return;
          setQuote(r);
        })
        .catch(e=>{if (!controller.signal.aborted) warn(e.message);});
    },150);
    return ()=>{window.clearTimeout(timer);controller.abort();};
  },[body,qty,revision,tea]);

  return {quote,warning};
}

function UnitTierQuote({project,onAdd,customerId}:{project:UnitTierProject;customerId?:number;onAdd:(line:SalesFormLine)=>void}) {
  const tea = project.code!=="label_print";
  const service = tea ? "包茶" : project.name;
  const {unit,tiers,note:description} = project.config;
  const [qty,setQty] = useState(tiers[0].min_qty || 1);
  const [note,setNote] = useState("");
  const [history,setHistory] = useState<number|null>();
  const [historyError,setHistoryError] = useState(false);
  const [choice,setChoice] = useState<"tier"|{manual:string}>();
  useEffect(()=>{
    if (tea || !customerId) return;
    const controller = new AbortController();
    request<{price:number|null}>(`/api/sales/price-preview?customer_id=${customerId}&project_code=label_print`,{signal:controller.signal})
      .then(data=>{ if (!controller.signal.aborted) setHistory(data.price); })
      .catch(()=>{ if (!controller.signal.aborted) { setHistoryError(true); setHistory(null); } });
    return ()=>controller.abort();
  },[customerId,tea]);
  const tier = [...tiers].reverse().find(t=>qty>=t.min_qty)?.unit_price ?? 0;
  const {value,source} = labelPrice(choice,history,tier);
  const pending = !tea && customerId && history === undefined && !choice;
  const invalid = !tea && source !== "tier" && !validLabelPrice(value);
  const making = {project_code:project.code,qty,unit,...(!tea && source !== "tier" && {unit_price:Number(value)})};
  const {quote,warning} = useQuote(JSON.stringify(making),invalid || pending ? NaN : qty,0,tea);
  const ready = !invalid && !pending && quote?.matched_tier && quote.unit_price > 0 && quote.total_price > 0;
  function add() {
    if (!ready || !quote) return;
    onAdd({making:{...making,note},making_total:quote.total_price,product_id:0,title:quote.title,
      spec:note,unit_id:1,unit_name:unit,warehouse_id:2,buy_number:qty,price:quote.unit_price,
      price_source:"making",price_policy:"off",is_stock_item:0});
  }
  return <div className="pp-page pp-manual">
    <Card className="pp-preview">
      {description && <p>{description}</p>}
      <div><small>数量（{unit}）</small>
        <Input aria-label={service+"数量"} type="number" min={tea ? .001 : 1} step={tea ? .001 : 1} value={Number.isFinite(qty) ? qty : ""}
          onChange={e=>setQty(e.target.valueAsNumber)}/></div>
      {!tea && <div>
        <small>标签单价（元/{unit}）</small>
        <div className="pp-label-price">
          <Input aria-label={`标签单价（元/${unit}）`} inputMode="decimal" value={pending ? "" : value}
            aria-invalid={invalid} onChange={e=>setChoice({manual:e.target.value})}/>
          <Action variant="outline" onClick={()=>setChoice("tier")}>恢复阶梯价</Action>
        </div>
        <small aria-live="polite">{pending ? "正在查询客户上次成交价…" :
          source === "history" ? `已带入该客户上次成交价 ${money(Number(value))}（默认阶梯价 ${money(tier)}）` :
          source === "manual" ? `自定义单价 · 默认阶梯价 ${money(tier)}` :
          (historyError ? "历史价查询失败，" : "")+"单价随数量自动调整"}</small>
      </div>}
      <div><small>备注（选填）</small>
        <Input aria-label={service+"备注"} placeholder={"填写"+service+"要求"} value={note} maxLength={500} onChange={e=>setNote(e.target.value)}/></div>
      <div className="pp-result" aria-live="polite">{pending ? "查询中…" : invalid ? "请输入大于 0 的单价，最多两位小数" : ready && quote?.matched_tier ? <>
        <div>命中档位<b>{quote.matched_tier.max_qty == null
          ? quote.matched_tier.min_qty+" "+unit+(tea ? "起" : "及以上")
          : range(quote.matched_tier)+" "+unit}</b></div>
        {tea && <div>{service}单价<b>{money(quote.unit_price)} / {unit}</b></div>}
        <div>预估总价<output>{money(quote.total_price)}</output></div>
      </> : warning || quote?.min_qty_warning || (quote?.matched_tier ? project.name+"暂未设置单价，请先在加工服务页设置价格" : "试算中…")}</div>
      <small>仅加入销售单，不扣库存，不会自动创建{tea ? "包茶" : ""}工单。</small>
      <Action variant="default" disabled={!ready} onClick={add}><Plus/>加入本单明细</Action>
    </Card>
  </div>;
}

function SpecQuote({project,onAdd}:{project:SpecProject;onAdd:(line:SalesFormLine)=>void}) {
  const {unit,specs,note:description} = project.config;
  const [spec,setSpec] = useState(specs[0]);
  const [qty,setQty] = useState(1);
  const [note,setNote] = useState("");
  const making = {project_code:project.code,spec_code:spec.code,spec_name:spec.name,qty,unit};
  const {quote,warning} = useQuote(JSON.stringify(making),qty,0);
  const ready = spec.unit_price>0 && quote?.matched_spec?.code===spec.code && quote.unit_price>0 && quote.total_price>0;
  function add() {
    if (!ready || !quote) return;
    onAdd({making:{...making,note},making_total:quote.total_price,product_id:0,title:quote.title,
      spec:note,unit_id:1,unit_name:unit,warehouse_id:2,buy_number:qty,price:quote.unit_price,
      price_source:"making",price_policy:"off",is_stock_item:0});
  }
  return <div className="pp-page pp-manual">
    <Card className="pp-preview">
      {description && <p>{description}</p>}
      <div><small>{project.name}规格</small>
        <div className="pp-row">{specs.map(s=><Action key={s.code} variant={s===spec ? "default" : "outline"}
          aria-pressed={s===spec} onClick={()=>setSpec(s)}>{s.name} · {s.unit_price>0 ? money(s.unit_price) : "待设价"}</Action>)}</div>
      </div>
      <div><small>数量（{unit}）</small>
        <Input aria-label={project.name+"数量"} type="number" min={1} step={1} value={Number.isFinite(qty) ? qty : ""}
          onChange={e=>setQty(e.target.valueAsNumber)}/></div>
      <div><small>备注（选填）</small>
        <Input aria-label={project.name+"备注"} placeholder={"填写"+project.name+"要求"} value={note} maxLength={500} onChange={e=>setNote(e.target.value)}/></div>
      <div className="pp-result" aria-live="polite">
        <div>选中规格<b>{spec.name}</b></div>
        {ready && quote ? <>
          <div>{project.name}单价<b>{money(quote.unit_price)} / {unit}</b></div>
          <div>预估总价<output>{money(quote.total_price)}</output></div>
        </> : spec.unit_price<=0 ? <span role="alert">该规格暂未设置单价，请先在加工服务页设置价格</span> : warning || "试算中…"}
      </div>
      <small>仅加入销售单，不扣库存，不会自动创建工单。</small>
      <Action variant="default" disabled={!ready} onClick={add}><Plus/>加入本单明细</Action>
    </Card>
  </div>;
}
