import { useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { format } from "date-fns";
import { Check, ChevronDown, ChevronUp, History, PackagePlus, RefreshCw, Search, X } from "lucide-react";
import { request } from "@/api";
import { queryKeys } from "@/lib/admin-query";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Checkbox } from "@/components/ui/checkbox";
import { DatePicker } from "@/components/ui/date-picker";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { ProductSearchInput, ProductVariantButton } from "../sales-create/sales-product-search";
import { resolveColorSwatchHex } from "../sales-create/utils";
import { money, number } from "../suppliers/accounts";
import { giftRoot, GiftUndo } from "./gift-undo";
import { receiptSummary, validQty, validCost, subtotal, unpack } from "./gift-math";
import "./gift-purchases.css";

type Option = { id: number; name: string };
type SKU = {
  id: number; spu_id: number; sku_no: string; title: string; size_label: string; color: string; unit: string;
  cost_price: string | null; supplier_id: number | null; pack: string; stock: string; inventory_policy: string;
};
type Line = {
  id: number; supplier: string; price: string; quantity: string; cases: string;
  saveCost: boolean; saveSupplier: boolean;
};
type Receipt = {
  id: number; doc_no: string; warehouse: string; supplier: string; status: string; date: string;
  total_quantity: string; total_amount: string; cancel_reason: string | null;
  items: { title: string; color: string; quantity: string; unit_cost: string; stock: string | null; posted: string }[];
};
type Overview = { warehouses: Option[]; suppliers: Option[]; products: SKU[]; recent: Receipt[] };
type Result = Pick<Receipt, "id" | "doc_no" | "total_quantity" | "total_amount"> & { supplier_id: number };

const today = () => format(new Date(), "yyyy-MM-dd");
const summary = (p: SKU) => [p.title, p.size_label, p.color].filter(Boolean).join(" · ");
const stock = (p: SKU) => p.inventory_policy === "none" ? "不跟踪库存" : "百鑫库存 " + number(p.stock) + p.unit;
const pack = (p: SKU) => Number(p.pack) > 0 ? number(p.pack) + p.unit + "/件" : "未设件规";
const button = "whitespace-nowrap shrink-0";

function GiftSearch({ products, selected, add }: {
  products: SKU[]; selected: Set<number>; add: (product: SKU) => void;
}) {
  const [query, search] = useState("");
  const [open, setOpen] = useState(false);
  const terms = query.trim().toLowerCase().split(/\s+/);
  const groups = new Map<number, SKU[]>();
  if (open && query.trim()) {
    for (const p of products) {
      const text = (summary(p) + " " + p.sku_no).toLowerCase();
      if (!terms.every(term => text.includes(term))) continue;
      const group = groups.get(p.spu_id);
      if (group) group.push(p);
      else groups.set(p.spu_id, [p]);
    }
  }

  return <div className="gp-search" onKeyDown={event => {
    if (event.key === "Escape") setOpen(false);
  }}>
    <div className="gp-search-bar">
      <Search size={17} />
      <ProductSearchInput value={query} label="搜索礼盒" placeholder="搜索礼盒名称、规格、颜色或编号"
        onChange={value => { search(value); setOpen(true); }} onSearch={() => setOpen(true)} />
      {query && <Button className={button} variant="ghost" size="icon-sm" aria-label="清空搜索"
        onClick={() => search("")}><X /></Button>}
      {query.trim() && <Button className={button} variant="outline" aria-expanded={open}
        onClick={() => setOpen(!open)}>{open ? "收起" : "展开"}</Button>}
    </div>
    {open && query.trim() && <div className="sales-create-product-results" aria-label="礼盒搜索结果">
      {!groups.size && <div className="gp-empty">没有匹配的在售礼盒</div>}
      {Array.from(groups, ([id, variants]) => <article key={id}>
        <strong>{variants[0].title} {variants[0].size_label}</strong>
        <div className="sales-create-variant-list">
          {variants.map(p => <ProductVariantButton key={p.id} spec={p.color || "默认颜色"}
            swatch={resolveColorSwatchHex(p.color)} selected={selected.has(p.id)} selectedLabel="已选"
            disabled={selected.has(p.id)} onSelect={() => add(p)}
            price={Number(p.cost_price) > 0 ? "进货价 " + money(p.cost_price) : "缺进货价"}>
            <span className="gp-detail">{p.sku_no} · {stock(p)} · {pack(p)}</span>
          </ProductVariantButton>)}
        </div>
      </article>)}
    </div>}
  </div>;
}

