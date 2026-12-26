import type { WheelEvent } from "react";

import type { CustomerItem, SalesProduct, Warehouse } from "@/types";
import type { PayTypeOption, SalesPayStatus, SalesResultLite } from "./types";

export function defaultDateTimeValue() {
  const now = new Date();
  now.setMinutes(now.getMinutes() - now.getTimezoneOffset());
  return now.toISOString().slice(0, 16);
}

export function money(value: unknown) {
  const num = Number(value || 0);
  return `¥${num.toFixed(2)}`;
}

export function customerDisplayName(customer?: CustomerItem | null) {
  return customer?.customer_name || customer?.company_name || customer?.name || (customer?.id ? `客户${customer.id}` : "");
}

export function productVariants(product: SalesProduct) {
  const variants = product.product_group_data || [];
  return variants.length ? variants : [product];
}

export function productDisplayTitle(product?: SalesProduct | null) {
  return product?.title || product?.name || "商品";
}

export function productSearchText(product?: SalesProduct | null) {
  if (!product) return "";
  return [
    productDisplayTitle(product),
    product.product_category_text,
    product.color_text,
    product.sku_no,
    product.coding
  ].filter(Boolean).join(" ");
}

export function productDisplaySpec(product?: SalesProduct | null) {
  return product?.spec || product?.color || "默认颜色";
}

export function toNumber(value: unknown, fallback = 0) {
  const num = Number(value ?? fallback);
  return Number.isFinite(num) ? num : fallback;
}

export function inputNoWheel(event: WheelEvent<HTMLInputElement>) {
  event.currentTarget.blur();
}

export function salesResultId(result: SalesResultLite) {
  return Number(result?.id || result?.sales_id || 0);
}

export function warehouseName(warehouse?: Warehouse | null) {
  return warehouse?.name || warehouse?.warehouse_name || (warehouse?.id ? `仓库${warehouse.id}` : "仓库");
}

export function paymentLabel(payStatus: SalesPayStatus, payType: string, payTypeOptions: PayTypeOption[]) {
  if (payStatus === "monthly") return "月结";
  if (payStatus === "unpaid") return "未付";
  return payTypeOptions.find((item) => item.value === payType)?.label || "已付";
}

export function customerPhoneText(customer?: CustomerItem | null) {
  return customer?.phone || customer?.mobile || customer?.contacts_tel || "";
}

export function productColorCount(product: SalesProduct) {
  return Number(product.color_count || product.product_group_data?.length || 1) || 1;
}

const HEX_COLOR_RE = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i;

const COLOR_SWATCH_RULES: ReadonlyArray<readonly [string, string]> = [
  ["深咖", "#5c3317"],
  ["浅咖", "#a16236"],
  ["咖啡", "#7c4a2d"],
  ["古铜", "#8c6239"],
  ["香槟金", "#d4b46a"],
  ["玫瑰金", "#c98b80"],
  ["土豪金", "#ca8a04"],
  ["中国红", "#c81e1e"],
  ["大红", "#dc2626"],
  ["朱红", "#e11d48"],
  ["酒红", "#881337"],
  ["枣红", "#991b1b"],
  ["玫红", "#db2777"],
  ["橘红", "#ea580c"],
  ["爱马仕橙", "#ea580c"],
  ["深蓝", "#1d4ed8"],
  ["宝蓝", "#1d4ed8"],
  ["藏青", "#1e3a8a"],
  ["天蓝", "#38bdf8"],
  ["浅蓝", "#60a5fa"],
  ["湖蓝", "#0ea5e9"],
  ["孔雀蓝", "#0284c7"],
  ["蒂芙尼", "#2dd4bf"],
  ["雾霾蓝", "#64748b"],
  ["墨绿", "#14532d"],
  ["松针绿", "#166534"],
  ["军绿", "#3f6212"],
  ["橄榄绿", "#4d7c0f"],
  ["浅绿", "#4ade80"],
  ["果绿", "#65a30d"],
  ["草绿", "#22c55e"],
  ["竹青", "#15803d"],
  ["黛绿", "#1e463a"],
  ["明黄", "#facc15"],
  ["鹅黄", "#fde047"],
  ["柠檬黄", "#eab308"],
  ["姜黄", "#ca8a04"],
  ["米白", "#f5f0e6"],
  ["象牙白", "#faf7f0"],
  ["乳白", "#f8f5ee"],
  ["浅灰", "#cbd5e1"],
  ["银灰", "#a1a1aa"],
  ["深灰", "#52525b"],
  ["香芋紫", "#a78bfa"],
  ["卡其", "#c4a882"],
  ["杏色", "#e6c7a8"],
  ["原木", "#c69c6d"],
  ["牛皮", "#b5835a"],
  ["咖", "#7c4a2d"],
  ["棕", "#854d0e"],
  ["褐", "#78350f"],
  ["橙", "#f97316"],
  ["橘", "#ea580c"],
  ["红", "#dc2626"],
  ["蓝", "#2563eb"],
  ["靛", "#3730a3"],
  ["黄", "#eab308"],
  ["金", "#ca8a04"],
  ["绿", "#16a34a"],
  ["青", "#0d9488"],
  ["黑", "#18181b"],
  ["白", "#f8fafc"],
  ["灰", "#71717a"],
  ["银", "#a1a1aa"],
  ["粉", "#ec4899"],
  ["紫", "#7c3aed"],
  ["米", "#e7dfd1"],
  ["茶", "#8c6d46"]
];

