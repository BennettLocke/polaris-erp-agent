import { useEffect, useState } from "react";
import { Check, FileImage, Layers, LockKeyhole, Search } from "lucide-react";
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
import { designStatus, groupKey, type Design } from "./design-state";
import type { SalesDraft, SalesDraftSession } from "./sales-draft-state";
import type { SalesFormLine } from "./types";
import "./my-designs.css";

const base = "/api/my-designs";
const compact = "whitespace-nowrap shrink-0";
const labels: Record<string, string> = { customer: "客户已确认", internal: "软件已确认", pending: "待确认" };
const faceNames: Record<string, string> = {
  front: "正面",
  back: "背面",
  bagFront: "提袋正面",
  bagBack: "提袋背面",
};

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
  return Boolean(item.customer_id && !item.sales_no && item.confirmations.length && (admin || !item.previous));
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
  const warehouse_id = Number((warehouses.list.find((w) => Number(w.is_default_sales)) || warehouses.list[0])?.id);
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
    designRequestId: Array.from(crypto.getRandomValues(new Uint8Array(16)), (x) =>
      x.toString(16).padStart(2, "0"),
    ).join(""),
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
  const [confirmation, setConfirmation] = useState("all");
  const [ordered, setOrdered] = useState("all");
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
  const groups = new Map<string, Design[]>(),
    customers: Record<string, string> = {};
  for (const d of items || []) {
    customers[String(d.customer_id)] = d.customer;
    if (customer !== "all" && String(d.customer_id) !== customer) continue;
    if (ordered !== "all" && (ordered === "done") !== !!d.sales_no) continue;
    if (confirmation !== "all" && !(d.confirmations.length ? d.confirmations : ["pending"]).includes(confirmation))
      continue;
    if (
      ![d.customer, d.title, d.product_code, d.product_name, d.number, d.sales_no, d.designer, d.publish_group_id]
        .join(" ")
        .toLowerCase()
        .includes(keyword.trim().toLowerCase())
    )
      continue;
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
    if (!approved && (state.hasDraft || batch.some((d) => d.previous))) {
      setReview(batch);
      return;
    }
    const revision = session.getRevision();
    setBusy(true);
    setError("");
    try {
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
        <label className="design-search">
          <Search size={16} />
          <Input
            value={keyword}
            placeholder="搜索款式、商品编码或单号"
            onChange={(e) => setKeyword(e.target.value)}
          />
        </label>
        <Filter label="全部客户" options={customers} value={customer} change={setCustomer} />
        <Filter label="确认状态" options={labels} value={confirmation} change={setConfirmation} />
        <Filter label="开单状态" options={{ todo: "未开单", done: "已开单" }} value={ordered} change={setOrdered} />
        <Button className={compact} disabled={!chosen.length || busy} onClick={() => start(chosen)}>
          一键开单{chosen.length > 0 && " · " + chosen.length + " 款"}
        </Button>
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
        return (
          <section key={key} className="design-group">
            <header>
              <Checkbox
                aria-label={"全选 " + first.customer + " " + (first.publish_group_id || first.number)}
                disabled={!enabled.length || busy}
                checked={!!count && (count === enabled.length || "indeterminate")}
                onCheckedChange={(v) => choose(enabled, !!v)}
              />
              <strong>{first.customer}</strong>
              <span>
                <Layers size={14} />
                {first.publish_group_id || "单款"} · {batch.length} 款
              </span>
            </header>
            {batch.map((d) => (
              <article key={d.version_id} className="design-row">
                <Checkbox
                  aria-label={"选择 " + d.title}
                  checked={chosen.includes(d)}
                  disabled={busy || !eligible(d, admin)}
                  onCheckedChange={(v) => choose([d], !!v)}
                />
                <Button
                  className="design-cover shrink-0 whitespace-nowrap"
                  variant="ghost"
                  onClick={() => setPreview(d)}
                  aria-label={"预览 " + d.title}
                >
                  {Object.keys(d.previews).length ? (
                    <img alt={d.title} loading="lazy" src={d.previews.front || Object.values(d.previews)[0]} />
                  ) : (
                    <FileImage />
                  )}
                </Button>
                <div className="design-name">
                  <strong>
                    {d.title} <small>V{d.seq}</small>
                  </strong>
                  <span>
                    {[
                      d.product_name && d.product_name !== d.product_code ? d.product_name : "",
                      d.product_code,
                      d.designer,
                    ]
                      .filter(Boolean)
                      .join(" · ")}
                  </span>
                </div>
                <div className="design-route">
                  {d.kind === "pouch" ? "泡袋加工" : d.screen_print ? "礼盒 UV · 提袋丝印" : "礼盒 UV"}
                  <span>
                    {d.planned_quantity ? d.planned_quantity + " " + (d.planned_unit || "件") : "数量待填"}
                  </span>
                </div>
                <div className="design-confirm">
                  {d.confirmations.length
                    ? d.confirmations.map((k) => (
                        <Badge variant="outline" key={k}>
                          <Check size={13} />
                          {labels[k]}
                        </Badge>
                      ))
                    : "待确认"}
                </div>
                <div className="design-status">
                  {designStatus(d)}
                  {d.previous && !d.sales_no && <span>{admin ? "需确认新版另开" : "请转管理员核对"}</span>}
                </div>
                <Button
                  className={compact}
                  size="sm"
                  variant="outline"
                  disabled={!eligible(d, admin) || busy}
                  onClick={() => start([d])}
                >
                  {d.sales_no ? (
                    <>
                      <LockKeyhole />
                      已锁定
                    </>
                  ) : (
                    "一键开单"
                  )}
                </Button>
              </article>
            ))}
          </section>
        );
      })}
      <Dialog open={!!preview} onOpenChange={() => setPreview(undefined)}>
        <DialogContent aria-describedby={undefined}>
          <DialogTitle>
            {preview?.title} · V{preview?.seq}
          </DialogTitle>
          <div className="design-faces">
            {Object.entries(preview?.previews || {}).map(([face, url]) => (
              <figure key={face}>
                <figcaption>{faceNames[face] || face}</figcaption>
                <img src={url} alt={face} />
              </figure>
            ))}
          </div>
        </DialogContent>
      </Dialog>
      <AlertDialog open={!!review} onOpenChange={() => setReview(undefined)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>核对导入的设计稿</AlertDialogTitle>
            <AlertDialogDescription>
              {session.getSnapshot().hasDraft && "开单页已有未保存的草稿。继续将覆盖原草稿。"}
              {review
                ?.filter((d) => d.previous)
                .map((d) => (
                  <span className="design-warning" key={d.order_id}>
                    {d.title} 的 V{d.previous?.seq} 已开 {d.previous?.sales_no}。确认 V{d.seq} 另开将再次扣库存。
                  </span>
                ))}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>取消并保留</AlertDialogCancel>
            <AlertDialogAction onClick={() => review && start(review, true)}>
              {review?.some((d) => d.previous) ? "确认新版另开" : "覆盖并导入"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </section>
  );
}
