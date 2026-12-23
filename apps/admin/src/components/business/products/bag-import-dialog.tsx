import { CostField, SupplierField, validCost } from "./listing-cost";
import { useEffect, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { ArrowLeft, Check, FolderOpen, Loader2, Plus, RefreshCw, Trash2 } from "lucide-react";
import { api } from "@/api";
import { AlertDialog, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogTitle } from "@/components/ui/dialog";
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from "@/components/ui/empty";
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { TooltipProvider } from "@/components/ui/tooltip";
import type { BagImportDefaults, BagImportItem, ProductCategory } from "@/types";
import { BAG_STATUS, BAG_TYPES, bagDefaultDimensions, bagDefaults, bagEditorSource, bagImportFileError, bagTimestamp, canSelectBagItem, formatBagFileSize, hasActiveBagItems, isValidBagPrice, pruneBagSelection, selectedBagItems } from "./bag-import-helpers";
import { BagImportEditor, BagImportIconButton, type BagImportEditorHandle } from "./bag-import-editor";
import { useBagImportTasks } from "./bag-import-tasks";
import { ListingFileDrop } from "./listing-file-drop";
import "./bag-import-styles.css";

function dateLabel(value: string) {
  const date = new Date(bagTimestamp(value));
  return Number.isNaN(date.valueOf()) ? value : date.toLocaleString("zh-CN", { month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hour12: false });
}
export function BagImportDialog({ mode: initialMode, categories, onBack, onClose, onCommitted }: {
  mode: "new" | "tasks"; categories: ProductCategory[]; onBack: () => void; onClose: () => void; onCommitted: () => void;
}) {
  const tasks = useBagImportTasks(onCommitted);
  const limits = useQuery({ queryKey: ["bag-import", "upload-limits"], queryFn: () => api.bagImportLimits(), staleTime: 300_000, retry: false });
  const [mode, setMode] = useState(initialMode);
  const [defaults, setDefaults] = useState<BagImportDefaults>(() => bagDefaults("岩茶"));
  const sources = useQuery({queryKey: ["bag-import", "suppliers"], queryFn: api.bagImportSuppliers, retry: false});
  const suppliers = sources.data?.suppliers ?? [];
  const [cost, setCost] = useState("");
  const [supplier, setSupplier] = useState(0);
  const [price, setPrice] = useState("18");
  const [files, setFiles] = useState<File[]>([]);
  const requestId = useRef(crypto.randomUUID());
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
    if (uploadError || !validPrice || !validCost(cost) || tasks.busy) return;
    const result = await tasks.mutate(() => api.createBagImportBatch(files, { ...defaults, price: Number(price), supplier, cost_price: cost ? Number(cost) : null, request_id: requestId.current }));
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
    <DialogContent className={mode === "new" ? "gi bag-import-new" : "bag-import-dialog"} onInteractOutside={(event) => event.preventDefault()}>
      <DialogTitle>{mode === "new" ? "自动上架泡袋" : "泡袋上架任务"}</DialogTitle>
      <DialogDescription>草稿保留 24 小时 · {mode === "new" ? "预览后确认" : batch ? `当前批次到期 ${dateLabel(batch.expires_at)}` : "暂无批次"}</DialogDescription>
      <div className="gi-tools">
        <Button variant="outline" disabled={tasks.busy} onClick={() => navigate(onBack)}><ArrowLeft/>返回</Button>
        {mode === "new" ?
          <Button variant="outline" disabled={tasks.busy} onClick={() => setMode("tasks")}><FolderOpen/>泡袋任务</Button> :
          <>
            <Button variant="outline" disabled={tasks.busy} onClick={() => navigate(() => setMode("new"))}><Plus/>新建任务</Button>
            <BagImportIconButton label="刷新泡袋任务" disabled={tasks.loading || tasks.busy} onClick={() => void tasks.refresh()}><RefreshCw /></BagImportIconButton>
          </>}
      </div>
      {tasks.error || limits.error ? <p className="form-error" role="alert">{tasks.error || "上传限制读取失败，上传已禁用"}</p> : null}
      {mode === "new" ? <div className="gi-batch">
        <ListingFileDrop accept=".png,.zip,image/png,application/zip" disabled={tasks.busy || !limits.data}
          heading={files.length ? `已选择 ${files.length} 个文件 · ${formatBagFileSize(files.reduce((sum, f) => sum + f.size, 0))}` : "拖入泡袋图片或文件夹"}
          description="每张 PNG 一款 · 可多选图片或上传单个 ZIP"
          onReadStart={() => setUploadFiles([])} onReadError={tasks.setError}
          onFiles={(entries) => {
            const supported = entries.filter(({file}) => /\.(png|zip)$/i.test(file.name)).map(({file}) => file);
            setUploadFiles(supported);
            if (!supported.length) tasks.setError("未找到 PNG 图片或 ZIP 压缩包");
          }}>
          {limits.isPending ? <span role="status">正在获取上传限制</span> : null}
          {limits.error ? <BagImportIconButton label="重新获取上传限制" disabled={limits.isFetching} onClick={() => void limits.refetch()}><RefreshCw /></BagImportIconButton> : null}
          {files.length ? <span className="bag-import-file-summary">{files.map(file => file.name).join("、")}</span> : null}
          {files.length && uploadError ? <b role="alert">{uploadError}</b> : null}
        </ListingFileDrop>
        <div className="gi-fields">
          <label>泡袋模板
            <select disabled={tasks.busy} value={defaults.bag_type} onChange={event => {
              const next = bagDefaults(event.target.value as BagImportDefaults["bag_type"]);
              setDefaults({...next, is_listed: defaults.is_listed});
              setPrice(String(next.price));
              requestId.current = crypto.randomUUID();
            }}>
              {BAG_TYPES.map(type => {
                const size = bagDefaultDimensions(type);
                return <option key={type} value={type}>{type} · {size.width} × {size.height} mm</option>;
              })}
            </select>
          </label>
          <label>默认售价（元 / 捆）
            <input id="bag-default-price" type="text" inputMode="decimal" value={price} disabled={tasks.busy} aria-invalid={!validPrice}
              onChange={event => { setPrice(event.target.value); requestId.current = crypto.randomUUID(); }}/>
            {!validPrice && <span role="alert">售价须大于 0，最多两位小数</span>}
          </label>
          <CostField unit="捆" value={cost} placeholder="选填，更新时保留原价" disabled={tasks.busy}
            set={v => { setCost(v); requestId.current = crypto.randomUUID(); }}/>
          <SupplierField items={suppliers} value={supplier} disabled={tasks.busy || !sources.data} empty="未指定，更新时保留原供货商"
            set={v => { setSupplier(v); requestId.current = crypto.randomUUID(); }}/>
        </div>
        <div className="gi-foot">
          <label className="gi-auto"><input type="checkbox" id="bag-default-listed" checked={defaults.is_listed} disabled={tasks.busy}
            onChange={event => { setDefaults({...defaults, is_listed: event.target.checked}); requestId.current = crypto.randomUUID(); }}/>自动上架</label>
          <Button disabled={tasks.busy || !!uploadError || !validPrice || !validCost(cost)} onClick={() => void upload()}>
            {tasks.busy ? <><Loader2 className="bag-import-spin"/>正在上传</> : "生成并预览"}
          </Button>
        </div>
      </div> : <>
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
        {item ? <BagImportEditor suppliers={suppliers} key={`${batch.id}:${item.id}`} item={item} categories={categories} busy={tasks.busy} mutate={tasks.mutate} uploadLimits={limits.data || null}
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
      </>}
      {sources.error && <Button variant="outline" onClick={() => void sources.refetch()}>供货商加载失败，点击重试</Button>}
      <AlertDialog open={!!confirmation} onOpenChange={(open) => { if (!open && !tasks.busy) setConfirmation(null); }}><AlertDialogContent>
        <AlertDialogHeader><AlertDialogTitle>{confirmation?.kind === "remove" ? "移除泡袋任务？" : "确认批量入库？"}</AlertDialogTitle><AlertDialogDescription>
          {confirmation?.kind === "remove" ? `将移除任务「${confirmation.item.title}」，不会删除已有商品。` : `已选 ${chosen.length} 项，其中 ${updates.length} 项会更新已有商品。`}
        </AlertDialogDescription></AlertDialogHeader>
        {confirmation?.kind === "commit" && updates.length ? <ul className="bag-import-update-list">{updates.map((candidate) => <li key={candidate.id}>{candidate.target_product?.title}（#{candidate.target_product?.id}）
          {candidate.cost_price != null && ` · 进货价改为 ${candidate.cost_price} 元/捆`}
          {!!candidate.supplier && ` · 供货商改为 ${suppliers.find(s=>s.id===candidate.supplier)?.name ?? "请核对"}`}
        </li>)}</ul> : null}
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
