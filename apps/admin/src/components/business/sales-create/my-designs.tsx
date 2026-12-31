import { useEffect, useState } from "react";
import { ArrowRight, Check, FileImage, LayoutGrid, List, LockKeyhole, Search, ZoomIn } from "lucide-react";
import { api, request } from "@/api";
import type { CustomerItem } from "@/types";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { groupKey, previewMembers, selectDesigns, type Design } from "./design-state";
import type { SalesDraft, SalesDraftSession } from "./sales-draft-state";
import type { SalesFormLine } from "./types";
import { DesignSheet, type SheetData } from "../../../../design-sheet.jsx";
import "./my-designs.css";

const base = "/api/my-designs";
const compact = "whitespace-nowrap shrink-0";
const tabs = ["全部", "已确认 · 待开单", "待确认", "已开单"] as const;
function pending(d: Design) {
  return !d.sales_no && !d.confirmations.length;
}
function action(items: Design[]) {
  if (items.length === 1) return items.some(pending) ? "核准并开单" : "一键开单";
  return items.some(pending) ? "核准并合并开单" : "一键合并开单";
}
function warnings(d: Design) {
  if (d.sales_no) return "";
  return [
    !d.customer_id && "缺客户",
    d.previous && `V${d.previous.seq} 已开 · V${d.seq} 待核对`,
    d.requires_manual_sku && "自定义礼盒手选 SKU",
    !d.planned_quantity && "数量待填",
    (!d.faces.length || d.faces.some((f) => !d.artwork_urls[f.key])) && "缺永久图",
  ]
    .filter(Boolean)
    .join(" · ");
}

function requestId() {
  return Array.from(crypto.getRandomValues(new Uint8Array(16)), (x) => x.toString(16).padStart(2, "0")).join(
    "",
  );
}

type Prepared = Design & {
  product?: {
    id: number;
    spu_id: number;
    unit_id: number;
    unit_name: string;
    title: string;
    color: string;
    sku_no: string;
    purchase_policy: string;
    case_pack_qty: string;
    retail_price: number;
    is_stock_item: number;
  };
  line?: SalesFormLine;
};

function eligible(item: Design, admin: boolean) {
  return Boolean(item.customer_id && !item.sales_no && (admin || !item.previous));
}

async function prefill(items: Design[], defaults: SalesDraft): Promise<SalesDraft> {
  const refs = items.map(({ order_id, version_id }) => ({ order_id, version_id }));
  const [data, warehouses] = await Promise.all([
    request<{ items: Prepared[]; customer: CustomerItem }>(base + "/prefill", {
      method: "POST",
      body: JSON.stringify({ items: refs }),
    }),
    api.warehouses(),
  ]);
  const warehouse_id = Number(
    (warehouses.list.find((w) => Number(w.is_default_sales)) || warehouses.list[0])?.id,
  );
  if (!warehouse_id) throw Error("请先启用销售仓库");
  const monthly = Number(data.customer.is_monthly_customer);
  const pendingDesigns: Design[] = [];
  const lines: SalesFormLine[] = [];
  for (const { product, line, ...design } of data.items) {
    const common = { warehouse_id, design, teaPacking: design.tea_packing, screenPrint: design.screen_print };
    if (line) lines.push({ ...line, ...common });
    else if (product) {
      const preview = await api.pricePreview(
        data.customer.id,
        product.id,
        design.planned_quantity || 1,
        product.unit_id,
      );
      lines.push({
        ...common,
        product_id: product.id,
        spu_id: product.spu_id,
        unit_id: product.unit_id,
        unit_name: product.unit_name,
        title: product.title,
        spec: product.color || "",
        coding: product.sku_no,
        buy_number: design.planned_quantity || 0,
        is_stock_item: product.is_stock_item,
        purchase_policy: product.purchase_policy,
        case_pack_qty: product.case_pack_qty,
        price: Number(preview.price ?? product.retail_price ?? 0),
        price_source: preview.source,
        price_policy: preview.effective_policy,
        suggested_history_price: preview.history?.price,
        price_reference_item_id: preview.price_reference_item_id,
        price_warning: preview.warnings?.join("；"),
      });
    } else pendingDesigns.push(design);
  }
  return {
    ...defaults,
    selectedCustomer: data.customer,
    customerKeyword: data.customer.name || "",
    defaultWarehouseId: warehouse_id,
    lineQty: pendingDesigns[0]?.planned_quantity || 1,
    payStatus: monthly ? "monthly" : "paid",
    payType: monthly ? "monthly" : "wechat",
    lines,
    pendingDesigns,
    designRequestId: requestId(),
    confirmNewVersion: items.some((i) => !!i.previous),
  };
}

