import { useEffect, useState } from "react";
import { Calculator, Plus, RefreshCw } from "lucide-react";
import { request } from "@/api";
import type { SalesFormLine } from "./types";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Toolbar } from "@/components/layout/toolbar";
import { range, type Tier } from "../products/pouch-print";
import { Action, Choice, styles, money, type Style } from "../products/pouch-controls";
import type { Project } from "../products/pouch-pricing";
import "./making-quote.css";

type Quote = {is_stock_item:number; pricing_sku_no:string; title:string; sku_id:number|null; matched_tier:Tier|null; unit_price:number; plate_fee:number; total_price:number; min_qty_warning?:string};

export function MakingQuote({project,onAdd}:{project:Project;onAdd:(line:SalesFormLine)=>void}) {
  const {config,bag_styles:available} = project;
  const small = project.code==="pouch_hotstamp_small";
  const [revision,refresh] = useState(0);
  const [style,setStyle] = useState(project.bag_styles[0]);
  const [selection, select] = useState(0);
  const [customName,setCustom] = useState("");
  const [sides, setSides] = useState(1);
  const [qty, setQty] = useState(small ? 500 : project.tiers[0].min_qty);
  const [quote,setQuote] = useState<Quote>();
  const [warning,warn] = useState("");
  const colors = config.colors;
  const custom = !small && config.allow_custom_color && (selection===-1 || !colors.length);
  const chosen = colors[selection] ?? colors[0];
  const color = custom ? customName.trim() : chosen?.name ?? "";
  const making = {project_code:project.code,bag_style:style,color_name:color,sides:small?sides:2,qty};
  const body = JSON.stringify(making);
  useEffect(()=>{
    setQuote(undefined);warn("");
    if (!Number.isSafeInteger(qty) || qty<1) {warn("请填写正整数数量");return;}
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
  },[body,qty,revision]);

  function add() {
    if (!quote?.total_price || !quote.sku_id || !color) return;
    onAdd({making,making_total:quote.total_price,product_id:quote.sku_id,
      title:quote.title,spec:color,swatch:custom ? undefined : chosen?.hex,unit_id:1,warehouse_id:2,buy_number:qty,price:quote.unit_price,
      price_source:"making",price_policy:"off",is_stock_item:quote.is_stock_item});
  }

  return <div className="pp-page pp-manual">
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
      {small && quote?.matched_tier && !quote.sku_id && <span role="alert">请先为当前颜色关联空白袋 SKU</span>}
      <Action variant="default" disabled={!quote?.total_price || !quote.sku_id || !color} onClick={add}><Plus/>加入本单明细</Action>
    </Card>
  </div>;
}
