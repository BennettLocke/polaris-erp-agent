import { canAdvance, rollbackLabel, initialOrderTab } from "./progress";
import { useEffect, useState, type ChangeEvent } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ChevronLeft, ChevronRight, ImageIcon, Plus, RefreshCw, Search, LayoutGrid, List } from "lucide-react";
import "./work-orders.css";
import { api, type ProcessOrderListQuery } from "@/api";
import { queryKeys } from "@/lib/admin-query";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from "@/components/ui/dialog";
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from "@/components/ui/empty";
import { Field, FieldDescription, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { Switch } from "@/components/ui/switch";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import type { AuthUser } from "@/types";
import { BagPrintOrders } from "./bag-print-orders-page";
import { TeaOrders } from "./tea-orders-page";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Textarea } from "@/components/ui/textarea";
import type { ProcessOrder, ProcessOrderPayload, ProcessOrderRaw, ProcessOrderListResult } from "@/types";

type OrdersView = "board" | "table";
type ProcessOrderFilter = NonNullable<ProcessOrderListQuery["filter"]>;
type OrderFormState = {
  customerName: string;
  customerPhone: string;
  goodsName: string;
  color: string;
  quantity: string;
  screenPrint: boolean;
  made: boolean;
  delivered: boolean;
  completed: boolean;
  imageUrls: string[];
  remark: string;
};
type OrderImagePreview = {
  order: ProcessOrder;
  index: number;
} | null;

const ORDER_PAGE_SIZE = 24;

const emptyForm: OrderFormState = {
  customerName: "",
  customerPhone: "",
  goodsName: "",
  color: "",
  quantity: "1",
  screenPrint: false,
  made: false,
  delivered: false,
  completed: false,
  imageUrls: [],
  remark: ""
};

function textValue(value: unknown, fallback = "") {
  if (value === null || value === undefined) return fallback;
  const text = String(value).trim();
  return text || fallback;
}

function numericValue(value: unknown, fallback = 0) {
  if (value === null || value === undefined || value === "") return fallback;
  const parsed = Number(String(value).replace(/,/g, ""));
  return Number.isFinite(parsed) ? parsed : fallback;
}

function boolValue(value: unknown) {
  return value === true || Number(value || 0) === 1 || value === "1";
}

function uploadedImageUrl(result: { url?: string; full_url?: string; images?: string; path?: string } | string) {
  if (typeof result === "string") return result;
  return result.url || result.full_url || result.images || result.path || "";
}

function parseOrderImages(order_images: ProcessOrderRaw["order_images"]) {
  if (!order_images) return [];
  if (Array.isArray(order_images)) return order_images.map((item) => String(item || "").trim()).filter(Boolean);
  const raw = String(order_images || "").trim();
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (Array.isArray(parsed)) return parsed.map((item) => String(item || "").trim()).filter(Boolean);
    if (typeof parsed === "string") return parsed ? [parsed] : [];
  } catch {
    // Historical rows may store comma separated URLs instead of JSON.
  }
  return raw
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean);
}

function normalizeProcessOrder(raw: ProcessOrderRaw): ProcessOrder {
  const orderType = Number(raw.order_type || 0);
  const completed = orderType === 1 || raw.status === "completed" || boolValue(raw.is_delivered);
  const made = boolValue(raw.is_made);
  const delivered = boolValue(raw.is_delivered);
  const fallbackStatus = completed ? "已完成" : made && !delivered ? "待配送" : made ? "进行中" : "待制作";
  return {
    id: Number(raw.id || raw.order_id || 0),
    raw,
    customerName: textValue(raw.customer_name, "未记录客户"),
    customerPhone: textValue(raw.customer_phone),
    goodsName: textValue(raw.goods_name, "未记录商品"),
    color: textValue(raw.goods_color || raw.color, "未记录颜色"),
    quantity: Math.max(0, numericValue(raw.order_quantity, 1)),
    screenPrint: boolValue(raw.is_screen_print),
    made,
    delivered,
    completed,
    statusText: textValue(raw.status_text, fallbackStatus),
    orderTimeText: textValue(raw.order_time_text, "未记录时间"),
    completeTimeText: textValue(raw.complete_time_text),
    imageUrls: parseOrderImages(raw.order_images),
    creatorName: textValue(raw.created_by_name, "未记录"),
    remark: textValue(raw.remark)
  };
}

function statusLabel(order: ProcessOrder) {
  if (order.completed) return "已完成";
  if (!order.made) return "待制作";
  if (!order.delivered) return "待配送";
  return order.statusText || "进行中";
}

function formFromOrder(order: ProcessOrder | null): OrderFormState {
  if (!order) return emptyForm;
  return {
    customerName: order.customerName === "未记录客户" ? "" : order.customerName,
    customerPhone: order.customerPhone,
    goodsName: order.goodsName === "未记录商品" ? "" : order.goodsName,
    color: order.color === "未记录颜色" ? "" : order.color,
    quantity: String(order.quantity || 1),
    screenPrint: order.screenPrint,
    made: order.made || order.completed,
    delivered: order.completed,
    completed: order.completed,
    imageUrls: order.imageUrls,
    remark: order.remark
  };
}

