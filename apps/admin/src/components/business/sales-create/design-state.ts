import type { SalesFormLine } from "./types";

export type DesignRef = { order_id: string; version_id: string };
export type Design = DesignRef & {
  quantityChecked?: boolean;
  product_name?: string;
  planned_unit?: string;
  seq: number;
  customer_id: number;
  customer: string;
  title: string;
  number: string;
  product_code: string;
  publish_group_id?: string;
  designer: string;
  product_rank?: number;
  kind: "pouch" | "gift_box";
  screen_print: boolean;
  tea_packing?: boolean;
  confirmations: string[];
  published_at: string;
  faces: { key: string; name: string; url: string }[];
  artwork_urls: Record<string, string>;
  requires_manual_sku?: boolean;
  previews: Record<string, string>;
  planned_quantity?: number;
  sales_no?: string;
  previous?: { seq: number; sales_no: string };
  missing?: Record<string, string>;
  bag_style?: string;
};

export function designStatus(d: Design) {
  if (d.sales_no) return "已开单 · " + d.sales_no;
  return d.previous ? `V${d.previous.seq} 已开 · V${d.seq} 未开` : "未开单";
}

export function groupKey(d: Design) {
  return JSON.stringify([d.customer_id, d.publish_group_id || null, d.publish_group_id ? null : d.order_id]);
}

export function previewMembers(items: Design[], current: Design) {
  const rank = (d: Design) => d.product_rank ?? (d.kind === "pouch" ? 2 : 0);
  return items.filter(d => groupKey(d) === groupKey(current)).sort((a, b) => rank(a) - rank(b));
}

export function selectDesigns(chosen: Design[], batch: Design[], checked: boolean) {
  if (!batch.length) return chosen;
  const others = chosen.filter((item) => item.customer_id === batch[0].customer_id && !batch.includes(item));
  return checked ? [...others, ...batch] : others;
}

export function aggregateStock(lines: SalesFormLine[], fallback: number) {
  const totals = new Map<string, SalesFormLine>();
  for (const line of lines) {
    if (Number(line.is_stock_item ?? 1) === 0) continue;
    const warehouse_id = Number(line.warehouse_id || fallback);
    const key = line.product_id + "-" + warehouse_id;
    const old = totals.get(key);
    if (old) old.buy_number += Number(line.buy_number);
    else totals.set(key, { ...line, warehouse_id });
  }
  return [...totals.values()];
}
