import { request } from "@/api";

export type Supplier = { id: number; name: string; status: string };
export type Product = {
  key: string;
  spu: number;
  title: string;
  series: string;
  supplier: number | null;
  conflict: boolean;
  unit_id: number;
  unit: string;
  pack: string | null;
  skus: { sku: number; color: string; cost: string | null; retail: string }[];
};
export type Summary = {
  title: string;
  color: string;
  quantity: string;
  unit: string;
  unit_cost: string | null;
  amount: string | null;
  case_pack: string | null;
};
export type Line = Summary & {
  id: number;
  revision: number;
  sku_id: number;
  spu_id: number;
  doc_no: string;
  document_id: number;
  can_undo: boolean;
  confirmed_at: string;
  sku_no: string;
  supplier: number | null;
  warehouse: string;
  operator: string;
  note: string;
  state: "posted" | "pending" | "excluded";
  suggested_price: string | null;
  suggested_amount: string | null;
  price_source: "cost" | "receipt" | null;
  conflict: boolean;
  historical: number;
  series: string;
};
export type Accounts = { month: string; token: string; suppliers: Supplier[]; products: Product[]; lines: Line[] };
export type Report = {
  name: string;
  month: string;
  token: string;
  summary: Summary[];
  details: Line[];
  total: string;
  quantities: Record<string, string>;
  pending: number;
  unknown: number;
};
export const root = "/api/supplier-accounts/";
export function post<T>(action: string, params: object, signal?: AbortSignal) {
  return request<T>(root + action, { method: "POST", body: JSON.stringify(params), signal });
}
export const money = (v: number | string | null) =>
  v == null
    ? "待核价"
    : "¥" + Number(v).toLocaleString("zh-CN", { minimumFractionDigits: 2, maximumFractionDigits: 4 });
export const number = (v: string | number) => Number(v).toLocaleString("zh-CN", { maximumFractionDigits: 4 });
export const qty = (q: Record<string, number | string>) =>
  Object.entries(q)
    .map(([u, n]) => number(n) + u)
    .join("、") || "—";
export const productKey = (p: Product) => p.spu + ":" + p.unit_id;
export function totals(lines: Line[]) {
  const active = lines.filter((l) => l.state !== "excluded");
  const counts: Record<string, number> = {};
  let cents = 0,
    pending = 0;
  for (const r of active) {
    counts[r.unit] = (counts[r.unit] || 0) + Number(r.quantity);
    if (r.state === "posted") cents += Math.round(Number(r.amount) * 100);
    else pending++;
  }
  return {
    docs: new Set(active.map((r) => r.doc_no)).size,
    count: active.length,
    quantity: qty(counts),
    pending,
    amount: cents / 100,
    unknown: active.filter((l) => !l.supplier).length,
  };
}
export function saveFile(blob: Blob, name: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.download = name.replace(/[\\/:*?"<>|]/g, "_");
  a.href = url;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 30000);
}