function payloadFromForm(form: OrderFormState, order?: ProcessOrder | null): ProcessOrderPayload {
  return {
    id: order?.id || undefined,
    customer_name: form.customerName.trim(),
    customer_phone: form.customerPhone.trim(),
    goods_name: form.goodsName.trim(),
    color: form.color.trim(),
    order_quantity: Math.max(1, numericValue(form.quantity, 1)),
    is_screen_print: form.screenPrint ? 1 : 0,
    is_made: form.made ? 1 : 0,
    is_delivered: form.delivered ? 1 : 0,
    order_type: form.completed ? 1 : 0,
    order_images: form.imageUrls,
    remark: form.remark.trim()
  };
}

function primaryImageUrl(order: ProcessOrder) {
  return order.imageUrls[0] || "";
}

function OrderNotice({ notice }: { notice: string }) {
  if (!notice) return null;
  return (
    <div className="orders-toast-viewport" aria-live="polite" aria-atomic="true">
      <div className="orders-toast" role="status">
        <span>操作提示</span>
        <strong>{notice}</strong>
      </div>
    </div>
  );
}

type OrderActions = {
  advance: boolean;
  edit: boolean;
  remove: boolean;
  busyOrderId: number | null;
  onStatusChange: (order: ProcessOrder, stage: 2 | 4 | 5) => void;
  onOpenDetail: (order: ProcessOrder) => void;
  onOpenImages: (order: ProcessOrder, index?: number) => void;
  onEdit: (order: ProcessOrder) => void;
  onDelete: (order: ProcessOrder) => void;
};

type Summary = ProcessOrderListResult["summary"];
const filters = [
  ["all", "全部", "全部历史工单"],
  ["pending_make", "待制作", "等待排产制作"],
  ["pending_delivery", "待配送", "制作完成，待安排配送"],
  ["completed", "已完成", "含全部历史完成单"],
  ["screen_print", "丝印工艺", "筛选含丝印的工单"]
] as const;
type Filter = (typeof filters)[number][0];
const urgentPrefix = /^(?:【加急】|\[加急\])/;

function OrdersSummaryStrip({
  summary,
  filter,
  screenPrint,
  onSelect
}: {
  summary: Summary;
  filter: ProcessOrderFilter;
  screenPrint: boolean;
  onSelect: (key: Filter) => void;
}) {
  return (
    <div className="stats-grid">
      {filters.map(([key, label, hint], i) => (
        <Button
          key={key}
          variant="ghost"
          className="stat-card"
          aria-pressed={key === "screen_print" ? screenPrint : filter === key && !(key === "all" && screenPrint)}
          onClick={() => onSelect(key)}
        >
          <span className="stat-top">
            <span className="stat-label">{label}</span>
            <span className={"stat-dot " + ["", "warn", "deliver", "ok", "print"][i]} />
          </span>
          <strong className="stat-val">{summary?.[key === "all" ? "total" : key] ?? "—"}</strong>
          <span className="stat-hint">{hint}</span>
        </Button>
      ))}
    </div>
  );
}

function OrderThumbnail({ order, actions, small }: ItemProps & { small?: boolean }) {
  const url = primaryImageUrl(order);
  if (!url)
    return small ? (
      <ImageIcon size={18} />
    ) : (
      <div className="card-media">
        <div className="media-empty">
          <span className="media-empty-icon">
            <ImageIcon size={20} />
          </span>
          <strong className="media-empty-title">暂无设计稿图片</strong>
          <span className="media-empty-sub">可在编辑中上传，最多 12 张</span>
        </div>
      </div>
    );
  return (
    <Button
      variant="ghost"
      className={small ? "tbl-thumb" : "card-media"}
      aria-label="查看设计稿"
      onClick={(event) => {
        event.stopPropagation();
        actions.onOpenImages(order);
      }}
    >
      <img loading="lazy" src={url} alt={order.goodsName} />
      {!small && <span className="media-pill">设计稿</span>}
      {!small && order.imageUrls.length > 1 && <span className="media-more">+{order.imageUrls.length - 1}</span>}
    </Button>
  );
}

type ItemProps = { order: ProcessOrder; actions: OrderActions };
const steps = ["已下单", "待制作", "制作完成", "待配送", "已完成"];

function progressLevel(order: ProcessOrder) {
  const explicit = Number(order.raw.progress_level);
  if (Number.isFinite(explicit) && explicit > 0) return Math.min(explicit, steps.length);
  if (order.completed) return 5;
  if (order.made) return 4;
  return /已下单|新订单/.test(order.statusText) ? 1 : 2;
}

