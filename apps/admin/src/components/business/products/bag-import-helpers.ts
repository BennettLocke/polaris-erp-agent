import type { BagImportDefaults, BagImportDimensions, BagImportItem, BagImportCrop, BagImportPoint, BagImportLimits, BagType } from "@/types";
import { formatBagFileSize } from "../workbench/bag-upload-dialog.helpers";
export { formatBagFileSize, isValidBagPrice } from "../workbench/bag-upload-dialog.helpers";
export type BagImportUploadLimits = BagImportLimits;

export const BAG_IMPORT_POLL_MS = 2000;
export const BAG_TYPES: BagType[] = ["岩茶", "红茶", "宽版"];
export function bagDefaultDimensions(bagType: BagType) {
  if (bagType === "宽版") return { width: 65, height: 130 };
  return bagType === "红茶" ? { width: 52, height: 110 } : { width: 55, height: 150 };
}
export function bagDimensionsDraft(item: Pick<BagImportItem, "bag_type" | "dimensions_mm" | "dimensions_custom">) {
  const size = item.dimensions_mm || bagDefaultDimensions(item.bag_type);
  return { width: String(size.width), height: String(size.height), custom: item.dimensions_custom === true };
}
export function bagDimensionsChanged(item: Pick<BagImportItem, "bag_type" | "dimensions_mm">, dimensions: BagImportDimensions) {
  const current = item.dimensions_mm || bagDefaultDimensions(item.bag_type);
  return current.width !== dimensions.width || current.height !== dimensions.height;
}
export function bagSaveNeedsGeneration(item: Pick<BagImportItem, "status">, dimensionsChanged: boolean) {
  // A successful size PATCH owns its generation, even if the worker has already finished.
  return !dimensionsChanged && !["queued", "preparing", "generating"].includes(item.status);
}
export function parseBagDimensions(width: string, height: string) {
  if (![width, height].every((value) => /^\d+(?:\.\d{1,2})?$/.test(value.trim()))) return null;
  const w = Number(width), h = Number(height);
  const wc = Math.round(w * 100), hc = Math.round(h * 100);
  return Number.isFinite(w) && Number.isFinite(h) && w >= 10 && w <= 300 && h >= 30 && h <= 500 && hc * 2 >= wc && hc <= wc * 10
    ? { width: w, height: h } : null;
}
export const BAG_STATUS: Record<BagImportItem["status"], string> = {
  queued: "排队中", preparing: "准备中", generating: "生成中", ready: "待确认",
  failed: "失败", committing: "提交中", committed: "已入库", removed: "已移除", expired: "已过期"
};
export function bagDefaults(bag_type: BagType): BagImportDefaults {
  return { bag_type, price: bag_type === "红茶" ? 10 : 18, is_listed: true };
}
export function bagTimestamp(value: string) {
  return Date.parse(/(?:Z|[+-]\d{2}:?\d{2})$/i.test(value) ? value : `${value}Z`);
}
export function canSelectBagItem(item: BagImportItem, now = Date.now()) {
  return item.status === "ready" && !item.preview_stale && item.generated_revision === item.revision
    && bagTimestamp(item.expires_at) > now;
}
export function selectedBagItems(items: BagImportItem[], selected: Record<string, number>) {
  return items.filter((item) => selected[item.id] === item.revision && canSelectBagItem(item));
}
export function pruneBagSelection(items: BagImportItem[], selected: Record<string, number>): Record<string, number> {
  return Object.fromEntries(selectedBagItems(items, selected).map((item) => [item.id, item.revision]));
}
export function hasActiveBagItems(items: BagImportItem[], now = Date.now()) {
  return items.some((item) => (["queued", "preparing", "generating", "committing"].includes(item.status)
      || (item.status === "failed" && item.editor_pending))
    && bagTimestamp(item.expires_at) > now);
}
export function bagUploadError(files: Pick<File, "name">[]) {
  if (!files.length) return "请选择 PNG 图片或一个 ZIP 压缩包";
  if (files.length === 1 && /\.zip$/i.test(files[0].name)) return "";
  return files.every((file) => /\.png$/i.test(file.name)) ? "" : "仅支持多张 PNG 或单个 ZIP，不能混合上传";
}
export function bagImportFileError(files: Pick<File, "name" | "size">[], limits: BagImportUploadLimits | null) {
  const namesError = bagUploadError(files);
  if (namesError) return namesError;
  if (!limits || ![limits.image_bytes, limits.archive_bytes, limits.batch_bytes, limits.image_pixels, limits.max_files].every((n) => Number.isFinite(n) && n > 0)) return "尚未获取上传大小限制";
  if (files.length > limits.max_files) return `一次最多上传 ${limits.max_files} 张 PNG`;
  for (const file of files) {
    if (!Number.isFinite(file.size) || file.size <= 0) return `${file.name} 不能为空`;
    const limit = /\.zip$/i.test(file.name) ? limits.archive_bytes : limits.image_bytes;
    if (file.size > limit) return `${file.name}（${formatBagFileSize(file.size)}）超过 ${formatBagFileSize(limit)} 限制`;
  }
  if (files.reduce((total, file) => total + file.size, 0) > limits.batch_bytes) return `本批文件总大小超过 ${formatBagFileSize(limits.batch_bytes)}`;
  return "";
}
type Point = { x: number; y: number };
type BagViewSize = { width: number; height: number };
export function bagFocusTransform(viewport: BagViewSize, frame: BagViewSize,
  geometry: { crop: BagImportCrop | null; quad_points: BagImportPoint[] | null }) {
  if (![viewport.width, viewport.height, frame.width, frame.height].every((n) => Number.isFinite(n) && n > 0)) return null;
  const { crop, quad_points } = geometry;
  const points = quad_points?.length === 4 ? quad_points : crop && crop.width > 0 && crop.height > 0
    ? [{ x: crop.x, y: crop.y }, { x: crop.x + crop.width, y: crop.y + crop.height }] : null;
  if (!points || points.some((p) => !Number.isFinite(p.x) || !Number.isFinite(p.y))) return null;
  const left = Math.min(...points.map((p) => p.x)), right = Math.max(...points.map((p) => p.x));
  const top = Math.min(...points.map((p) => p.y)), bottom = Math.max(...points.map((p) => p.y));
  if (right <= left || bottom <= top) return null;
  // Keep a screen-space handle gutter plus 10% context on each side. Never clamp detector geometry.
  const gutter = Math.min(24, viewport.width / 4, viewport.height / 4);
  const zoom = Math.min(8, (viewport.width - gutter * 2) / ((right - left) * frame.width * 1.2),
    (viewport.height - gutter * 2) / ((bottom - top) * frame.height * 1.2));
  const pan = { x: (.5 - (left + right) / 2) * frame.width * zoom, y: (.5 - (top + bottom) / 2) * frame.height * zoom };
  return zoom > 0 && [zoom, pan.x, pan.y].every(Number.isFinite) ? { zoom, pan } : null;
}
export function bagEditorSource(item: Pick<BagImportItem, "source_url" | "editor_url">) {
  return item.editor_url === undefined ? item.source_url : item.editor_url;
}
export function bagAutomaticPoints(item: Pick<BagImportItem, "rotation" | "auto_quad_points">, rotation: BagImportItem["rotation"], invalidated = false): BagImportPoint[] | null {
  const points = item.auto_quad_points;
  // Detector corners may extend beyond the image; display them exactly for correction.
  if (invalidated || rotation !== item.rotation || !Array.isArray(points) || points.length !== 4
    || points.some((point) => !point || !Number.isFinite(point.x) || !Number.isFinite(point.y))) return null;
  return points.map((point) => ({ ...point }));
}
export function bagGeometryWithAutomaticPoints(geometry: { crop: BagImportCrop | null; quad_points: BagImportPoint[] | null }, automaticPoints: BagImportPoint[] | null) {
  if (geometry.crop || geometry.quad_points?.length || !automaticPoints) return geometry;
  return { crop: null, quad_points: automaticPoints.map((point) => ({ ...point })) };
}
export function normalizedBagPoint(point: Point, rect: { left: number; top: number; width: number; height: number }): BagImportPoint | null {
  if (rect.width <= 0 || rect.height <= 0) return null;
  return { x: Math.min(1, Math.max(0, (point.x - rect.left) / rect.width)), y: Math.min(1, Math.max(0, (point.y - rect.top) / rect.height)) };
}
export function validBagGeometry(crop: BagImportCrop | null, points: BagImportPoint[] | null) {
  if (crop && points?.length) return false;
  if (!points?.length) return true;
  if (points.length !== 4 || points.some((point) => ![point.x, point.y].every((n) => Number.isFinite(n) && n >= 0 && n <= 1))) return false;
  return points.every((a, index) => {
    const b = points[(index + 1) % 4], c = points[(index + 2) % 4];
    return (b.x - a.x) * (c.y - b.y) - (b.y - a.y) * (c.x - b.x) > .000001;
  });
}
export function normalizedBagCrop(start: Point, end: Point, rect: { left: number; top: number; width: number; height: number }): BagImportCrop | null {
  if (rect.width <= 0 || rect.height <= 0) return null;
  const clamp = (n: number) => Math.min(1, Math.max(0, n));
  const x1 = clamp((start.x - rect.left) / rect.width);
  const y1 = clamp((start.y - rect.top) / rect.height);
  const x2 = clamp((end.x - rect.left) / rect.width);
  const y2 = clamp((end.y - rect.top) / rect.height);
  const width = Math.abs(x2 - x1), height = Math.abs(y2 - y1);
  return width < .005 || height < .005 ? null : { x: Math.min(x1, x2), y: Math.min(y1, y2), width, height };
}