function Choice({ label, items, value, onChange }: {
  label: string; items: Option[]; value: string; onChange: (value: string) => void;
}) {
  return <Select value={value} onValueChange={onChange}>
    <SelectTrigger aria-label={label}><SelectValue placeholder={"选择" + label} /></SelectTrigger>
    <SelectContent>{items.map((item) =>
      <SelectItem key={item.id} value={String(item.id)}>{item.name}</SelectItem>
    )}</SelectContent>
  </Select>;
}

function LineEditor({ line, sku, suppliers, edit, remove, canEdit }: {
  line: Line; sku: SKU; suppliers: Option[]; edit: (patch: Partial<Line>) => void; remove: () => void; canEdit: boolean;
}) {
  const cents = subtotal(line.quantity, line.price);
  const priced = validCost(line.price);
  const bound = suppliers.some(s => String(s.id) === line.supplier);
  return <div className="gp-line">
    <div className="gp-product">
      <strong>{sku.title}</strong>
      <span>{[sku.size_label, sku.color, sku.sku_no].filter(Boolean).join(" · ")}</span>
      <span>{stock(sku)} · {pack(sku)}</span>
    </div>
    <div className="gp-field gp-supplier">
      <span>厂家 {!bound && <b>缺厂家，请补选</b>}</span>
      <Choice label="厂家" items={suppliers} value={bound ? line.supplier : ""} onChange={(supplier) => edit({ supplier })} />
      {canEdit && <label className="gp-check">
        <Checkbox checked={line.saveSupplier} onCheckedChange={(v) => edit({ saveSupplier: v === true })} />
        顺手保存到商品档案
      </label>}
    </div>
    <div className="gp-field gp-cost">
      <span>进货价 / {sku.unit} {!priced && <b>{line.price ? "单价无效" : "缺进货价"}</b>}</span>
      <Input aria-label="进货价" inputMode="decimal" value={line.price} placeholder="填写单价"
        onChange={(e) => edit({ price: e.target.value })} />
      {canEdit && <label className="gp-check">
        <Checkbox checked={line.saveCost} onCheckedChange={(v) => edit({ saveCost: v === true })} />
        同步更新商品档案进货价
      </label>}
    </div>
    {Number(sku.pack) > 0 ? <label className="gp-field">
      <span>按件换算</span>
      <Input aria-label="件数" inputMode="numeric" placeholder="件数" value={line.cases}
        onChange={(e) => edit({ cases: e.target.value, quantity: unpack(e.target.value, sku.pack) })} />
      {line.cases && !validQty(line.cases) && <b>填正整数</b>}
    </label> : <div className="gp-no-pack" />}
    <label className="gp-field">
      <span>入库{sku.unit}数</span>
      <Input aria-label="入库数量" inputMode="numeric" value={line.quantity}
        onChange={(e) => edit({ quantity: e.target.value, cases: "" })} />
      {!validQty(line.quantity) && <b>填正整数</b>}
    </label>
    <div className="gp-field gp-amount">
      <span>小计</span>
      <strong>{cents ? money(cents / 100) : "—"}</strong>
      {priced && validQty(line.quantity) && (!cents || cents >= 1e12) && <b>请核对金额</b>}
    </div>
    <Button className="gp-remove whitespace-nowrap shrink-0" variant="ghost" size="icon-sm"
      aria-label={"移除" + sku.title} onClick={remove}><X /></Button>
  </div>;
}