function OrderProgress({ order }: { order: ProcessOrder }) {
  const level = progressLevel(order);
  return (
    <div className="steps">
      {steps.map((step, i) => (
        <div
          key={step}
          aria-current={i + 1 === level ? "step" : undefined}
          className={"step " + (i + 1 === level ? "current" : i + 1 < level ? "done" : "")}
        >
          <span className="step-dot" />
          <span className="step-label">{step}</span>
        </div>
      ))}
    </div>
  );
}

function Status({ order }: { order: ProcessOrder }) {
  return <span className={"status-pill " + (order.completed ? "ok" : "warn")}>{statusLabel(order)}</span>;
}

function OrderHead({ order }: { order: ProcessOrder }) {
  return (
    <div className="card-head">
      <div className="card-head-left">
        <span className="id-badge">#{order.id}</span>
        <Status order={order} />
        {urgentPrefix.test(order.remark) && <span className="tag-pill urgent">加急</span>}
        {order.screenPrint && <span className="tag-pill print">丝印</span>}
      </div>
      <time className="card-time">{order.orderTimeText}</time>
    </div>
  );
}

function Actions({ order, actions, detail }: ItemProps & { detail?: boolean }) {
  const busy = actions.busyOrderId !== null;
  const undo = rollbackLabel("uv", !!order.completed);
  return (
    <div className="card-actions" onClick={(event) => event.stopPropagation()}>
      {detail && actions.remove && (
        <Button variant="ghost" className="delete-order" disabled={busy} onClick={() => actions.onDelete(order)}>
          删除
        </Button>
      )}
      <div className="card-actions-right">
        {actions.advance && (order.made || order.completed) && (
          <Button
            variant="outline"
            className="act-ghost"
            disabled={busy}
            onClick={() => confirm("确认" + undo + "并退回上一步？") && actions.onStatusChange(order, order.completed ? 4 : 2)}
          >
            {undo}
          </Button>
        )}
        {actions.edit && <Button variant="outline" className="act-ghost" disabled={busy} onClick={() => actions.onEdit(order)}>
          编辑
        </Button>}
        {actions.advance && !order.completed && (
          <Button
            className="act-primary"
            disabled={busy}
            onClick={() => actions.onStatusChange(order, order.made ? 5 : 4)}
          >
            {order.made ? "配送完成" : "制作完成"}
          </Button>
        )}
      </div>
    </div>
  );
}

function fields(order: ProcessOrder) {
  return [
    ["客户", order.customerName],
    ["商品", order.goodsName],
    ["颜色", order.color],
    ["数量", order.quantity + " 套"],
    ["丝印工艺", order.screenPrint ? "需要" : "不需要"],
    ["创建人", order.creatorName]
  ];
}

function OrdersBoard({ orders, ...actions }: { orders: ProcessOrder[] } & OrderActions) {
  return (
    <div className="cards-grid">
      {orders.map((order) => (
        <article
          key={order.id}
          className="wo-card"
          tabIndex={0}
          aria-label={"查看工单 #" + order.id}
          onKeyDown={(event) => {
            if (event.currentTarget === event.target && ["Enter", " "].includes(event.key)) {
              event.preventDefault();
              actions.onOpenDetail(order);
            }
          }}
          onClick={() => actions.onOpenDetail(order)}
        >
          <OrderHead order={order} />
          <OrderThumbnail order={order} actions={actions} />
          <div className="info-grid">
            {fields(order).map(([label, value]) => (
              <div key={label} className="info-cell">
                <div className="info-label">{label}</div>
                <div className="info-val" title={value}>
                  {value}
                </div>
              </div>
            ))}
          </div>
          <OrderProgress order={order} />
          <div className="card-foot">
            <div className="remark-line" title={order.remark}>
              备注 · {order.remark || "无"}
            </div>
            <Actions order={order} actions={actions} />
          </div>
        </article>
      ))}
    </div>
  );
}