function firstImageUrl(value?: string | null) {
  const raw = String(value || "").trim();
  if (!raw) return "";
  if (raw.startsWith("data:")) return raw;
  const first = raw.split(/\r?\n|,\s*(?=(?:https?:\/\/|\/|data:))/).map((part) => part.trim()).find(Boolean) || "";
  return first;
}

export function productThumbnailUrl(product?: SalesProduct | null) {
  if (!product) return "";
  const direct =
    firstImageUrl(product.spu_main_image_url)
    || firstImageUrl(product.main_images_list?.[0])
    || firstImageUrl(product.images)
    || firstImageUrl(product.main_images)
    || firstImageUrl(product.spec_image_url)
    || firstImageUrl(product.image);
  if (direct) return direct;
  const variants = product.product_group_data || [];
  for (const variant of variants) {
    const candidate =
      firstImageUrl(variant.spec_image_url)
      || firstImageUrl(variant.spu_main_image_url)
      || firstImageUrl(variant.images)
      || firstImageUrl(variant.main_images)
      || firstImageUrl(variant.image);
    if (candidate) return candidate;
  }
  return "";
}

export function productVariantPrice(product: SalesProduct, variant?: SalesProduct | null) {
  return toNumber(variant?.price || variant?.min_price || product.price || product.min_price, 0);
}

export function productBasePrice(product: SalesProduct) {
  const variants = productVariants(product);
  if (!variants.length) return toNumber(product.price || product.min_price, 0);
  const counts = new Map<number, { count: number; value: number }>();
  for (const variant of variants) {
    const value = productVariantPrice(product, variant);
    const key = Math.round(value * 100);
    const existing = counts.get(key);
    if (existing) existing.count += 1;
    else counts.set(key, { count: 1, value });
  }
  let best: { count: number; value: number } | null = null;
  for (const entry of counts.values()) {
    if (!best || entry.count > best.count || (entry.count === best.count && entry.value < best.value)) {
      best = entry;
    }
  }
  return best ? best.value : toNumber(product.price || product.min_price, 0);
}

export function hasVariantPriceDiff(basePrice: number, variantPrice: number) {
  return Math.abs(variantPrice - basePrice) >= 0.005;
}

export function resolveColorSwatchHex(spec?: string | null, explicitHex?: string | null) {
  const explicit = String(explicitHex || "").trim();
  if (HEX_COLOR_RE.test(explicit)) return explicit;
  const label = String(spec || "").trim();
  if (!label) return "#d4d4d8";
  for (const [token, hex] of COLOR_SWATCH_RULES) {
    if (label.includes(token)) return hex;
  }
  return "#d4d4d8";
}

export function productVariantSwatch(product: SalesProduct, variant?: SalesProduct | null) {
  const variantId = String(variant?.id || variant?.product_id || product.id || product.product_id || "");
  const explicit =
    product.model_config?.sku_colors?.[variantId]
    || product.flat_design?.sku_colors?.[variantId]
    || variant?.model_config?.sku_colors?.[variantId]
    || variant?.flat_design?.sku_colors?.[variantId];
  return resolveColorSwatchHex(productDisplaySpec(variant || product), explicit);
}
