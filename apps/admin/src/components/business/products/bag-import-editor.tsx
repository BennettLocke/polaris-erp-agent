import { validCost, type Supplier } from "./listing-cost";
import { useEffect, useImperativeHandle, useRef, useState, type ComponentProps, type ReactNode, type Ref } from "react";
import { ImagePlus, Maximize2, RotateCcw, RotateCw, Save, Sparkles } from "lucide-react";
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
import { BAG_STATUS, BAG_TYPES, bagAutomaticPoints, bagDefaultDimensions, bagDimensionsChanged, bagDimensionsDraft, bagEditorSource, bagGeometryWithAutomaticPoints, bagImportFileError, bagSaveNeedsGeneration, bagTimestamp, isValidBagPrice, parseBagDimensions, validBagGeometry, type BagImportUploadLimits } from "./bag-import-helpers";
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
type Draft = Pick<BagImportItem, "revision" | "title" | "bag_type" | "category_id" | "is_listed" | "rotation" | "crop"> & { price: string; cost_price: string; supplier: number; quad_points: NonNullable<BagImportItem["quad_points"]> | null; dimensions: ReturnType<typeof bagDimensionsDraft> };
function draftFrom(item: BagImportItem): Draft {
  return { revision: item.revision, title: item.title, bag_type: item.bag_type, category_id: item.category_id,
    is_listed: item.is_listed, rotation: item.rotation, crop: item.crop, quad_points: item.quad_points || null, price: String(item.price),
    supplier: item.supplier || 0, cost_price: String(item.cost_price ?? ""), dimensions: bagDimensionsDraft(item) };
}
export type BagImportEditorHandle = { save: () => Promise<boolean>; discard: () => void };
export function BagImportEditor({ item, suppliers, categories, busy, mutate, onDirty, onError, uploadLimits, editorRef, onSaveAvailable }: {
  suppliers: Supplier[];
  item: BagImportItem; categories: ProductCategory[]; busy: boolean; mutate: Mutate;
  onDirty: (dirty: boolean) => void; onError: (error: string) => void;
  uploadLimits: BagImportUploadLimits | null;
  editorRef?: Ref<BagImportEditorHandle>; onSaveAvailable?: (available: boolean) => void;
}) {
  const [draft, setDraft] = useState(() => draftFrom(item));
  const [dirty, setDirty] = useState(false);
  const [view, setView] = useState("main");
  const [locationMode, setLocationMode] = useState<"crop" | "quad">(item.crop ? "crop" : "quad");
  const [geometryChanged, setGeometryChanged] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const [imageFailures, setImageFailures] = useState<Record<string, string>>({});
  const [imageRetries, setImageRetries] = useState<Record<string, number>>({});
  const [invalidatedAutoRevision, setInvalidatedAutoRevision] = useState<number | null>(null);
  const replacement = useRef<HTMLInputElement>(null);
  const saving = useRef(false);
  const loaded = useRef({ revision: item.revision, source: bagEditorSource(item) });
  const expired = bagTimestamp(item.expires_at) <= Date.now() || item.status === "expired";
  const readOnly = expired || ["committed", "committing", "removed"].includes(item.status);
  const conflict = dirty && draft.revision !== item.revision;
  const generationQueued = ["queued", "preparing", "generating"].includes(item.status);
  const generating = generationQueued || item.editor_pending;
  const dimensionsUpdating = generationQueued && item.dimensions_updating && !expired;
  const disabled = busy || readOnly || !!generating || conflict;
  const stale = item.preview_stale || item.generated_revision !== item.revision || dirty;
  const geometryValid = !geometryChanged || (validBagGeometry(draft.crop, draft.quad_points) && (locationMode !== "quad" || draft.quad_points?.length === 4));
  const dimensions = parseBagDimensions(draft.dimensions.width, draft.dimensions.height);
  const valid = draft.title.trim().length > 0 && isValidBagPrice(draft.price) && validCost(draft.cost_price) && geometryValid && !!dimensions;
  useEffect(() => {
    if (!dirty) {
      setDraft(draftFrom(item)); setGeometryChanged(false);
      if (loaded.current.revision !== item.revision || loaded.current.source !== bagEditorSource(item)) {
        setLocationMode(item.crop ? "crop" : "quad");
      }
      loaded.current = { revision: item.revision, source: bagEditorSource(item) };
    }
  }, [item, dirty]);
  useEffect(() => { onSaveAvailable?.(dirty && valid && !disabled); }, [dirty, valid, disabled, onSaveAvailable]);
  function discard() {
    setDraft(draftFrom(item)); setDirty(false); setGeometryChanged(false); setInvalidatedAutoRevision(null);
    setLocationMode(item.crop ? "crop" : "quad"); onDirty(false);
  }
  useImperativeHandle(editorRef, () => ({ save: () => save(false), discard }));
  function change(patch: Partial<Draft>, forceDirty = false) {
    if (disabled || saving.current) return;
    if (patch.rotation !== undefined && patch.rotation !== draft.rotation) setInvalidatedAutoRevision(item.revision);
    const next = { ...draft, ...patch };
    const changed = forceDirty || JSON.stringify(next) !== JSON.stringify(draftFrom(item));
    setDraft(next); setDirty(changed); onDirty(changed);
  }
  async function save(generate = false): Promise<boolean> {
    if (!valid || disabled || saving.current || (!dirty && !generate)) return false;
    saving.current = true;
    const payload: BagImportPatch = { revision: draft.revision };
    for (const key of ["title", "bag_type", "category_id", "is_listed", "rotation", "crop", "quad_points"] as const) {
      if (JSON.stringify(draft[key]) !== JSON.stringify(item[key] ?? null)) Object.assign(payload, { [key]: draft[key] });
    }
    if (payload.quad_points) payload.crop = null;
    if (payload.crop) payload.quad_points = null;
    if (Number(draft.price) !== item.price) payload.price = Number(draft.price);
    if (draft.supplier !== (item.supplier || 0)) payload.supplier = draft.supplier;
    const cost = draft.cost_price ? Number(draft.cost_price) : null;
    if (cost !== (item.cost_price ?? null)) payload.cost_price = cost;
    if (JSON.stringify(draft.dimensions) !== JSON.stringify(bagDimensionsDraft(item))) {
      payload.dimensions_mm = draft.dimensions.custom ? dimensions! : null;
    }
    const dimensionsChanged = dirty && bagDimensionsChanged(item, dimensions!);
    let generationFailed = false;
    try {
      // Hold the existing mutation lock across both calls, using the saved revision.
      const result = await mutate(async () => {
        const saved = dirty ? await api.patchBagImportItem(item.id, payload) : item;
        if (!generate || !bagSaveNeedsGeneration(saved, dimensionsChanged)) return saved;
        try { return await api.generateBagImportItem(saved.id, saved.revision); }
        catch (error) {
          generationFailed = true;
          onError(error instanceof Error ? error.message : "修改已保存，生成失败，请重试生成");
          return saved;
        }
      });
      if (!result) return false;
      setDraft(draftFrom(result)); setDirty(false); setGeometryChanged(false); onDirty(false);
      return !generationFailed;
    } finally { saving.current = false; }
  }
  const source = bagEditorSource(item);
  const automaticPoints = bagAutomaticPoints(item, draft.rotation, invalidatedAutoRevision === item.revision);
  const previewGeometry = geometryChanged ? draft : bagGeometryWithAutomaticPoints(draft, automaticPoints);
  const sources: Record<string, string | null | undefined> = { source, standard: item.standard_url, main: item.main_url, detail: item.detail_url };
  const labels: Record<string, string> = { main: "主图", detail: "详情图", standard: "标准图", source: "原稿" };
  const visibleUrl = sources[view];
  function generatedPreview() {
    const failed = !!visibleUrl && imageFailures[view] === visibleUrl;
    if (visibleUrl && !failed) {
      let url = visibleUrl;
      if (imageRetries[view]) {
        const retried = new URL(url, window.location.href);
        retried.searchParams.set("_preview_retry", String(imageRetries[view]));
        url = retried.href;
      }
      return <img key={url} className="bag-import-generated-image" src={url} alt={labels[view]}
        onError={() => setImageFailures((current) => ({ ...current, [view]: visibleUrl! }))} />;
    }
    return <div className="bag-import-preview-empty" role={failed ? "alert" : "status"}>
      <span>{failed ? `${labels[view]}加载失败` : item.editor_error || (generating ? `${dimensionsUpdating ? "更新尺寸标注中" : BAG_STATUS[item.status]} · ${labels[view]}` : item.status === "failed" ? `${labels[view]}生成失败` : `暂无${labels[view]}`)}</span>
      {failed ? <Button variant="outline" size="sm" onClick={() => {
        setImageFailures((current) => { const next = { ...current }; delete next[view]; return next; });
        setImageRetries((current) => ({ ...current, [view]: (current[view] || 0) + 1 }));
      }}>重试加载</Button> : null}
      <Button variant="outline" size="sm" onClick={() => { setView("source"); setExpanded(false); }}>查看原稿</Button>
    </div>;
  }
  const imageTools = <>
    <BagImportIconButton label="顺时针旋转 90 度" disabled={disabled} onClick={() => { change({ rotation: ((draft.rotation + 90) % 360) as BagImportItem["rotation"], crop: null, quad_points: null }); setGeometryChanged(false); setLocationMode("quad"); }}><RotateCw /></BagImportIconButton>
    <BagImportIconButton label="还原原稿" disabled={disabled || (draft.rotation === 0 && !draft.crop && !draft.quad_points)} onClick={() => { change({ rotation: 0, crop: null, quad_points: null }); setGeometryChanged(false); setLocationMode("quad"); }}><RotateCcw /></BagImportIconButton>
    <BagImportIconButton label="替换原稿" disabled={disabled || dirty || !uploadLimits} onClick={() => replacement.current?.click()}><ImagePlus /></BagImportIconButton>
  </>;
  const preview = (large = false) => view === "source" ? source ? (!expanded || large) ? <BagImportLocation source={source} rotation={draft.rotation} geometry={previewGeometry}
    mode={locationMode} automaticPoints={automaticPoints} automaticError={item.auto_quad_error} disabled={disabled}
    onModeChange={setLocationMode} onChange={(geometry) => { change(geometry, true); setGeometryChanged(true); }}
    onUndo={() => {
      change({ rotation: item.rotation, crop: item.crop, quad_points: item.quad_points || null });
      setGeometryChanged(false); setInvalidatedAutoRevision(null); setLocationMode(item.crop ? "crop" : "quad");
    }} canUndo={geometryChanged || draft.rotation !== item.rotation} tools={imageTools} /> : <BagImportCropViewer source={source} rotation={draft.rotation} crop={previewGeometry.crop} quad_points={previewGeometry.quad_points} /> : <div className="bag-import-preview-empty" role={item.editor_error ? "alert" : "status"}>{item.editor_error || (item.status === "failed" && !item.editor_pending ? "原稿无法预览，请替换图片或重试预览" : "编辑预览准备中")}</div> : generatedPreview();
  const bagCategories = categories.filter((category) => category.id && category.is_enabled !== 0 &&
    (["bag", "bubble_bag"].includes(category.product_type || "") || category.name.includes("泡袋") || category.id === draft.category_id));
  return <article className="bag-import-editor" aria-label="泡袋任务详情">
    <div className="bag-import-editor-heading"><strong>{item.filename}</strong><Badge variant="outline">{expired ? "已过期" : BAG_STATUS[item.status]}</Badge></div>
    {item.code ? <span className="bag-import-meta">编号 {item.code}</span> : null}
    {item.target_product ? <p className="bag-import-warning" role="status">将更新已有商品：{item.target_product.title}（#{item.target_product.id}）</p> : null}
    {item.error ? <p className="form-error" role="alert">{item.error}</p> : null}
    {conflict ? <div className="bag-import-warning" role="alert">任务已在其他页面更新，当前修改不能覆盖新版本。<Button variant="outline" size="sm" onClick={discard}>放弃修改并加载最新</Button></div> : null}
    <div className="bag-import-editor-status">{dimensionsUpdating ? <p className="bag-import-meta" role="status">更新尺寸标注中</p> : stale && !readOnly ? <p className="bag-import-warning" role="status">{dirty ? "有未保存修改" : "预览已过期，请重新生成"}</p> : null}</div>
    <div className="bag-import-preview-heading">
      <Tabs value={view} onValueChange={setView}><TabsList>{Object.entries(labels).map(([key, label]) => <TabsTrigger key={key} value={key}>{label}</TabsTrigger>)}</TabsList></Tabs>
      <BagImportIconButton label="放大预览" disabled={!visibleUrl} onClick={() => setExpanded(true)}><Maximize2 /></BagImportIconButton>
    </div>
    <div className="bag-import-preview" data-inline={view === "source"}>{preview()}</div>
    {view === "source" ? <>
      {!source ? <div className="bag-import-image-tools">{imageTools}</div> : null}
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
    </> : null}
    <FieldGroup className="bag-import-item-fields">
      <Field data-invalid={!draft.title.trim()}><FieldLabel htmlFor="bag-item-title">名称</FieldLabel><Input id="bag-item-title" value={draft.title} disabled={disabled} aria-invalid={!draft.title.trim()} onChange={(event) => change({ title: event.target.value })} /></Field>
      <Field><FieldLabel>模板</FieldLabel><BagImportTemplateSelect value={draft.bag_type} disabled={disabled} label="任务模板" onChange={(bag_type) => {
        const size = bagDefaultDimensions(bag_type);
        change({ bag_type, dimensions: draft.dimensions.custom ? draft.dimensions : { width: String(size.width), height: String(size.height), custom: false } });
      }} /></Field>
      <Field><FieldLabel>分类</FieldLabel><Select value={String(draft.category_id)} disabled={disabled} onValueChange={(value) => change({ category_id: Number(value) })}>
        <SelectTrigger aria-label="任务分类"><SelectValue /></SelectTrigger><SelectContent><SelectGroup>
          {!bagCategories.some((category) => category.id === draft.category_id) ? <SelectItem value={String(draft.category_id)}>{item.category_name || "默认分类"}</SelectItem> : null}
          {bagCategories.map((category) => <SelectItem key={category.id} value={String(category.id)}>{category.name}</SelectItem>)}
        </SelectGroup></SelectContent></Select></Field>
      <Field data-invalid={!dimensions}><div className="bag-import-dimension-heading"><FieldLabel htmlFor="bag-item-width">宽度（mm）</FieldLabel></div><Input id="bag-item-width" type="text" inputMode="decimal" value={draft.dimensions.width} disabled={disabled} aria-invalid={!dimensions}
        onChange={(event) => change({ dimensions: { ...draft.dimensions, width: event.target.value, custom: true } })} /></Field>
      <Field data-invalid={!dimensions}><div className="bag-import-dimension-heading"><FieldLabel htmlFor="bag-item-height">高度（mm）</FieldLabel>
        <BagImportIconButton label="恢复模板默认尺寸" disabled={disabled || !draft.dimensions.custom} onClick={() => {
          const size = bagDefaultDimensions(draft.bag_type);
          change({ dimensions: { width: String(size.width), height: String(size.height), custom: false } });
        }}><RotateCcw /></BagImportIconButton></div><Input id="bag-item-height" type="text" inputMode="decimal" value={draft.dimensions.height} disabled={disabled} aria-invalid={!dimensions}
        onChange={(event) => change({ dimensions: { ...draft.dimensions, height: event.target.value, custom: true } })} /></Field>
      {!dimensions ? <p className="form-error bag-import-dimension-error" role="alert">宽度需为 10–300mm，高度需为 30–500mm，最多两位小数；高宽比需在 0.5–10 之间。</p> : null}
      <Field data-invalid={!isValidBagPrice(draft.price)}><FieldLabel htmlFor="bag-item-price">售价（元/捆）</FieldLabel><Input id="bag-item-price" type="text" inputMode="decimal" value={draft.price} disabled={disabled} aria-invalid={!isValidBagPrice(draft.price)} onChange={(event) => change({ price: event.target.value })} /></Field>
      <Field data-invalid={!validCost(draft.cost_price)}>
        <FieldLabel htmlFor="bag-item-cost">进货价（元/捆）</FieldLabel>
        <Input id="bag-item-cost" inputMode="decimal" value={draft.cost_price} disabled={disabled} placeholder={item.target_product ? "保留原进货价" : "选填"}
          aria-invalid={!validCost(draft.cost_price)} onChange={e=>change({cost_price:e.target.value})}/>
        {!validCost(draft.cost_price) && <span role="alert">请输入正数，最多两位小数</span>}
      </Field>
      <Field><FieldLabel>供货商</FieldLabel>
        <Select value={String(draft.supplier)} disabled={disabled || !suppliers.length} onValueChange={v=>change({supplier:Number(v)})}>
          <SelectTrigger aria-label="供货商"><SelectValue/></SelectTrigger>
          <SelectContent>
            <SelectItem value="0">{item.target_product ? "保留原供货商" : "未指定"}</SelectItem>
            {!!draft.supplier && !suppliers.some(s=>s.id===draft.supplier) && <SelectItem disabled value={String(draft.supplier)}>供货商不可用</SelectItem>}
            {suppliers.map(s=><SelectItem key={s.id} value={String(s.id)}>{s.name}</SelectItem>)}
          </SelectContent>
        </Select>
      </Field>
      <Field orientation="horizontal"><Checkbox className="bag-import-checkbox" id="bag-item-listed" checked={draft.is_listed} disabled={disabled} onCheckedChange={(value) => change({ is_listed: value === true })} /><FieldLabel htmlFor="bag-item-listed">上架</FieldLabel></Field>
    </FieldGroup>
    <div className="bag-import-editor-actions">
      <Button variant="outline" disabled={disabled || !dirty || !valid} onClick={() => void save(false)}><Save data-icon="inline-start" />保存修改</Button>
      {dirty ? <Button disabled={disabled || !valid} onClick={() => void save(true)}><Sparkles data-icon="inline-start" />保存并重新生成</Button> :
        <Button disabled={disabled} onClick={() => void save(true)}><Sparkles data-icon="inline-start" />{item.status === "failed" ? (!source ? "重试预览" : "重试生成") : "重新生成"}</Button>}
    </div>
    <Dialog open={expanded} onOpenChange={setExpanded}><DialogContent className="bag-import-image-dialog" aria-describedby={undefined}>
      <DialogHeader><DialogTitle>{labels[view]} · {item.title}</DialogTitle></DialogHeader><div className="bag-import-expanded-preview">{preview(true)}</div>
    </DialogContent></Dialog>
  </article>;
}