function OrdersTable({ orders, ...actions }: { orders: ProcessOrder[] } & OrderActions) {
  return (
    <div className="table-wrap">
      <Table>
        <TableHeader>
          <TableRow>
            {[
              "单号",
              "设计稿",
              "客户 / 手机",
              "商品 / 颜色",
              "数量",
              "丝印",
              "进度状态",
              "下单 / 创建人",
              "备注",
              "快捷操作"
            ].map((label) => (
              <TableHead key={label}>{label}</TableHead>
            ))}
          </TableRow>
        </TableHeader>
        <TableBody>
          {orders.map((order) => (
            <TableRow key={order.id} onClick={() => actions.onOpenDetail(order)}>
              <TableCell>
                <Button variant="ghost" className="id-badge">
                  #{order.id}
                </Button>
                {urgentPrefix.test(order.remark) && <span className="tag-pill urgent">加急</span>}
              </TableCell>
              <TableCell>
                <OrderThumbnail order={order} actions={actions} small />
              </TableCell>
              <TableCell>
                {order.customerName}
                <div className="tbl-sub">{order.customerPhone}</div>
              </TableCell>
              <TableCell>
                {order.goodsName}
                <div className="tbl-sub">{order.color}</div>
              </TableCell>
              <TableCell>{order.quantity}</TableCell>
              <TableCell>{order.screenPrint ? "是" : "否"}</TableCell>
              <TableCell>
                <Status order={order} />
                <div className="mini-bar">
                  <div
                    className={"mini-bar-fill" + (order.completed ? " done" : "")}
                    style={{ width: progressLevel(order) * 20 + "%" }}
                  />
                </div>
              </TableCell>
              <TableCell>
                {order.orderTimeText}
                <div className="tbl-sub">{order.creatorName}</div>
              </TableCell>
              <TableCell title={order.remark}>{order.remark || "—"}</TableCell>
              <TableCell>
                <Actions order={order} actions={actions} />
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </div>
  );
}

function OrderDetailDialog({
  order,
  actions,
  onClose
}: {
  order: ProcessOrder | null;
  actions: OrderActions;
  onClose: () => void;
}) {
  if (!order) return null;
  const details = [
    ...fields(order),
    ["电话", order.customerPhone],
    ["工单编号", order.raw.workflow_no],
    ["下单时间", order.orderTimeText],
    ["完成时间", order.completeTimeText],
    ["备注", order.remark]
  ];
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="wo-surface wo-drawer">
        <DialogHeader>
          <DialogTitle>工单详情 · #{order.id}</DialogTitle>
          <DialogDescription>{order.goodsName}</DialogDescription>
        </DialogHeader>
        <div className="drawer-body">
          <OrderHead order={order} />
          <h3 className="sec-title">设计稿 · {order.imageUrls.length}</h3>
          {order.imageUrls.length ? (
            <div className="gallery-grid">
              {order.imageUrls.map((url, i) => (
                <Button key={i} variant="ghost" className="gallery-item" onClick={() => actions.onOpenImages(order, i)}>
                  <img src={url} alt={"设计稿 " + (i + 1)} />
                  <span className="gallery-cap">{i + 1}</span>
                </Button>
              ))}
            </div>
          ) : (
            <OrderThumbnail order={order} actions={actions} />
          )}
          <h3 className="sec-title">工单进度</h3>
          <OrderProgress order={order} />
          <h3 className="sec-title">工单信息</h3>
          <div className="detail-kv">
            {details.map(([label, value]) => (
              <div className={"kv-item" + (label === "备注" ? " kv-full" : "")} key={label}>
                <div className="k">{label}</div>
                <div className="v">{value || "—"}</div>
              </div>
            ))}
          </div>
          <h3 className="sec-title">关联销售单</h3>
          <div className="wo-sales-link">
            {order.raw.sales_no || (order.raw.sales_order_id ? "#" + order.raw.sales_order_id : "暂无关联销售单")}
          </div>
          <div className="reserved-grid">
            {["3D 设计稿直览", "客户档案卡"].map((title) => (
              <div className="reserved-card" key={title}>
                <span className="reserved-badge">下一阶段接入</span>
                <div className="reserved-title">{title}</div>
              </div>
            ))}
          </div>
        </div>
        <div className="drawer-foot">
          <Actions order={order} actions={actions} detail />
        </div>
      </DialogContent>
    </Dialog>
  );
}

function OrdersSkeleton() {
  return (
    <div className="orders-skeleton">
      {Array.from({ length: 6 }).map((_, index) => (
        <Skeleton key={index} className="orders-skeleton-card" />
      ))}
    </div>
  );
}

function OrderFormDialog({
  editingOrder,
  error,
  form,
  loading,
  open,
  uploading,
  onFormChange,
  onRemoveImage,
  onOpenChange,
  onUploadImage,
  onSubmit
}: {
  editingOrder: ProcessOrder | null;
  error: string;
  form: OrderFormState;
  loading: boolean;
  open: boolean;
  uploading: boolean;
  onFormChange: (form: OrderFormState) => void;
  onRemoveImage: (index: number) => void;
  onOpenChange: (open: boolean) => void;
  onUploadImage: (files: File[]) => void;
  onSubmit: () => void;
}) {
  const [preview, setPreview] = useState<OrderImagePreview>(null);
  function handleImageChange(event: ChangeEvent<HTMLInputElement>) {
    const files = Array.from(event.target.files || []).filter((file) => file.type.startsWith("image/"));
    if (files.length) onUploadImage(files.slice(0, Math.max(0, 12 - form.imageUrls.length)));
    event.target.value = "";
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!loading && !uploading) onOpenChange(next);
      }}
    >
      <DialogContent className="order-form-dialog">
        <OrderImageDialog
          preview={preview}
          onClose={() => setPreview(null)}
          onIndexChange={(index) => preview && setPreview({ ...preview, index })}
        />
        <DialogHeader>
          <DialogTitle>{editingOrder ? "编辑订单" : "新建订单"}</DialogTitle>
          <DialogDescription>保存后用于跟进制作、配送和完成状态。</DialogDescription>
        </DialogHeader>
        {error && (
          <div className="form-error" role="alert">
            {error}
          </div>
        )}
        <FieldGroup>
          <div className="order-form-grid">
            <Field>
              <FieldLabel htmlFor="orderCustomerName">客户名</FieldLabel>
              <Input
                id="orderCustomerName"
                value={form.customerName}
                onChange={(event) => onFormChange({ ...form, customerName: event.target.value })}
              />
            </Field>
            <Field>
              <FieldLabel htmlFor="orderCustomerPhone">手机号</FieldLabel>
              <Input
                id="orderCustomerPhone"
                value={form.customerPhone}
                onChange={(event) => onFormChange({ ...form, customerPhone: event.target.value })}
              />
            </Field>
            <Field>
              <FieldLabel htmlFor="orderGoodsName">商品</FieldLabel>
              <Input
                id="orderGoodsName"
                value={form.goodsName}
                onChange={(event) => onFormChange({ ...form, goodsName: event.target.value })}
              />
            </Field>
            <Field>
              <FieldLabel htmlFor="orderColor">颜色</FieldLabel>
              <Input
                id="orderColor"
                value={form.color}
                onChange={(event) => onFormChange({ ...form, color: event.target.value })}
              />
            </Field>
            <Field>
              <FieldLabel htmlFor="orderQuantity">数量</FieldLabel>
              <Input
                id="orderQuantity"
                type="number"
                min="1"
                value={form.quantity}
                onChange={(event) => onFormChange({ ...form, quantity: event.target.value })}
              />
            </Field>
            <Field className="order-form-switch-field">
              <FieldLabel>是否丝印</FieldLabel>
              <Switch
                checked={form.screenPrint}
                onCheckedChange={(checked) => onFormChange({ ...form, screenPrint: checked })}
                aria-label="是否丝印"
              />
            </Field>
            <Field className="order-form-switch-field">
              <FieldLabel>已制作</FieldLabel>
              <Switch
                checked={form.made}
                onCheckedChange={(checked) =>
                  onFormChange({
                    ...form,
                    made: checked,
                    delivered: checked && form.delivered,
                    completed: checked && form.completed
                  })
                }
                aria-label="已制作"
              />
            </Field>
            <Field className="order-form-switch-field">
              <FieldLabel>已配送</FieldLabel>
              <Switch
                checked={form.delivered}
                onCheckedChange={(checked) =>
                  onFormChange({ ...form, delivered: checked, made: checked || form.made, completed: checked })
                }
                aria-label="已配送"
              />
            </Field>
            <Field className="order-form-switch-field">
              <FieldLabel>完成状态</FieldLabel>
              <Switch
                checked={form.completed}
                onCheckedChange={(checked) =>
                  onFormChange({ ...form, completed: checked, made: checked || form.made, delivered: checked })
                }
                aria-label="完成状态"
              />
            </Field>
          </div>
          <Field className="order-form-image-field">
            <FieldLabel>订单图片</FieldLabel>
            {form.imageUrls.length ? (
              <div className="order-form-image-grid">
                {form.imageUrls.map((url, index) => (
                  <div className="order-form-image-card" key={`${url}-${index}`}>
                    <Button
                      variant="ghost"
                      className="wo-form-preview"
                      onClick={() =>
                        setPreview({
                          order: normalizeProcessOrder({
                            id: editingOrder?.id ?? 0,
                            order_images: form.imageUrls,
                            goods_name: form.goodsName
                          }),
                          index
                        })
                      }
                    >
                      <img src={url} alt={`订单图片 ${index + 1}`} />
                    </Button>
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={() => onRemoveImage(index)}
                      disabled={loading || uploading}
                    >
                      移除
                    </Button>
                  </div>
                ))}
              </div>
            ) : (
              <div className="order-form-image-empty">还没有图片</div>
            )}
            <Input
              className="order-form-image-upload"
              type="file"
              accept="image/*"
              multiple
              disabled={loading || uploading || form.imageUrls.length >= 12}
              onChange={handleImageChange}
            />
            <FieldDescription>{uploading ? "图片上传中..." : "最多上传 12 张，点击图片可预览。"}</FieldDescription>
          </Field>
          <Field>
            <FieldLabel htmlFor="orderRemark">备注</FieldLabel>
            <Textarea
              id="orderRemark"
              value={form.remark}
              onChange={(event) => onFormChange({ ...form, remark: event.target.value })}
            />
            <FieldDescription>备注开头添加【加急】可标记为加急工单。</FieldDescription>
          </Field>
        </FieldGroup>
        <DialogFooter>
          <Button type="button" variant="outline" onClick={() => onOpenChange(false)} disabled={loading || uploading}>
            取消
          </Button>
          <Button
            type="button"
            onClick={onSubmit}
            disabled={loading || uploading || !form.customerName.trim() || !form.goodsName.trim()}
          >
            {loading ? "保存中" : "保存订单"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function OrderImageDialog({
  preview,
  onClose,
  onIndexChange
}: {
  preview: OrderImagePreview;
  onClose: () => void;
  onIndexChange: (index: number) => void;
}) {
  const order = preview?.order || null;
  const imageCount = order?.imageUrls.length || 0;
  const activeIndex = Math.min(preview?.index || 0, Math.max(0, imageCount - 1));
  const imageUrl = order?.imageUrls[activeIndex] || "";
  return (
    <Dialog open={Boolean(order && imageUrl)} onOpenChange={(open) => !open && onClose()}>
      <DialogContent
        className="order-image-dialog"
        onKeyDown={(event) => {
          if (event.key === "ArrowLeft") onIndexChange((activeIndex + imageCount - 1) % imageCount);
          if (event.key === "ArrowRight") onIndexChange((activeIndex + 1) % imageCount);
        }}
      >
        <DialogHeader>
          <DialogTitle>{order?.goodsName || "查看图片"}</DialogTitle>
          <DialogDescription>{order?.color || "查看订单设计稿"}</DialogDescription>
        </DialogHeader>
        {order && imageUrl ? (
          <div className="order-image-preview">
            <div className="order-image-preview-main">
              {imageCount > 1 ? (
                <Button
                  type="button"
                  variant="outline"
                  size="icon"
                  aria-label="上一张"
                  onClick={() => onIndexChange((activeIndex + imageCount - 1) % imageCount)}
                >
                  <ChevronLeft />
                </Button>
              ) : null}
              <img src={imageUrl} alt={`${order.goodsName}订单图片`} />
              {imageCount > 1 ? (
                <Button
                  type="button"
                  variant="outline"
                  size="icon"
                  aria-label="下一张"
                  onClick={() => onIndexChange((activeIndex + 1) % imageCount)}
                >
                  <ChevronRight />
                </Button>
              ) : null}
            </div>
            {imageCount > 1 ? (
              <div className="order-image-thumbs">
                {order.imageUrls.map((url, index) => (
                  <a
                    href={url}
                    key={`${url}-${index}`}
                    className={index === activeIndex ? "is-active" : ""}
                    aria-label="切换图片"
                    onClick={(event) => {
                      event.preventDefault();
                      onIndexChange(index);
                    }}
                  >
                    <img src={url} alt={`${order.goodsName}订单缩略图`} />
                  </a>
                ))}
              </div>
            ) : null}
          </div>
        ) : null}
      </DialogContent>
    </Dialog>
  );
}

function OrderDeleteDialog({
  busy,
  order,
  onClose,
  onConfirm
}: {
  busy: boolean;
  order: ProcessOrder | null;
  onClose: () => void;
  onConfirm: () => void;
}) {
  return (
    <AlertDialog open={Boolean(order)} onOpenChange={(open) => !open && onClose()}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>删除订单</AlertDialogTitle>
          <AlertDialogDescription>删除后会从订单页隐藏，但保留过程订单日志。</AlertDialogDescription>
        </AlertDialogHeader>
        <div className="order-delete-target">
          <strong>{order?.goodsName || "订单"}</strong>
          <span>{order?.customerName || ""}</span>
        </div>
        <AlertDialogFooter>
          <AlertDialogCancel disabled={busy}>取消</AlertDialogCancel>
          <AlertDialogAction disabled={busy} onClick={onConfirm}>
            {busy ? "删除中" : "确认删除"}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

function OrdersPage({user}: {user: AuthUser}) {
  const scopes = user.workorder_scopes ?? (["admin","staff","designer"].includes(user.role) ? ["uv","tea","bag"] : []);
  const tabs = [["uv","礼盒制作（UV）"],["tea","包茶工单"],["bag","提袋印刷"]].filter(([key])=>scopes.includes(key));
  return (
    <Tabs defaultValue={initialOrderTab(window.location.search, tabs)} className="tea-workspace">
      <TabsList aria-label="工单类型">
        {tabs.map(([key,title])=><TabsTrigger key={key} value={key}>{title}</TabsTrigger>)}
      </TabsList>
      {scopes.includes("uv") && <TabsContent value="uv" forceMount>
        <GiftOrders user={user} />
      </TabsContent>}
      {scopes.includes("tea") && <TabsContent value="tea"><TeaOrders /></TabsContent>}
      {scopes.includes("bag") && <TabsContent value="bag"><BagPrintOrders user={user} /></TabsContent>}
    </Tabs>
  );
}

function GiftOrders({user}: {user: AuthUser}) {
  const queryClient = useQueryClient();
  const [page, setPage] = useState(1);
  const [filter, setFilter] = useState<ProcessOrderFilter>("all");
  const [keyword, setKeyword] = useState("");
  const [search, setSearch] = useState("");
  const [screenPrint, setScreenPrint] = useState(false);
  const [urgent, setUrgent] = useState(false);
  const [view, setView] = useState<OrdersView>("board");

  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [busyOrderId, setBusyOrderId] = useState<number | null>(null);
  const [detailOrder, setDetailOrder] = useState<ProcessOrder | null>(null);
  const [imagePreview, setImagePreview] = useState<OrderImagePreview>(null);
  const [deleteOrder, setDeleteOrder] = useState<ProcessOrder | null>(null);
  const [editingOrder, setEditingOrder] = useState<ProcessOrder | null>(null);
  const [formOpen, setFormOpen] = useState(false);
  const [form, setForm] = useState<OrderFormState>(emptyForm);
  const [formSaving, setFormSaving] = useState(false);
  const [formUploading, setFormUploading] = useState(false);

  const query: ProcessOrderListQuery = {
    keyword: search,
    page,
    pageSize: ORDER_PAGE_SIZE,
    filter,
    screenPrint,
    urgent,
    summary: true
  };
  const {
    data,
    isPending: loading,
    error: loadError,
    refetch
  } = useQuery({
    queryKey: queryKeys.workflowOrders.list(query),
    queryFn: ({ signal }) => api.workflowOrders(query, { signal }),
    staleTime: 30_000
  });
  const orders = (data?.list ?? []).map(normalizeProcessOrder).filter((order) => order.id);
  const total = data?.total ?? 0;
  const pageCount = Math.max(1, Math.ceil(total / ORDER_PAGE_SIZE));

  useEffect(() => {
    if (data && page > pageCount) setPage(pageCount);
  }, [data, page, pageCount]);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      if (keyword.trim() !== search) {
        setPage(1);
        setSearch(keyword.trim());
      }
    }, 300);
    return () => window.clearTimeout(timer);
  }, [keyword, search]);

  useEffect(() => {
    if (!notice) return undefined;
    const timer = window.setTimeout(() => setNotice(""), 2400);
    return () => window.clearTimeout(timer);
  }, [notice]);

  function applyFilter(key: Filter) {
    setPage(1);
    if (key === "screen_print") setScreenPrint(!screenPrint);
    else setFilter(key);
    if (key === "all") {
      setScreenPrint(false);
      setUrgent(false);
    }
  }

  function openCreate() {
    setError("");
    setEditingOrder(null);
    setForm(emptyForm);
    setFormOpen(true);
  }

  function openEdit(order: ProcessOrder) {
    setError("");
    setDetailOrder(null);
    setEditingOrder(order);
    setForm(formFromOrder(order));
    setFormOpen(true);
  }

  function openImages(order: ProcessOrder, index = 0) {
    if (!order.imageUrls.length) return;
    setImagePreview({ order, index });
  }

  async function saveOrder() {
    setError("");
    setNotice("");
    setFormSaving(true);
    try {
      await api.saveWorkflowOrder(payloadFromForm(form, editingOrder));
      await queryClient.invalidateQueries({ queryKey: queryKeys.workflowOrders.root });
      setNotice(editingOrder ? "订单已保存" : "订单已创建");
      setFormOpen(false);
      setEditingOrder(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : "订单保存失败");
    } finally {
      setFormSaving(false);
    }
  }

  async function uploadOrderImages(files: File[]) {
    if (!files.length) return;
    setError("");
    setFormUploading(true);
    try {
      const urls: string[] = [];
      for (const file of files) {
        const result = await api.uploadWorkflowOrderImage(file);
        const url = uploadedImageUrl(result);
        if (url) urls.push(url);
      }
      if (urls.length) {
        setForm((current) => ({ ...current, imageUrls: [...current.imageUrls, ...urls].slice(0, 12) }));
      }
      setNotice(urls.length ? "订单图片已上传" : "图片上传完成但没有返回地址");
    } catch (err) {
      setError(err instanceof Error ? err.message : "订单图片上传失败");
    } finally {
      setFormUploading(false);
    }
  }

  function removeFormImage(index: number) {
    setForm((current) => ({
      ...current,
      imageUrls: current.imageUrls.filter((_, itemIndex) => itemIndex !== index)
    }));
  }

  async function updateOrderStatus(order: ProcessOrder, stage: 2 | 4 | 5) {
    setBusyOrderId(order.id);
    setError("");
    try {
      await api.updateWorkflowOrderStatus(order.id, { field: "stage", value: stage });
      setDetailOrder(null);
      await queryClient.invalidateQueries({ queryKey: queryKeys.workflowOrders.root });
      setNotice("订单状态已更新");
    } catch (err) {
      setDetailOrder(null);
      setError(err instanceof Error ? err.message : "订单状态更新失败");
    } finally {
      setBusyOrderId(null);
    }
  }

  async function confirmDeleteOrder() {
    if (!deleteOrder) return;
    setBusyOrderId(deleteOrder.id);
    setError("");
    setNotice("");
    try {
      await api.deleteWorkflowOrder(deleteOrder.id);
      await queryClient.invalidateQueries({ queryKey: queryKeys.workflowOrders.root });
      setNotice("订单已删除");
      setDeleteOrder(null);
      setDetailOrder((current) => (current?.id === deleteOrder.id ? null : current));
      setImagePreview((current) => (current?.order.id === deleteOrder.id ? null : current));
    } catch (err) {
      setError(err instanceof Error ? err.message : "订单删除失败");
    } finally {
      setBusyOrderId(null);
    }
  }

  const actions: OrderActions = {
    advance: canAdvance(user, "uv"),
    edit: user.permissions.includes("开单"),
    remove: user.permissions.includes("删单"),
    busyOrderId,
    onStatusChange: updateOrderStatus,
    onOpenDetail: setDetailOrder,
    onOpenImages: openImages,
    onEdit: openEdit,
    onDelete: setDeleteOrder
  };

  return (
    <section className="wo-surface work-orders">
      <OrderNotice notice={notice} />
      <OrdersSummaryStrip summary={data?.summary} filter={filter} screenPrint={screenPrint} onSelect={applyFilter} />
      <div className="toolbar">
        <div className="toolbar-left">
          <div className="search-box">
            <Search size={16} />
            <Input
              className="search-input"
              type="search"
              value={keyword}
              placeholder="客户 / 手机号 / 商品 / 颜色"
              aria-label="搜索工单"
              onChange={(event) => setKeyword(event.target.value)}
            />
          </div>
          <div className="filter-pills">
            {filters.slice(0, 4).map(([key, label]) => (
              <Button
                key={key}
                variant="ghost"
                className={"pill-btn" + (filter === key ? " active" : "")}
                onClick={() => applyFilter(key)}
              >
                {label}
              </Button>
            ))}
          </div>
          <Button
            variant="outline"
            className={"toggle-chip" + (screenPrint ? " active" : "")}
            aria-pressed={screenPrint}
            onClick={() => applyFilter("screen_print")}
          >
            仅看丝印
          </Button>
          <Button
            variant="outline"
            className={"toggle-chip" + (urgent ? " urgent-active" : "")}
            aria-pressed={urgent}
            onClick={() => {
              setUrgent(!urgent);
              setPage(1);
            }}
          >
            仅看加急
          </Button>
          <Button
            variant="ghost"
            onClick={() => {
              setKeyword("");
              setSearch("");
              applyFilter("all");
            }}
          >
            重置
          </Button>
        </div>
        <div className="toolbar-right">
          <span className="result-meta">共 {total} 单</span>
          <div className="view-switch">
            <Button
              variant="ghost"
              className={"view-btn" + (view === "board" ? " active" : "")}
              aria-pressed={view === "board"}
              onClick={() => setView("board")}
            >
              <LayoutGrid />
              卡片
            </Button>
            <Button
              variant="ghost"
              className={"view-btn" + (view === "table" ? " active" : "")}
              aria-pressed={view === "table"}
              onClick={() => setView("table")}
            >
              <List />
              明细表
            </Button>
          </div>
          <Button variant="ghost" size="icon" aria-label="刷新" onClick={() => void refetch()}>
            <RefreshCw />
          </Button>
          {actions.edit && <Button className="act-primary" onClick={openCreate}>
            <Plus />
            新建工单
          </Button>}
        </div>
      </div>
      {error || loadError ? (
        <div className="form-error" role="alert">
          {error || loadError?.message}
        </div>
      ) : null}
      {loading ? (
        <OrdersSkeleton />
      ) : orders.length ? (
        view === "board" ? (
          <OrdersBoard orders={orders} {...actions} />
        ) : (
          <OrdersTable orders={orders} {...actions} />
        )
      ) : (
        !loadError && (
          <Empty>
            <EmptyHeader>
              <EmptyTitle>没有匹配的工单</EmptyTitle>
              <EmptyDescription>试试其他关键词或重置筛选。</EmptyDescription>
            </EmptyHeader>
          </Empty>
        )
      )}
      {pageCount > 1 && (
        <nav className="wo-pages" aria-label="工单分页">
          <Button variant="outline" disabled={page <= 1} onClick={() => setPage(page - 1)}>
            上一页
          </Button>
          {page} / {pageCount}
          <Button variant="outline" disabled={page >= pageCount} onClick={() => setPage(page + 1)}>
            下一页
          </Button>
        </nav>
      )}
      <OrderFormDialog
        error={error}
        editingOrder={editingOrder}
        form={form}
        loading={formSaving}
        open={formOpen}
        uploading={formUploading}
        onFormChange={setForm}
        onRemoveImage={removeFormImage}
        onOpenChange={setFormOpen}
        onUploadImage={(files) => void uploadOrderImages(files)}
        onSubmit={() => void saveOrder()}
      />
      <OrderDetailDialog order={detailOrder} actions={actions} onClose={() => setDetailOrder(null)} />
      <OrderImageDialog
        preview={imagePreview}
        onClose={() => setImagePreview(null)}
        onIndexChange={(index) => setImagePreview((current) => (current ? { ...current, index } : current))}
      />
      <OrderDeleteDialog
        busy={Boolean(deleteOrder && busyOrderId === deleteOrder.id)}
        order={deleteOrder}
        onClose={() => setDeleteOrder(null)}
        onConfirm={() => void confirmDeleteOrder()}
      />
    </section>
  );
}

export { OrdersPage };
