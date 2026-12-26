import { request, requestForm } from "@/api";

export const stages = { received: "待包茶", waiting: "包茶中", done: "已完成", canceled: "已取消" };
export const actions = { queue: "确认接收", unqueue: "取消接收", complete: "完成", reopen: "取消完成", cancel: "取消工单" };
export type Action = keyof typeof actions;
export type Kind = "bag" | "box";
export type Lookup = Kind | "customer";
export type Customer = { id: number; name: string; phone?: string };
export type Sku = {
  id: number;
  name: string;
  color: string;
  spec: string;
  code: string;
  image: string;
  listed: boolean;
  tea: string;
  hints: string[];
};
export type Material = { source: "company" | "own"; sku: Sku | null; note: string; photo: string; file?: File };
export type Order = {
  id: number;
  order_no: string;
  revision: number;
  status: keyof typeof stages;
  customer: Customer;
  tea: string;
  tea_source: "manual" | "auto";
  grams: string;
  total: string;
  total_unit: "克" | "斤";
  bag: Material;
  box: Material | null;
  note: string;
  created_at: string;
  updated_at: string;
  queued_at: string | null;
  completed_at: string | null;
};
type Event = {
  revision: number;
  action: Action | "create" | "edit";
  operator_name: string;
  reason: string;
  created_at: string;
  snapshot: Order;
};
export type Permissions = { advance?: boolean; edit: boolean; reverse: boolean; upload: boolean };
export type Draft = Pick<Order, "bag" | "box" | "tea" | "tea_source" | "grams" | "total" | "total_unit" | "note"> & {
  customer: Customer | null;
};
export type Filters = { q: string; bag: string; box: string; status: string };
const path = "/api/tea-orders";
export const photoUrl = (ref: string) => path + "/photos/" + ref;
export const skuTitle = (s: Sku) => [s.name, s.color === "默认颜色" ? "" : s.color].filter(Boolean).join(" · ");
export const skuDesc = (s: Sku) => [s.code, s.spec, !s.listed ? "已下架" : ""].filter(Boolean).join(" · ");
export const newMaterial = (source: Material["source"] = "company"): Material => ({
  source,
  sku: null,
  note: "",
  photo: "",
});
export function newDraft(customer: Customer | null): Draft {
  return {
    customer,
    bag: newMaterial(),
    box: null,
    tea: "",
    tea_source: "manual",
    grams: "",
    total: "",
    total_unit: "斤",
    note: "",
  };
}
export function formIssue(d: Draft) {
  if (!d.customer) return "请选择客户";
  for (const [title, m] of [
    ["泡袋", d.bag],
    ["礼盒", d.box],
  ] as const) {
    if (!m) continue;
    if (m.source === "company" && !m.sku) return "请选择公司" + title;
    if (m.source === "own" && !m.note.trim() && !m.photo && !m.file) return "请填写自带" + title + "说明或添加照片";
  }
  if (!d.tea.trim()) return "请填写实际茶叶品种";
  for (const [title, value] of [
    ["每泡克重", d.grams],
    ["茶叶总量", d.total],
  ]) {
    if (title === "茶叶总量" && !value.trim()) continue;
    if (!/^[0-9]{1,8}(\.[0-9]{1,2})?$/.test(value.trim()) || Number(value) <= 0)
      return title + "须为正数，最多两位小数";
  }
  return "";
}
export const teaApi = {
  list: (f: Filters, page: number, signal: AbortSignal) =>
    request<{ items: Order[]; total: number; counts: Record<string, number>; permissions: Permissions }>(
      path + "?" + new URLSearchParams({ ...f, page: String(page) }),
      { signal },
    ),
  detail: (id: number, signal: AbortSignal) => request<Order & { events: Event[] }>(path + "/" + id, { signal }),
  lookup: (kind: Lookup, q: string, page: number, signal: AbortSignal) =>
    request<{ items: (Customer | Sku)[]; more: boolean }>(
      path + "/lookup?" + new URLSearchParams({ kind, q, page: String(page) }),
      { signal },
    ),
  save: (draft: Draft, order: Order | null, token: string) => {
    const form = new FormData();
    function material(kind: Kind, m: Material | null) {
      if (!m) return null;
      if (m.source === "own" && m.file) form.append(kind, m.file);
      return { source: m.source, sku_id: m.sku?.id, note: m.note, photo: m.photo };
    }
    const { bag, box, customer, grams, total, total_unit, tea, tea_source, note } = draft;
    form.append(
      "data",
      JSON.stringify({
        ...(order ? { id: order.id, revision: order.revision } : { request_id: token }),
        customer_id: customer?.id,
        grams,
        total,
        total_unit,
        tea,
        tea_source,
        note,
        bag: material("bag", bag),
        boxed: !!box,
        box: material("box", box),
      }),
    );
    return requestForm<Order>(path, form);
  },
  advance: (order: Order, action: Action, reason: string) =>
    request<Order>(path + "/" + order.id + "/action", {
      method: "POST",
      body: JSON.stringify({ action, reason, revision: order.revision }),
    }),
};
