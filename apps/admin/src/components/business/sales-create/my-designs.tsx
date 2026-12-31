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
import { groupKey, type Design } from "./design-state";
import type { SalesDraft, SalesDraftSession } from "./sales-draft-state";
import type { SalesFormLine } from "./types";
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
  const [tab, setTab] = useState<number>(0);
  const [list, setList] = useState(false);
  const [face, setFace] = useState(0);
  const [approvalKeys] = useState(() => new Map<string, string>());
  const [selected, setSelected] = useState<Design[]>([]);
  const [review, setReview] = useState<Design[]>();
  const [busy, setBusy] = useState(false);
  const [preview, setPreview] = useState<Design>();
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
  const groups = new Map<string, Design[]>(),
    customers: Record<string, string> = {};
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
    if (tab && tab !== status) continue;
    const key = groupKey(d);
    groups.set(key, [...(groups.get(key) || []), d]);
  }
  const visible = [...groups.values()].flat();
  const chosen = selected.filter((d) => visible.includes(d));
  function choose(batch: Design[], checked: boolean) {
    const others = chosen.filter((i) => i.customer_id === batch[0]?.customer_id && !batch.includes(i));
    setSelected(checked ? [...others, ...batch] : others);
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
      {[...groups.entries()].map(([key, batch]) => {
        const first = batch[0],
          enabled = batch.filter((d) => eligible(d, admin));
        const count = enabled.filter((d) => chosen.includes(d)).length;
        const all = count === enabled.length;
        return (
          <section key={key} className="design-group">
            <header>
              <Checkbox
                aria-label={"全选 " + first.customer + " " + (first.publish_group_id || first.number)}
                disabled={!enabled.length || busy}
                checked={!!count && (all || "indeterminate")}
                onCheckedChange={(v) => choose(enabled, !!v)}
              />
              <strong>{first.customer}</strong>
              <Badge variant="outline">
                {first.publish_group_id || "单款"} · {batch.length} 款
              </Badge>
              {enabled.length > 1 && (
                <div className="design-actions">
                  <Button
                    className={compact}
                    variant="ghost"
                    size="sm"
                    disabled={busy}
                    onClick={() => choose(enabled, !all)}
                  >
                    {all ? "取消全选" : "全选本批"}
                  </Button>
                  <Button
                    className={compact}
                    variant="outline"
                    size="sm"
                    disabled={busy}
                    onClick={() => start(enabled)}
                  >
                    {action(enabled)} · {enabled.length} 款
                  </Button>
                </div>
              )}
            </header>
            <div className={list ? "design-list" : "design-grid"}>
              {batch.map((d) => {
                const warning = warnings(d);
                const selected = chosen.includes(d);
                return (
                  <article key={d.version_id} className="design-card" data-selected={selected}>
                    <Checkbox
                      aria-label={"选择 " + d.title}
                      checked={selected}
                      disabled={busy || !eligible(d, admin)}
                      onCheckedChange={(v) => choose([d], !!v)}
                    />
                    <Button
                      className={"design-cover " + compact}
                      variant="ghost"
                      disabled={!d.faces.length}
                      onClick={() => {
                        setFace(0);
                        setPreview(d);
                      }}
                      aria-label={"预览 " + d.title}
                    >
                      {d.faces.length ? (
                        <>
                          <img alt={d.title} loading="lazy" src={d.faces[0].url} />
                          <span>
                            <ZoomIn />
                            点击查看大图
                          </span>
                        </>
                      ) : (
                        <FileImage />
                      )}
                    </Button>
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
                    <div className="design-name">
                      <strong>
                        {d.title} <Badge variant="outline">V{d.seq}</Badge>
                      </strong>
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
          </section>
        );
      })}
      {!!chosen.length && (
        <aside className="design-selection">
          <strong>
            已选 {chosen.length} 款（{chosen[0].customer}）
          </strong>
          <Button className={compact} disabled={busy} size="sm" variant="ghost" onClick={() => setSelected([])}>
            取消选择
          </Button>
          <Button className={compact} disabled={busy} size="sm" variant="outline" onClick={() => start(chosen)}>
            {action(chosen)}
            <ArrowRight />
          </Button>
        </aside>
      )}
      <Dialog open={!!preview} onOpenChange={() => setPreview(undefined)}>
        <DialogContent className="design-lightbox" aria-describedby={undefined}>
          <DialogTitle>
            {preview?.title} · V{preview?.seq} · {preview?.faces[face].name}
          </DialogTitle>
          {preview && <img src={preview.faces[face].url} alt={preview.faces[face].name} />}
          <div>
            {preview?.faces.map((f, i) => (
              <Button
                key={f.key}
                className={compact}
                size="sm"
                variant={i === face ? "default" : "outline"}
                aria-pressed={i === face}
                onClick={() => setFace(i)}
              >
                {f.name}
              </Button>
            ))}
          </div>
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
