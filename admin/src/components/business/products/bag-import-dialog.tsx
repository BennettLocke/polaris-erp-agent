import { useEffect, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Check, FolderClock, Loader2, Plus, RefreshCw, Trash2, Upload } from "lucide-react";
import { api } from "@/api";
import { AlertDialog, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from "@/components/ui/empty";
import { Field, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { TooltipProvider } from "@/components/ui/tooltip";
import type { BagImportDefaults, BagImportItem, ProductCategory } from "@/types";
import { BAG_STATUS, bagDefaults, bagEditorSource, bagImportFileError, bagTimestamp, canSelectBagItem, formatBagFileSize, hasActiveBagItems, isValidBagPrice, pruneBagSelection, selectedBagItems } from "./bag-import-helpers";
import { BagImportEditor, BagImportIconButton, BagImportTemplateSelect, type BagImportEditorHandle } from "./bag-import-editor";
import { useBagImportTasks } from "./bag-import-tasks";
import "./bag-import-styles.css";

function dateLabel(value: string) {
  const date = new Date(bagTimestamp(value));
  return Number.isNaN(date.valueOf()) ? value : date.toLocaleString("zh-CN", { month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hour12: false });
}
export function BagImportDialog({ mode: initialMode, categories, onClose, onCommitted }: {
  mode: "new" | "tasks"; categories: ProductCategory[]; onClose: () => void; onCommitted: () => void;
}) {
  const tasks = useBagImportTasks(onCommitted);
  const limits = useQuery({ queryKey: ["bag-import", "upload-limits"], queryFn: () => api.bagImportLimits(), staleTime: 300_000, retry: false });
  const [mode, setMode] = useState(initialMode);
  const [defaults, setDefaults] = useState<BagImportDefaults>(() => bagDefaults("岩茶"));
  const [price, setPrice] = useState("18");
  const [files, setFiles] = useState<File[]>([]);
  const requestId = useRef(crypto.randomUUID());
  const fileInput = useRef<HTMLInputElement>(null);
  const [batchId, setBatchId] = useState("");
  const [itemId, setItemId] = useState("");
  const [dirtyId, setDirtyId] = useState("");
  const editorRef = useRef<BagImportEditorHandle>(null);
  const [editorCanSave, setEditorCanSave] = useState(false);
  const [expiryTick, updateExpiry] = useState(0);
  const [pendingNavigation, setPendingNavigation] = useState<(() => void) | null>(null);
  const [selected, setSelected] = useState<Record<string, number>>({});
  const [confirmation, setConfirmation] = useState<{ kind: "commit"; items: { id: string; revision: number }[] } | { kind: "remove"; item: BagImportItem } | null>(null);
  const batch = tasks.batches.find((candidate) => candidate.id === batchId) || tasks.batches[0];
  const items = batch?.items.filter((item) => item.status !== "removed") || [];
  const item = items.find((candidate) => candidate.id === itemId) || items[0];
  const chosen = selectedBagItems(items, selected).filter((candidate) => candidate.id !== dirtyId);
  const updates = chosen.filter((candidate) => candidate.target_product);
  const activeCount = items.filter((candidate) => hasActiveBagItems([candidate])).length;
  const uploadError = bagImportFileError(files, limits.data || null);
  const validPrice = isValidBagPrice(price);
  useEffect(() => {
    setSelected((current) => pruneBagSelection(tasks.batches.flatMap((candidate) => candidate.items), current));
  }, [tasks.batches]);
  useEffect(() => {
    const future = tasks.batches.flatMap((candidate) => candidate.items.map((task) => bagTimestamp(task.expires_at))).filter((time) => time > Date.now());
    if (!future.length) return;
    const timer = setTimeout(() => updateExpiry((value) => value + 1), Math.min(2147483647, Math.max(1, Math.min(...future) - Date.now() + 20)));
    return () => clearTimeout(timer);
  }, [tasks.batches, expiryTick]);
  function navigate(action: () => void) {
    if (tasks.busy) return;
    if (dirtyId) setPendingNavigation(() => action);
    else action();
  }
  function close() {
    navigate(() => { setDirtyId(""); setSelected({}); onClose(); });
  }
  function setUploadFiles(next: File[]) {
    if (tasks.busy) return;
    setFiles(next);
    requestId.current = crypto.randomUUID();
    tasks.setError("");
  }
  async function upload() {
    if (uploadError || !validPrice || tasks.busy) return;
    const result = await tasks.mutate(() => api.createBagImportBatch(files, { ...defaults, price: Number(price), request_id: requestId.current }));
    if (result) {
      setBatchId(result.id);
      setItemId(result.items[0]?.id || "");
      setSelected({});
      setFiles([]);
      requestId.current = crypto.randomUUID();
      setMode("tasks");
    }
  }
  function selectItem(candidate: BagImportItem, checked: boolean) {
    if (tasks.busy || !canSelectBagItem(candidate) || dirtyId === candidate.id) return;
    setSelected((current) => {
      const next = { ...current };
      if (checked) next[candidate.id] = candidate.revision;
      else delete next[candidate.id];
      return next;
    });
  }
  async function confirm() {
    if (!confirmation || tasks.busy) return;
    if (confirmation.kind === "remove") {
      const target = confirmation.item;
      const result = await tasks.mutate(() => api.removeBagImportItem(target.id, target.revision));
      if (result) setConfirmation(null);
      return;
    }
    const current = selectedBagItems(items, selected).filter((candidate) => candidate.id !== dirtyId).map(({ id, revision }) => ({ id, revision }));
    if (!batch || !current.length || JSON.stringify(current) !== JSON.stringify(confirmation.items)) {
      tasks.setError("任务状态或版本已变化，请重新勾选后确认");
      setConfirmation(null);
      return;
    }
    const result = await tasks.mutate(() => api.commitBagImportBatch(batch.id, current, updates.length > 0));
    setConfirmation(null);
    // An uncertain response must be inspected through the task list, never blindly resubmitted.
    setSelected({});
    if (!result) tasks.setError("提交结果未确认，请刷新泡袋任务核对状态后再操作");
  }
  return <TooltipProvider><Dialog open onOpenChange={(open) => { if (!open) close(); }}>
    <DialogContent className="bag-import-dialog" onInteractOutside={(event) => event.preventDefault()}>
      <DialogHeader><DialogTitle>泡袋导入</DialogTitle><DialogDescription>任务保留 24 小时 · {batch ? `当前批次到期 ${dateLabel(batch.expires_at)}` : "等待上传"}</DialogDescription></DialogHeader>
      <div className="bag-import-topbar">
        <Tabs value={mode} onValueChange={(value) => setMode(value as "new" | "tasks")}><TabsList><TabsTrigger value="new"><Plus />添加泡袋</TabsTrigger><TabsTrigger value="tasks"><FolderClock />泡袋任务{tasks.batches.length ? ` (${tasks.batches.length})` : ""}</TabsTrigger></TabsList></Tabs>
        <BagImportIconButton label="刷新泡袋任务" disabled={tasks.loading || tasks.busy} onClick={() => void tasks.refresh()}><RefreshCw /></BagImportIconButton>
      </div>
      {tasks.error || limits.error ? <p className="form-error" role="alert">{tasks.error || "上传限制读取失败，上传已禁用"}</p> : null}
      {mode === "new" ? <div className="bag-import-upload">
        <FieldGroup className="bag-import-defaults">
          <Field><FieldLabel>批次模板</FieldLabel><BagImportTemplateSelect value={defaults.bag_type} disabled={tasks.busy} label="批次模板" onChange={(bag_type) => {
            const next = bagDefaults(bag_type);
            setDefaults((current) => ({ ...current, bag_type, price: next.price }));
            setPrice(String(next.price));
            requestId.current = crypto.randomUUID();
          }} /></Field>
          <Field data-invalid={!validPrice}><FieldLabel htmlFor="bag-default-price">默认价格（元/捆）</FieldLabel><Input id="bag-default-price" type="text" inputMode="decimal" value={price} disabled={tasks.busy} aria-invalid={!validPrice} onChange={(event) => { setPrice(event.target.value); requestId.current = crypto.randomUUID(); }} /></Field>
          <Field orientation="horizontal"><Checkbox className="bag-import-checkbox" id="bag-default-listed" checked={defaults.is_listed} disabled={tasks.busy} onCheckedChange={(value) => { setDefaults((current) => ({ ...current, is_listed: value === true })); requestId.current = crypto.randomUUID(); }} /><FieldLabel htmlFor="bag-default-listed">默认上架</FieldLabel></Field>
        </FieldGroup>
        <div className="bag-import-file-drop" onDragOver={(event) => event.preventDefault()} onDrop={(event) => { event.preventDefault(); setUploadFiles(Array.from(event.dataTransfer.files)); }}>
          <input ref={fileInput} type="file" multiple accept=".png,.zip,image/png,application/zip" hidden disabled={tasks.busy} onChange={(event) => { setUploadFiles(Array.from(event.currentTarget.files || [])); event.currentTarget.value = ""; }} />
          <Button variant="outline" disabled={tasks.busy || !limits.data} onClick={() => fileInput.current?.click()}><Upload data-icon="inline-start" />选择 PNG / ZIP</Button>
          {limits.data ? <span className="bag-import-meta">PNG ≤ {formatBagFileSize(limits.data.image_bytes)} · ZIP / 整批 ≤ {formatBagFileSize(limits.data.batch_bytes)} · 单张 ≤ {limits.data.image_pixels / 10000} 万像素</span> : null}
          <span className="bag-import-file-summary">{files.length ? files.map((file) => `${file.name}（${formatBagFileSize(file.size)}）`).join("、") : "多张 PNG 或一个 ZIP"}</span>
          {limits.isPending ? <span className="bag-import-meta" role="status">正在获取上传限制</span> : null}
          {limits.error ? <BagImportIconButton label="重新获取上传限制" disabled={limits.isFetching} onClick={() => void limits.refetch()}><RefreshCw /></BagImportIconButton> : null}
          {files.length && uploadError ? <p className="form-error">{uploadError}</p> : null}
          <Button disabled={tasks.busy || !!uploadError || !validPrice} onClick={() => navigate(() => void upload())}>{tasks.busy ? <Loader2 className="bag-import-spin" /> : <Plus data-icon="inline-start" />}创建任务</Button>
        </div>
      </div> : null}
      <div className="bag-import-batchbar">
        {tasks.batches.length > 1 ? <Select value={batch?.id} disabled={tasks.busy} onValueChange={(id) => {
          navigate(() => { setBatchId(id); setItemId(""); setSelected({}); });
        }}><SelectTrigger aria-label="选择泡袋批次"><SelectValue /></SelectTrigger><SelectContent><SelectGroup>
          {tasks.batches.map((candidate) => <SelectItem key={candidate.id} value={candidate.id}>{dateLabel(candidate.created_at)} · {candidate.items.length} 项 · {candidate.id.slice(-6)}</SelectItem>)}
        </SelectGroup></SelectContent></Select> : <strong>{batch ? `批次 ${batch.id.slice(-8)}` : "泡袋任务"}</strong>}
        <span className="bag-import-meta" role="status">共 {items.length} 项 · 排队/处理中 {activeCount} 项 · 待确认 {items.filter((candidate) => canSelectBagItem(candidate)).length} 项</span>
      </div>
      {batch && items.length ? <div className="bag-import-workspace">
        <div className="bag-import-task-list" aria-label="泡袋任务列表">
          {items.map((candidate) => {
            const selectable = canSelectBagItem(candidate) && dirtyId !== candidate.id;
            const checked = selectable && selected[candidate.id] === candidate.revision;
            return <div className="bag-import-task-row" data-active={candidate.id === item?.id} key={candidate.id}>
              <Checkbox className="bag-import-checkbox" aria-label={`选择 ${candidate.title}`} checked={checked} disabled={!selectable || tasks.busy} onCheckedChange={(value) => selectItem(candidate, value === true)} />
              <button type="button" className="bag-import-task-button" onClick={() => {
                if (candidate.id !== item?.id) navigate(() => setItemId(candidate.id));
              }}>
                {candidate.main_url || bagEditorSource(candidate) ? <img className="bag-import-task-thumbnail" src={candidate.main_url || bagEditorSource(candidate)!} width={40} height={56} loading="lazy" alt="" /> : null}
                <span className="bag-import-task-copy"><strong>{candidate.index}. {candidate.title || candidate.filename}</strong><span>{candidate.filename}</span>
                  <span>{candidate.bag_type} · {bagTimestamp(candidate.expires_at) <= Date.now() ? "已过期" : BAG_STATUS[candidate.status]}{candidate.preview_stale ? " · 预览过期" : ""}{candidate.target_product ? " · 更新已有商品" : ""}</span>
                  {candidate.error ? <span className="bag-import-task-error">{candidate.error}</span> : null}
                </span>
              </button>
              <BagImportIconButton label={`移除 ${candidate.title}`} disabled={tasks.busy || dirtyId === candidate.id || ["committing", "committed", "expired"].includes(candidate.status)} onClick={() => setConfirmation({ kind: "remove", item: candidate })}><Trash2 /></BagImportIconButton>
            </div>;
          })}
        </div>
        {item ? <BagImportEditor key={`${batch.id}:${item.id}`} item={item} categories={categories} busy={tasks.busy} mutate={tasks.mutate} uploadLimits={limits.data || null}
          editorRef={editorRef} onSaveAvailable={setEditorCanSave}
          onDirty={(dirty) => {
            setDirtyId(dirty ? item.id : "");
            if (dirty) setSelected((current) => { const next = { ...current }; delete next[item.id]; return next; });
          }} onError={tasks.setError} /> : null}
      </div> : <Empty><EmptyHeader><EmptyTitle>{tasks.loading ? "正在加载任务" : "暂无泡袋任务"}</EmptyTitle><EmptyDescription>{tasks.loading ? "" : "当前没有可恢复的批次"}</EmptyDescription></EmptyHeader></Empty>}
      <DialogFooter className="bag-import-footer"><span role="status">已选 {chosen.length} 项{updates.length ? ` · 更新已有商品 ${updates.length} 项` : ""}</span>
        <Button variant="outline" disabled={tasks.busy} onClick={close}>关闭</Button>
        <Button disabled={tasks.busy || !chosen.length} onClick={() => setConfirmation({ kind: "commit", items: chosen.map(({ id, revision }) => ({ id, revision })) })}><Check data-icon="inline-start" />确认入库 ({chosen.length})</Button>
      </DialogFooter>
      <AlertDialog open={!!confirmation} onOpenChange={(open) => { if (!open && !tasks.busy) setConfirmation(null); }}><AlertDialogContent>
        <AlertDialogHeader><AlertDialogTitle>{confirmation?.kind === "remove" ? "移除泡袋任务？" : "确认批量入库？"}</AlertDialogTitle><AlertDialogDescription>
          {confirmation?.kind === "remove" ? `将移除任务「${confirmation.item.title}」，不会删除已有商品。` : `已选 ${chosen.length} 项，其中 ${updates.length} 项会更新已有商品。`}
        </AlertDialogDescription></AlertDialogHeader>
        {confirmation?.kind === "commit" && updates.length ? <ul className="bag-import-update-list">{updates.map((candidate) => <li key={candidate.id}>{candidate.target_product?.title}（#{candidate.target_product?.id}）</li>)}</ul> : null}
        <AlertDialogFooter><AlertDialogCancel disabled={tasks.busy}>取消</AlertDialogCancel><Button disabled={tasks.busy} onClick={() => void confirm()}>{tasks.busy ? <Loader2 className="bag-import-spin" /> : <Check data-icon="inline-start" />}确认</Button></AlertDialogFooter>
      </AlertDialogContent></AlertDialog>
      <AlertDialog open={!!pendingNavigation} onOpenChange={(open) => { if (!open && !tasks.busy) setPendingNavigation(null); }}><AlertDialogContent>
        <AlertDialogHeader><AlertDialogTitle>有未保存的修改</AlertDialogTitle><AlertDialogDescription>保存后继续，或放弃当前修改。</AlertDialogDescription></AlertDialogHeader>
        {tasks.error ? <p className="form-error" role="alert">{tasks.error}</p> : null}
        <AlertDialogFooter><AlertDialogCancel disabled={tasks.busy}>继续编辑</AlertDialogCancel><Button variant="destructive" disabled={tasks.busy} onClick={() => {
          const action = pendingNavigation;
          setPendingNavigation(null);
          editorRef.current?.discard();
          setDirtyId("");
          action?.();
        }}>放弃修改</Button><Button disabled={tasks.busy || !editorCanSave} onClick={async () => {
          const action = pendingNavigation;
          if (await editorRef.current?.save()) {
            setPendingNavigation(null); setDirtyId(""); action?.();
          }
        }}>保存后继续</Button></AlertDialogFooter>
      </AlertDialogContent></AlertDialog>
    </DialogContent>
  </Dialog></TooltipProvider>;
}
