import { useEffect, useRef, useState } from "react";
import { FileImage, RefreshCw, Upload, X } from "lucide-react";
import { caseApi, type CaseCategory, type CaseDraft, type CaseItem } from "@/api";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Field, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { CategorySelect, IconButton } from "./case-controls";
import { CasePreview } from "./case-preview";
import { draftQueue, limit, pickFiles, runBatch } from "./case-helpers";

type Row = {
  key: number;
  title: string;
  weight: string;
  typed?: boolean;
  category?: number;
  file?: File;
  draft?: CaseDraft;
  uploading?: boolean;
  error?: string;
};

const validWeight = (text: string) => /^\d{1,4}$/.test(text);

type Props = {
  item?: CaseItem;
  categories: CaseCategory[];
  initialCategory?: number;
  close: () => void;
  saved: (count: number) => void;
  cleanupFailed: () => void;
};

export function CaseEditor({ item, categories, initialCategory, close, saved, cleanupFailed }: Props) {
  const input = useRef<HTMLInputElement>(null);
  const serial = useRef(0);
  const saving = useRef(false);
  const mounted = useRef(false);
  const [shared, setShared] = useState(initialCategory);
  const [rows, setRows] = useState<Row[]>(item ? [
    { key: 0, title: item.title, weight: String(item.weight), category: item.category_id, typed: true }
  ] : []);
  const [warning, setWarning] = useState("");
  const [drag, setDrag] = useState(false);
  const [busy, setBusy] = useState(false);
  const [inspect, setInspect] = useState<number | null>(null);
  const [queue] = useState(() => draftQueue(caseApi.upload, async id => {
    try {
      await caseApi.discard(id);
    } catch {
      cleanupFailed();
    }
  }));

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      if (!saving.current) queue.clear();
    };
  }, [queue]);

  function change(key: number, patch: Partial<Row>) {
    setRows(current => current.map(row => row.key === key ? { ...row, ...patch } : row));
  }

  function enqueue({ key, file }: Row) {
    if (!file) return;
    queue.remove(key);
    change(key, { error: "", draft: undefined, uploading: false });
    void queue.add({
      key, file,
      start: () => change(key, { uploading: true }),
      fail: error => change(key, { uploading: false, error }),
      ready: draft => setRows(current => current.map(row => row.key === key ? {
        ...row, draft, uploading: false, title: row.typed ? row.title : draft.title || row.title
      } : row))
    });
  }

  function add(files: File[]) {
    if (!files.length || saving.current) return;
    const { accepted, errors } = pickFiles(files, item ? 1 : limit - rows.length);
    setWarning(errors.slice(0, 3).join("；") + (errors.length > 3 ? "…" : ""));
    if (!accepted.length) return;
    if (item) queue.remove(rows[0].key);
    const added = accepted.map(file => ({
      key: ++serial.current, file, weight: item ? rows[0].weight : "10",
      title: item ? rows[0].title : file.name.replace(/\.[^.]+$/, ""),
      typed: !!item,
      category: item ? rows[0].category : shared
    }));
    setRows(current => item ? added : [...current, ...added]);
    added.forEach(enqueue);
  }

  useEffect(() => {
    function paste(event: ClipboardEvent) {
      const files = Array.from(event.clipboardData?.files ?? []);
      if (!files.length || inspect !== null) return;
      event.preventDefault();
      add(files);
    }
    window.addEventListener("paste", paste);
    return () => window.removeEventListener("paste", paste);
  });

  function remove(row: Row) {
    queue.remove(row.key);
    if (item) setRows([{ key: 0, title: row.title, weight: row.weight, typed: true, category: row.category }]);
    else setRows(current => current.filter(r => r.key !== row.key));
  }

  const ready = rows.filter(r => validWeight(r.weight) && r.title.trim() && r.category != null &&
    (r.draft || (item && !r.file)) && categories.some(c => c.id === r.category && (c.is_active || c.id === item?.category_id)));
  const previews = rows.flatMap(row => {
    const source = row.draft ?? (!row.file ? item : undefined);
    return source ? [{ key: row.key, url: source.url, title: row.title || source.title,
      category_name: categories.find(c => c.id === row.category)?.name }] : [];
  });
  const current = previews.findIndex(p => p.key === inspect);

  async function save() {
    if (saving.current || !rows.length || ready.length !== rows.length) return;
    saving.current = true;
    setBusy(true);
    setWarning("");
    const failed = await runBatch(rows, async row => {
      if (!mounted.current) throw new Error("已取消");
      const values = { title: row.title.trim(), category_id: row.category! };
      const weight = Number(row.weight);
      if (!item) {
        await caseApi.create({ ...values, weight, draft_id: row.draft!.draft_id });
      } else if (!row.draft && item.title === values.title && item.category_id === values.category_id) {
        if (weight !== item.weight) await caseApi.update(item.id, { weight });
      } else {
        await caseApi.update(item.id, { ...values, weight: weight === item.weight ? undefined : weight, draft_id: row.draft?.draft_id });
      }
      queue.committed(row.key);
    });
    saving.current = false;
    const count = rows.length - failed.length;
    if (count) saved(count);
    if (!mounted.current) return queue.clear();
    if (!failed.length) return close();
    setRows(failed.map(({ item: row, error }) => ({ ...row, error })));
    setWarning((count ? "已保存 " + count + " 个案例，" : "") + "剩余 " + failed.length + " 个保存失败");
    setBusy(false);
  }

  return (
    <Dialog open onOpenChange={open => { if (!open && !saving.current) close(); }}>
      <DialogContent className="case-editor" showCloseButton={!busy}
        onInteractOutside={event => event.preventDefault()}
        onDragOver={e => { e.preventDefault(); if (!busy) setDrag(true); }}
        onDragLeave={e => { if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDrag(false); }}
        onDrop={e => { e.preventDefault(); setDrag(false); add(Array.from(e.dataTransfer.files)); }}>
        <DialogHeader>
          <DialogTitle>{item ? "编辑案例" : "新增案例"}</DialogTitle>
          <DialogDescription>{item ? item.code : "最多 50 张"} · JPG、PNG、WebP、EPS · 单张不超过 50 MB</DialogDescription>
        </DialogHeader>
        <div className="case-upload-bar">
          <input type="file" ref={input} hidden multiple={!item} accept=".jpg,.jpeg,.png,.webp,.eps"
            onChange={e => { add(Array.from(e.target.files ?? [])); e.target.value = ""; }} />
          <Button variant="outline" className="case-drop" data-drag={drag}
            disabled={busy || rows.length === limit} onClick={() => input.current?.click()}>
            <Upload />{item ? "替换图片" : "选择文件"} · 拖放或粘贴
          </Button>
          {!item && <Field>
            <FieldLabel>统一分类</FieldLabel>
            <CategorySelect categories={categories} value={shared} label="统一分类" disabled={busy}
              onChange={category => {
                setShared(category);
                setRows(current => current.map(row => ({ ...row, category })));
              }} />
          </Field>}
        </div>
        {!item && !categories.some(c => c.is_active) && <div className="form-error">暂无启用的案例分类</div>}
        {warning && <div className="form-error" role="alert">{warning}</div>}
        {!!rows.length && <div className="case-queue">
          {rows.map((row, index) => {
            const preview = row.draft ?? (!row.file ? item : undefined);
            return (
              <div key={row.key} className="case-row">
                <button className="case-row-image" type="button" disabled={!preview || busy}
                  aria-label={"查看大图 " + row.title} onClick={() => setInspect(row.key)}>
                  {preview ? <img src={preview.thumbnail_url || preview.url} alt={row.title} /> : <FileImage />}
                </button>
                <div className="case-row-fields">
                  <Input value={row.title} maxLength={120} aria-label={"案例标题 " + (index + 1)} placeholder="案例标题" disabled={busy}
                    onChange={e => change(row.key, { title: e.target.value, typed: true })} />
                  <CategorySelect categories={categories} value={row.category} label="案例分类" disabled={busy}
                    onChange={category => change(row.key, { category })} />
                  <div className="case-row-status">
                    <label className="case-weight-field">权重
                      <Input type="number" inputMode="numeric" min={0} max={9999} step={1} disabled={busy}
                        aria-label={"图片权重 " + (index + 1)} aria-invalid={!validWeight(row.weight)}
                        value={row.weight} onChange={e => change(row.key, { weight: e.target.value })} />
                    </label>
                    {!validWeight(row.weight) && <span role="alert" className="case-error">请输入 0 至 9999 的整数</span>}
                    {row.file && <span className="case-truncate" title={row.file.name}>{row.file.name}</span>}
                    {row.error ? <span role="alert" className="case-error">{row.error}</span> :
                      row.draft ? <span>{row.draft.width} × {row.draft.height}</span> :
                      row.file ? <span>{row.uploading ? "生成预览中…" : "等待上传"}</span> : null}
                  </div>
                </div>
                <div>
                  {row.error && row.file && <IconButton title={row.draft ? "重新上传" : "重试"} disabled={busy}
                    onClick={() => enqueue(row)}><RefreshCw /></IconButton>}
                  {row.file && <IconButton title={item ? "撤销替换" : "移除"} disabled={busy}
                    onClick={() => remove(row)}><X /></IconButton>}
                </div>
              </div>
            );
          })}
        </div>}
        <DialogFooter>
          {!item && <span className="case-muted">就绪 {ready.length} / {rows.length}</span>}
          <Button variant="outline" disabled={busy} onClick={close}>取消</Button>
          <Button disabled={busy || !rows.length || ready.length !== rows.length} onClick={save}>
            {busy ? "保存中…" : "确认保存"}
          </Button>
        </DialogFooter>
        {current >= 0 && <CasePreview item={previews[current]} position={current + 1} total={previews.length}
          move={step => setInspect(previews[current + step].key)} close={() => setInspect(null)} />}
      </DialogContent>
    </Dialog>
  );
}