export function GiftPurchasePage({ canEdit }: { canEdit: boolean }) {
  const cache = useQueryClient();
  const { data, error, refetch, isFetching } = useQuery({
    queryKey: ["gift-purchases"], queryFn: ({ signal }) => request<Overview>(giftRoot, { signal }),
    refetchOnWindowFocus: true, staleTime: 0, gcTime: 0,
  });
  const [warehouse, setWarehouse] = useState("2");
  const [date, setDate] = useState(today);
  const [note, setNote] = useState("");
  const [lines, setLines] = useState<Line[]>([]);
  const [message, notice] = useState("");
  const [failure, warn] = useState("");
  const [busy, lock] = useState(false);
  const retry = useRef({ payload: "", id: "" });

  if (!data) return error ? <Button variant="outline" onClick={() => refetch()}>{error.message} · 重试</Button> : <p>正在读取礼盒和库存…</p>;
  const { products, suppliers, warehouses, recent } = data;
  const selection = new Map(products.map(p => [p.id, p]));
  const selected = new Set(lines.map(r => r.id));
  const total = lines.reduce((sum, r) => sum + subtotal(r.quantity, r.price), 0);
  const quantity = lines.reduce((sum, r) => sum + (validQty(r.quantity) ? Number(r.quantity) : 0), 0);
  const count = new Set(lines.map(r => r.supplier).filter(Boolean)).size;
  const ready = lines.length && lines.every(r => selection.has(r.id) && suppliers.some(s => String(s.id) === r.supplier)
    && subtotal(r.quantity, r.price) > 0 && subtotal(r.quantity, r.price) < 1e12);
  const enabled = warehouses.some(w => String(w.id) === warehouse);

  function add(p: SKU) {
    setLines(prev => {
      if (prev.some(line => line.id === p.id)) return prev;
      return [...prev, {
        id: p.id, quantity: "1", cases: "",
        price: Number(p.cost_price) > 0 ? String(Number(p.cost_price)) : "",
        supplier: String(p.supplier_id || ""), saveCost: false, saveSupplier: false
      }];
    });
    notice("");
    warn("");
  }

  async function save() {
    if (busy || !ready) return;
    lock(true);
    warn("");
    const payload = { date, warehouse_id: Number(warehouse), note, items: lines.map(r => ({
      sku_id: r.id, supplier_id: Number(r.supplier), unit_cost: r.price, quantity: Number(r.quantity),
      cases: r.cases ? Number(r.cases) : undefined, save_cost: r.saveCost, save_supplier: r.saveSupplier,
    })) };
    const encoded = JSON.stringify(payload);
    if (retry.current.payload !== encoded) {
      retry.current = { payload: encoded, id: Array.from(crypto.getRandomValues(new Uint32Array(4))).join("-") };
    }
    try {
      const docs = await request<Result[]>(giftRoot, { method: "POST", body: JSON.stringify({ ...payload, request_id: retry.current.id }) });
      retry.current.payload = "";
      notice("已入账 " + docs.length + " 单 · " + docs.map(d =>
        suppliers.find(p => p.id === d.supplier_id)?.name + " " + d.doc_no + " " + money(d.total_amount)).join("，"));
      setLines([]);
      setNote("");
      setDate(today());
      void cache.invalidateQueries({ queryKey: queryKeys.inventory.root });
      void cache.invalidateQueries({ queryKey: queryKeys.products.root });
      await refetch();
    } catch (e) {
      warn((e as Error).message);
    } finally {
      lock(false);
    }
  }

  return <section className="gp-page">
    <fieldset disabled={busy}>
      <div className="gp-top">
        <div className="gp-field"><span>入库仓库</span>
          <Choice label="入库仓库" items={warehouses} value={enabled ? warehouse : ""} onChange={setWarehouse} />
          {!enabled && <b>请切换至启用仓库</b>}
        </div>
        <div className="gp-field"><span>进货日期</span>
          <DatePicker value={date} onChange={setDate} />
          {(!date || date > today()) && <b>请选择今天或以前</b>}
        </div>
        <label className="gp-field gp-note"><span>备注</span>
          <Input placeholder="选填，如送货单号" maxLength={500} value={note} onChange={(e) => setNote(e.target.value)} />
        </label>
      </div>
      <div className="gp-section">
        <h2><PackagePlus />进货清单</h2>
        <Button className={button} size="sm" variant="ghost" disabled={isFetching} onClick={() => refetch()}><RefreshCw />刷新库存</Button>
      </div>
      <GiftSearch products={products} selected={selected} add={add} />
      {!lines.length && <div className="gp-empty">搜索并选择礼盒，可连续添加多款</div>}
      {lines.map(r => {
        const sku = selection.get(r.id);
        const remove = () => setLines(prev => prev.filter(l => l.id !== r.id));
        return sku ? <LineEditor key={r.id} sku={sku} line={r} canEdit={canEdit} suppliers={suppliers}
          edit={patch => setLines(prev => prev.map(l => l.id === r.id ? { ...l, ...patch } : l))}
          remove={remove} /> : <Button key={r.id} onClick={remove}>礼盒 #{r.id} 已下架，移除</Button>;
      })}
      <div className="gp-total">
        <span>{lines.length} 款 · {count} 家供货商 · 挂月账</span>
        <strong>共 {number(quantity)} 套　{ready || !lines.length ? money(total / 100) : "待补齐"}</strong>
        <Button className={button} disabled={!ready || busy || !enabled || !date || date > today()} onClick={save}>
          <Check />{busy ? "入账中…" : count > 1 ? "确认入库 · 拆 " + count + " 单" : "确认入库"}
        </Button>
      </div>
    </fieldset>
    {(failure || error) && <b role="alert">{failure || error?.message}</b>}
    {message && <strong role="status">{message}</strong>}
    <div className="gp-section"><h2><History />最近进货记录</h2><span>最近 30 单</span></div>
    {!recent.length && <div className="gp-empty">暂无进货记录</div>}
    {recent.map(d => <RecentReceipt key={d.id} receipt={d} onDone={msg => { notice(msg); void refetch(); }} />)}
  </section>;
}

