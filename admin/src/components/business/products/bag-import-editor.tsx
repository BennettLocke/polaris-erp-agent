import { useEffect, useRef, useState, type ComponentProps, type ReactNode } from "react";
import { Crop, ImagePlus, Maximize2, RotateCcw, RotateCw, Save, Sparkles } from "lucide-react";
import { api } from "@/api";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Field, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import type { BagImportBatch, BagImportItem, BagImportPatch, BagType, ProductCategory } from "@/types";
import { BAG_STATUS, BAG_TYPES, bagAutomaticPoints, bagEditorSource, bagGeometryWithAutomaticPoints, bagImportFileError, bagTimestamp, isValidBagPrice, type BagImportUploadLimits } from "./bag-import-helpers";
import { BagImportCropViewer } from "./bag-import-crop";
import { BagImportLocation } from "./bag-import-location";

export function BagImportIconButton({ label, children, ...props }: ComponentProps<typeof Button> & { label: string; children: ReactNode }) {
  return <Tooltip><TooltipTrigger asChild><Button size="icon-sm" variant="outline" aria-label={label} {...props}>{children}</Button></TooltipTrigger><TooltipContent>{label}</TooltipContent></Tooltip>;
}
export function BagImportTemplateSelect({ value, disabled, onChange, label = "模板" }: {
  value: BagType; disabled?: boolean; onChange: (value: BagType) => void; label?: string;
}) {
  return <Select value={value} disabled={disabled} onValueChange={(next) => onChange(next as BagType)}>
    <SelectTrigger aria-label={label}><SelectValue /></SelectTrigger>
    <SelectContent><SelectGroup>{BAG_TYPES.map((type) => <SelectItem key={type} value={type}>{type}</SelectItem>)}</SelectGroup></SelectContent>
  </Select>;
}
type Mutate = <T extends BagImportItem | BagImportBatch>(operation: () => Promise<T>) => Promise<T | null>;
type Draft = Pick<BagImportItem, "revision" | "title" | "bag_type" | "category_id" | "is_listed" | "rotation" | "crop"> & { price: string; quad_points: NonNullable<BagImportItem["quad_points"]> | null };
function draftFrom(item: BagImportItem): Draft {
  return { revision: item.revision, title: item.title, bag_type: item.bag_type, category_id: item.category_id,
    is_listed: item.is_listed, rotation: item.rotation, crop: item.crop, quad_points: item.quad_points || null, price: String(item.price) };
}
export function BagImportEditor({ item, categories, busy, mutate, onDirty, onError, uploadLimits }: {
  item: BagImportItem; categories: ProductCategory[]; busy: boolean; mutate: Mutate;
  onDirty: (dirty: boolean) => void; onError: (error: string) => void;
  uploadLimits: BagImportUploadLimits | null;
}) {
  const [draft, setDraft] = useState(() => draftFrom(item));
  const [dirty, setDirty] = useState(false);
  const [view, setView] = useState("source");
  const [locating, setLocating] = useState<number | null>(null);
  const [expanded, setExpanded] = useState(false);
  const [invalidatedAutoRevision, setInvalidatedAutoRevision] = useState<number | null>(null);
  const replacement = useRef<HTMLInputElement>(null);
  const expired = bagTimestamp(item.expires_at) <= Date.now() || item.status === "expired";
  const readOnly = expired || ["committed", "committing", "removed"].includes(item.status);
  const disabled = busy || readOnly;
  const generating = ["queued", "preparing", "generating"].includes(item.status) || item.editor_pending;
  const stale = item.preview_stale || item.generated_revision !== item.revision || dirty;
  const valid = draft.title.trim().length > 0 && isValidBagPrice(draft.price);
  useEffect(() => {
    if (!dirty) setDraft(draftFrom(item));
  }, [item, dirty]);
  useEffect(() => {
    if (locating !== null && item.revision !== locating) {
      setLocating(null);
      onError("任务已在其他页面更新，请重新打开定位");
    }
  }, [locating, item.revision, onError]);
  function change(patch: Partial<Draft>) {
    if (patch.rotation !== undefined && patch.rotation !== draft.rotation) setInvalidatedAutoRevision(item.revision);
    setDraft((current) => ({ ...current, ...patch }));
    setDirty(true);
    onDirty(true);
  }
  async function save() {
    if (!valid || disabled || !dirty) return;
    const payload: BagImportPatch = { revision: draft.revision };
    for (const key of ["title", "bag_type", "category_id", "is_listed", "rotation", "crop", "quad_points"] as const) {
      if (JSON.stringify(draft[key]) !== JSON.stringify(item[key] ?? null)) Object.assign(payload, { [key]: draft[key] });
    }
    if (payload.quad_points) payload.crop = null;
    if (payload.crop) payload.quad_points = null;
    if (Number(draft.price) !== item.price) payload.price = Number(draft.price);
    const result = await mutate(() => api.patchBagImportItem(item.id, payload));
    if (result) { setDraft(draftFrom(result)); setDirty(false); onDirty(false); }
  }
  const source = bagEditorSource(item);
  const automaticPoints = bagAutomaticPoints(item, draft.rotation, invalidatedAutoRevision === item.revision);
  const previewGeometry = bagGeometryWithAutomaticPoints(draft, automaticPoints);
  const sources: Record<string, string | null | undefined> = { source, standard: item.standard_url, main: item.main_url, detail: item.detail_url };
  const labels: Record<string, string> = { source: "原稿", standard: "标准图", main: "主图", detail: "详情图" };
  const visibleUrl = sources[view];
  const preview = () => view === "source" ? source ? <BagImportCropViewer source={source} rotation={draft.rotation} crop={previewGeometry.crop}
    quad_points={previewGeometry.quad_points} /> : <div className="bag-import-preview-empty" role={item.editor_error ? "alert" : "status"}>{item.editor_error || (item.status === "failed" && !item.editor_pending ? "原稿无法预览，请替换图片或重试预览" : "编辑预览准备中")}</div> : visibleUrl ?
      <img className="bag-import-generated-image" src={visibleUrl} alt={labels[view]} /> : <div className="bag-import-preview-empty">暂无{labels[view]}</div>;
  const bagCategories = categories.filter((category) => category.id && category.is_enabled !== 0 &&
    (["bag", "bubble_bag"].includes(category.product_type || "") || category.name.includes("泡袋") || category.id === draft.category_id));
  return <article className="bag-import-editor" aria-label="泡袋任务详情">
    <div className="bag-import-editor-heading"><strong>{item.filename}</strong><Badge variant="outline">{expired ? "已过期" : BAG_STATUS[item.status]}</Badge></div>
    {item.code ? <span className="bag-import-meta">编号 {item.code}</span> : null}
    {item.target_product ? <p className="bag-import-warning" role="status">将更新已有商品：{item.target_product.title}（#{item.target_product.id}）</p> : null}
    {item.error ? <p className="form-error" role="alert">{item.error}</p> : null}
    {stale && !readOnly ? <p className="bag-import-warning" role="status">{dirty ? "有未保存修改" : "预览已过期，请重新生成"}</p> : null}
    <div className="bag-import-preview-heading">
      <Tabs value={view} onValueChange={setView}><TabsList>{Object.entries(labels).map(([key, label]) => <TabsTrigger key={key} value={key}>{label}</TabsTrigger>)}</TabsList></Tabs>
      <BagImportIconButton label="放大预览" disabled={!visibleUrl} onClick={() => setExpanded(true)}><Maximize2 /></BagImportIconButton>
    </div>
    <div className="bag-import-preview">{preview()}</div>
    {view === "source" ? <div className="bag-import-image-tools">
      <BagImportIconButton label="顺时针旋转 90 度" disabled={disabled} onClick={() => change({ rotation: ((draft.rotation + 90) % 360) as BagImportItem["rotation"], crop: null, quad_points: null })}><RotateCw /></BagImportIconButton>
      <BagImportIconButton label="编辑定位" disabled={disabled || !source} onClick={() => setLocating(draft.revision)}><Crop /></BagImportIconButton>
      <BagImportIconButton label="还原原稿" disabled={disabled || (draft.rotation === 0 && !draft.crop && !draft.quad_points)} onClick={() => change({ rotation: 0, crop: null, quad_points: null })}><RotateCcw /></BagImportIconButton>
      <BagImportIconButton label="替换原稿" disabled={disabled || dirty || !uploadLimits} onClick={() => replacement.current?.click()}><ImagePlus /></BagImportIconButton>
      <span className="bag-import-meta">{draft.rotation}°{draft.crop ? " · 已裁剪" : draft.quad_points ? " · 已定位" : ""}</span>
      <input ref={replacement} type="file" accept=".png,image/png" hidden disabled={disabled || dirty} onChange={async (event) => {
        const file = event.currentTarget.files?.[0];
        event.currentTarget.value = "";
        if (!file) return;
        if (!/\.png$/i.test(file.name)) { onError("替换原稿仅支持 PNG"); return; }
        const uploadError = bagImportFileError([file], uploadLimits);
        if (uploadError) { onError(uploadError); return; }
        const previousInvalidation = invalidatedAutoRevision;
        setInvalidatedAutoRevision(item.revision);
        const result = await mutate(() => api.replaceBagImportSource(item.id, file, item.revision));
        if (result) { setDraft(draftFrom(result)); setView("source"); }
        else setInvalidatedAutoRevision(previousInvalidation);
      }} />
    </div> : null}
    <FieldGroup className="bag-import-item-fields">
      <Field data-invalid={!draft.title.trim()}><FieldLabel htmlFor="bag-item-title">名称</FieldLabel><Input id="bag-item-title" value={draft.title} disabled={disabled} aria-invalid={!draft.title.trim()} onChange={(event) => change({ title: event.target.value })} /></Field>
      <Field><FieldLabel>模板</FieldLabel><BagImportTemplateSelect value={draft.bag_type} disabled={disabled} label="任务模板" onChange={(bag_type) => change({ bag_type })} /></Field>
      <Field><FieldLabel>分类</FieldLabel><Select value={String(draft.category_id)} disabled={disabled} onValueChange={(value) => change({ category_id: Number(value) })}>
        <SelectTrigger aria-label="任务分类"><SelectValue /></SelectTrigger><SelectContent><SelectGroup>
          {!bagCategories.some((category) => category.id === draft.category_id) ? <SelectItem value={String(draft.category_id)}>{item.category_name || "默认分类"}</SelectItem> : null}
          {bagCategories.map((category) => <SelectItem key={category.id} value={String(category.id)}>{category.name}</SelectItem>)}
        </SelectGroup></SelectContent></Select></Field>
      <Field data-invalid={!isValidBagPrice(draft.price)}><FieldLabel htmlFor="bag-item-price">价格（元/捆）</FieldLabel><Input id="bag-item-price" type="text" inputMode="decimal" value={draft.price} disabled={disabled} aria-invalid={!isValidBagPrice(draft.price)} onChange={(event) => change({ price: event.target.value })} /></Field>
      <Field orientation="horizontal"><Checkbox className="bag-import-checkbox" id="bag-item-listed" checked={draft.is_listed} disabled={disabled} onCheckedChange={(value) => change({ is_listed: value === true })} /><FieldLabel htmlFor="bag-item-listed">上架</FieldLabel></Field>
    </FieldGroup>
    <div className="bag-import-editor-actions">
      <Button variant="outline" disabled={disabled || !dirty || !valid} onClick={() => void save()}><Save data-icon="inline-start" />保存修改</Button>
      <Button disabled={disabled || dirty || generating} onClick={() => void mutate(() => api.generateBagImportItem(item.id, item.revision))}><Sparkles data-icon="inline-start" />{item.status === "failed" ? (!source ? "重试预览" : "重试生成") : "重新生成"}</Button>
    </div>
    <Dialog open={expanded} onOpenChange={setExpanded}><DialogContent className="bag-import-image-dialog" aria-describedby={undefined}>
      <DialogHeader><DialogTitle>{labels[view]} · {item.title}</DialogTitle></DialogHeader><div className="bag-import-expanded-preview">{preview()}</div>
    </DialogContent></Dialog>
    {locating !== null && source ? <BagImportLocation source={source} rotation={draft.rotation} geometry={{ crop: draft.crop, quad_points: draft.quad_points }} automaticPoints={automaticPoints} automaticError={item.auto_quad_error} onClose={() => setLocating(null)} onApply={(geometry) => {
      if (item.revision === locating) change(geometry);
      else onError("任务已在其他页面更新，请重新打开定位");
    }} /> : null}
  </article>;
}