function Filter({
  label,
  value,
  options,
  change,
}: {
  label: string;
  value: string;
  options: Record<string, string>;
  change: (v: string) => void;
}) {
  return (
    <Select value={value} onValueChange={change}>
      <SelectTrigger aria-label={label}>
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        <SelectItem value="all">{label}</SelectItem>
        {Object.entries(options).map(([v, t]) => (
          <SelectItem key={v} value={v}>
            {t}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

export function MyDesigns({
  admin,
  session,
  defaults,
  onImport,
}: {
  admin: boolean;
  session: SalesDraftSession;
  defaults: () => SalesDraft;
  onImport: () => void;
}) {
  const [items, setItems] = useState<Design[]>();
  const [error, setError] = useState("");
  const [keyword, setKeyword] = useState("");
  const [customer, setCustomer] = useState("all");
  const [tab, setTab] = useState<number>(() => {
    const stage = new URLSearchParams(location.search).get("stage");
    return stage === "ready" ? 1 : stage === "billed" ? 3 : stage === "confirmed" ? 4 : 0;
  });
  const [list, setList] = useState(false);
  const [sheet, setSheet] = useState<SheetData>();
  const [sheetError, setSheetError] = useState("");
  const [approvalKeys] = useState(() => new Map<string, string>());
  const [selected, setSelected] = useState<Design[]>([]);
  const [review, setReview] = useState<Design[]>();
  const [busy, setBusy] = useState(false);
  const [preview, setPreview] = useState<Design>();
  useEffect(() => {
    if (!preview) return;
    const controller = new AbortController();
    const path = base + "/" + preview.order_id + "/" + preview.version_id + "/preview";
    request<SheetData>(path, { signal: controller.signal })
      .then((data) => { if (!controller.signal.aborted) setSheet(data); })
      .catch((e) => { if (!controller.signal.aborted) setSheetError(e.message); });
    return () => controller.abort();
  }, [preview]);
  function openSheet(item: Design) {
    setSheet(undefined);
    setSheetError("");
    setPreview(item);
  }
  const [lifecycle] = useState(() => ({ active: true }));
  useEffect(() => {
    lifecycle.active = true;
    const controller = new AbortController();
    request<{ items: Design[] }>(base, { signal: controller.signal })
      .then((data) => setItems(data.items))
      .catch((e) => {
        if (!controller.signal.aborted) setError(e.message);
      });
    return () => {
      lifecycle.active = false;
      controller.abort();
    };
  }, []);
  const counts = tabs.map(() => 0);
  const visible: Design[] = [];
  const groups = new Map<string, { count: number; enabled: Design[]; selected: number }>();
  const selectedSet = new Set(selected);
  const customers: Record<string, string> = {};
  for (const d of items || []) {
    customers[String(d.customer_id)] = d.customer;
    if (customer !== "all" && String(d.customer_id) !== customer) continue;
    if (
      ![
        d.customer,
        d.title,
        d.product_code,
        d.product_name,
        d.number,
        d.sales_no,
        d.designer,
        d.publish_group_id,
      ]
        .join(" ")
        .toLowerCase()
        .includes(keyword.trim().toLowerCase())
    )
      continue;
    const status = d.sales_no ? 3 : pending(d) ? 2 : 1;
    counts[0]++;
    counts[status]++;
    if (tab === 4 ? !d.confirmations.length : tab && tab !== status) continue;
    visible.push(d);
    if (!d.publish_group_id) continue;
    const key = groupKey(d);
    const group = groups.get(key) ?? { count: 0, enabled: [] as Design[], selected: 0 };
    group.count++;
    if (eligible(d, admin)) {
      group.enabled.push(d);
      if (selectedSet.has(d)) group.selected++;
    }
    groups.set(key, group);
  }
  const siblings = preview ? previewMembers(visible, preview) : [];
  const batch = siblings.filter(d => eligible(d, admin));
  function orderFromSheet(rows: Design[]) {
    setPreview(undefined);
    start(rows);
  }
  const chosen = selected.filter((d) => visible.includes(d));
  function choose(batch: Design[], checked: boolean) {
    setSelected(selectDesigns(chosen, batch, checked));
  }
  async function start(batch: Design[], approved = false) {
    const state = session.getSnapshot();
    if (state.submitting || state.needsSubmissionReview) {
      setError("开单页有进行中或待核对的提交，请先处理。");
      return;
    }
    if (!approved && (state.hasDraft || batch.some(pending) || batch.some((d) => d.previous))) {
      setReview(batch);
      return;
    }
    const revision = session.getRevision();
    setBusy(true);
    setError("");
    try {
      const unconfirmed = batch.filter(pending);
      if (unconfirmed.length) {
        const items = unconfirmed.map(({ order_id, version_id }) => ({ order_id, version_id }));
        const key = JSON.stringify(items);
        const request_id = approvalKeys.get(key) || requestId();
        approvalKeys.set(key, request_id);
        await request(base + "/approve-order", {
          method: "POST",
          body: JSON.stringify({ request_id, customer_id: batch[0].customer_id, items }),
        });
        if (!lifecycle.active) return;
        setItems((rows) =>
          rows?.map((d) => (unconfirmed.includes(d) ? { ...d, confirmations: ["internal"] } : d)),
        );
        setSelected([]);
      }
      const next = await prefill(batch, defaults());
      if (!lifecycle.active) return;
      if (!session.importDesigns(next, revision)) throw Error("开单草稿已变化，请重新核对");
      onImport();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <section className="my-designs">
      <div className="design-toolbar">
        <div className="design-tabs">
          {tab === 4 && <Button size="sm" variant="ghost" className={compact} aria-pressed>已确认</Button>}
          {tabs.map((label, index) => (
            <Button
              key={label}
              variant="ghost"
              size="sm"
              className={compact}
              aria-pressed={tab === index}
              onClick={() => setTab(index)}
            >
              {label}
              <span>{counts[index]}</span>
            </Button>
          ))}
        </div>
        <label className="design-search">
          <Search size={16} />
          <Input
            value={keyword}
            placeholder="搜索款式、编码或单号"
            onChange={(e) => setKeyword(e.target.value)}
          />
        </label>
        <Filter label="全部客户" options={customers} value={customer} change={setCustomer} />
        <div className="design-views">
          {["画廊卡片", "精简列表"].map((label, i) => (
            <Button
              key={label}
              variant="ghost"
              size="icon-sm"
              className={compact}
              aria-label={label}
              title={label}
              aria-pressed={list === !!i}
              onClick={() => setList(!!i)}
            >
              {i ? <List /> : <LayoutGrid />}
            </Button>
          ))}
        </div>
      </div>
      {error && (
        <p role="alert" className="form-error">
          {error}
        </p>
      )}
      {!items && !error && <p>正在读取设计稿…</p>}
      {items && !visible.length && <p>没有匹配的设计稿</p>}
      {!!visible.length && (
        <div className={list ? "design-list" : "design-grid"}>
          {visible.map((d) => {
            const batch = groups.get(groupKey(d));
            const all = !!batch?.selected && batch.selected === batch.enabled.length;
            const warning = warnings(d);
            const selected = selectedSet.has(d);
            return (
              <article key={d.version_id} className="design-card" data-selected={selected}>
                <header>
                  <Checkbox
                    aria-label={"选择 " + d.title}
                    checked={selected}
                    disabled={busy || !eligible(d, admin)}
                    onCheckedChange={(v) => choose([d], !!v)}
                  />
                  <strong title={d.customer}>{d.customer}</strong>
                  <Badge variant="outline" className="design-status">
                    {d.sales_no ? (
                      "已开单"
                    ) : pending(d) ? (
                      "待确认"
                    ) : (
                      <>
                        <Check />
                        {d.confirmations.includes("customer") ? "客户已确认" : "软件已确认"}
                      </>
                    )}
                  </Badge>
                </header>
                <Button
                  className={"design-cover " + compact}
                  variant="ghost"
                  disabled={!d.faces.length}
                  onClick={() => openSheet(previewMembers(visible, d)[0])}
                  aria-label={"预览 " + d.title}
                >
                  {d.faces.length ? (
                    <>
                      <img alt={d.title} loading="lazy" src={d.faces[0].url + "?thumbnail=1"} />
                      <span>
                        <ZoomIn />
                        点击查看大图
                      </span>
                    </>
                  ) : (
                    <FileImage />
                  )}
                </Button>
                <div className="design-name">
                  <div>
                    <strong>
                      {d.title} <Badge variant="outline">V{d.seq}</Badge>
                    </strong>
                    {batch && batch.count > 1 && (
                      <Button
                        size="sm"
                        variant="outline"
                        className={"design-batch " + compact}
                        aria-pressed={all}
                        disabled={busy || !batch.enabled.length}
                        onClick={() => choose(batch.enabled, !all)}
                      >
                        {all && <Check />}同批 {batch.count} 款
                      </Button>
                    )}
                  </div>
                  <div>
                    {d.product_name || d.product_code}
                    {d.planned_quantity
                      ? " · " + d.planned_quantity + " " + (d.planned_unit || "件")
                      : ""}{" "}
                    <Badge variant="outline">
                      {d.kind === "pouch" ? "泡袋加工" : d.screen_print ? "礼盒 UV · 提袋丝印" : "礼盒 UV"}
                    </Badge>
                  </div>
                  {warning && <small>{warning}</small>}
                </div>
                <footer>
                  <span>
                    {d.designer} · {new Date(d.published_at).toLocaleDateString("zh-CN")}
                    {d.sales_no && <code>{d.sales_no}</code>}
                  </span>
                  <Button
                    className={compact}
                    size="sm"
                    variant={d.sales_no ? "outline" : "default"}
                    disabled={busy || !eligible(d, admin)}
                    onClick={() => start([d])}
                  >
                    {d.sales_no ? (
                      <>
                        <LockKeyhole />
                        已锁定
                      </>
                    ) : (
                      action([d])
                    )}
                  </Button>
                </footer>
              </article>
            );
          })}
        </div>
      )}
      {!!chosen.length && (
        <aside className="design-selection">
          <strong>
            已选 {chosen.length} 款（{chosen[0].customer}）
          </strong>
          <Button
            className={compact}
            disabled={busy}
            size="sm"
            variant="ghost"
            onClick={() => setSelected([])}
          >
            取消选择
          </Button>
          <Button
            className={compact}
            disabled={busy}
            size="sm"
            variant="outline"
            onClick={() => start(chosen)}
          >
            {action(chosen)}
            <ArrowRight />
          </Button>
        </aside>
      )}
      <Dialog open={!!preview} onOpenChange={() => setPreview(undefined)}>
        <DialogContent className="design-lightbox" aria-describedby={undefined}
          onEscapeKeyDown={event => {
            if (document.querySelector(".sheet-zoom[open]")) event.preventDefault();
          }}>
          <DialogTitle className="sj-sr-only">{preview?.title} · V{preview?.seq}</DialogTitle>
          {preview && sheet ? (
            <DesignSheet key={preview.version_id} data={sheet} actions={<>
              {siblings.length > 1 && (
                <Select value={preview.version_id} onValueChange={id => {
                  const next = siblings.find(d => d.version_id === id);
                  if (next) openSheet(next);
                }}>
                  <SelectTrigger aria-label="同批款式" title={preview.title} className={"sheet-batch " + compact}>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent className="sheet-options">
                    {siblings.map(d => <SelectItem key={d.version_id} value={d.version_id}>{d.title}</SelectItem>)}
                  </SelectContent>
                </Select>
              )}
              {batch.length > 1 && (
                <Button variant="outline" className={compact} disabled={busy} onClick={() => orderFromSheet(batch)}>
                  {action(batch)}（{batch.length} 款）
                </Button>
              )}
              <Button className={compact} disabled={busy || !eligible(preview, admin)}
                onClick={() => orderFromSheet([preview])}>
                {preview.sales_no ? "已锁定" : action([preview])}
              </Button>
            </>} />
          ) : <p role="status">{sheetError || "正在读取设计稿…"}</p>}
        </DialogContent>
      </Dialog>
      <AlertDialog open={!!review} onOpenChange={() => setReview(undefined)}>
        <AlertDialogContent className="design-review">
          <AlertDialogHeader>
            <AlertDialogTitle>{review?.some(pending) ? action(review) : "核对导入的设计稿"}</AlertDialogTitle>
            <AlertDialogDescription>
              {review?.some(pending) && (
                <span className="design-notice">
                  将为{review[0].customer}的 {review.filter(pending).length}{" "}
                  款待确认稿执行内部核准，标记为软件已确认。这与客户小程序签认不同，不会生成客户签认回执。确认后将直接带入开单预填页。
                </span>
              )}
              {session.getSnapshot().hasDraft && "开单页已有未保存的草稿。继续将覆盖原草稿。"}
              {review
                ?.filter((d) => d.previous)
                .map((d) => (
                  <span className="design-warning" key={d.order_id}>
                    {d.title} 的 V{d.previous?.seq} 已开 {d.previous?.sales_no}。确认 V{d.seq}{" "}
                    另开将再次扣库存。
                  </span>
                ))}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel className={compact}>取消并保留</AlertDialogCancel>
            <AlertDialogAction className={compact} onClick={() => review && start(review, true)}>
              {review?.some(pending)
                ? "确认核准并开单"
                : review?.some((d) => d.previous)
                  ? "确认新版另开"
                  : "覆盖并导入"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </section>
  );
}