function RecentReceipt({ receipt, onDone }: { receipt: Receipt; onDone: (message: string) => void }) {
  const [expanded, setExpanded] = useState(false);
  const cancelled = receipt.status !== "confirmed";
  const reason = cancelled ? receipt.cancel_reason : null;
  const detailsId = "gp-details-" + receipt.id;
  const toggle = () => setExpanded(open => !open);

  return <article className={cancelled ? "gp-receipt gp-cancelled" : "gp-receipt"}>
    <div className="gp-recent" onClick={toggle}>
      <div>{receipt.date}<small>{receipt.doc_no}</small></div>
      <div>{receipt.supplier}<small>{receipt.warehouse}</small></div>
      <div className="gp-sum">
        <strong>{money(cancelled ? 0 : receipt.total_amount)}</strong>
        <small>{cancelled ? "原单" : "共"} {number(receipt.total_quantity)} 套</small>
      </div>
      <div className="gp-breakdown">
        <div className="gp-summary">{receiptSummary(receipt.items)}<small>共 {receipt.items.length} 款</small></div>
        <div className="gp-actions">
          <div>{cancelled ? "已撤销" : "已入账"}
            {reason && <small title={reason}>{reason.slice(0, 6)}{reason.length > 6 && "…"}</small>}
          </div>
          <Button className={button} size="sm" variant="ghost" aria-expanded={expanded}
            aria-controls={expanded ? detailsId : undefined} onClick={event => { event.stopPropagation(); toggle(); }}>
            {expanded ? <>收起 <ChevronUp /></> : <>明细 ({receipt.items.length}) <ChevronDown /></>}
          </Button>
          {!cancelled && <div onClick={event => event.stopPropagation()}>
            <GiftUndo id={receipt.id} number={receipt.doc_no} onDone={onDone} />
          </div>}
        </div>
      </div>
    </div>
    {expanded && <div id={detailsId}>
      <small className="gp-mobile-label">{receipt.doc_no}</small>
      {reason && <p>撤销原因 · {reason}</p>}
      <table aria-label={receipt.doc_no + " 进货明细"}>
        <thead><tr>
          <th>礼盒款式</th><th>颜色</th><th>入库数量 × 进货单价</th><th>计入月账</th><th>当前库存</th>
        </tr></thead>
        <tbody>{receipt.items.map((item, index) => <tr key={index}>
          <td>{item.title}</td>
          <td><span className="gp-dot" style={{ backgroundColor: resolveColorSwatchHex(item.color) }} />{item.color}</td>
          <td>{number(item.quantity)} 套 <span>× {money(item.unit_cost)}</span></td>
          <td><span className="gp-mobile-label">计入月账 </span>{money(item.posted)}</td>
          <td>{item.stock == null ? "不跟踪库存" : <><span className="gp-mobile-label">当前库存 </span>{number(item.stock)} 套</>}</td>
        </tr>)}</tbody>
      </table>
    </div>}
  </article>;
}
