import { useEffect, useRef, useState } from "react";
import { Download, RefreshCw } from "lucide-react";
import { api } from "@/api";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import type { TaobaoDetailExportJob } from "@/types";
import "./bag-image-export.css";

type Candidate = { id: number; title: string };
type Preview = Awaited<ReturnType<typeof api.bagImageExportBatchPreview>>;

export function BagImageExportBatchDialog({ products, onClose, onStarted }: {
  products: Candidate[];
  onClose: () => void;
  onStarted: (job: TaobaoDetailExportJob, title: string) => void;
}) {
  const [selected, setSelected] = useState<number[]>([]);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [revision, setRevision] = useState(0);
  const submitting = useRef(false);
  const requestId = useRef<string | null>(null);
  const mounted = useRef(true);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  useEffect(() => {
    let disposed = false;
    setPreview(null);
    setError("");
    requestId.current = null;
    setLoading(selected.length > 0);
    if (selected.length) void api.bagImageExportBatchPreview(selected).then((data) => {
      if (disposed) return;
      if (!data.manifest_token || data.products.length !== selected.length || !data.image_count
        || !selected.every((id) => data.products.some((product) => product.product_id === id))) {
        throw new Error("图片清单不完整，请重新预览");
      }
      setPreview(data);
    }).catch((err) => { if (!disposed) setError(err instanceof Error ? err.message : "图片预览失败"); })
      .finally(() => { if (!disposed) setLoading(false); });
    return () => { disposed = true; };
  }, [selected, revision]);

  function select(ids: number[]) {
    if (submitting.current) return;
    setPreview(null);
    setSelected(ids);
  }
  async function start() {
    if (!preview || loading || submitting.current || !selected.length || selected.length > 20) return;
    submitting.current = true;
    setBusy(true);
    setError("");
    try {
      requestId.current ??= crypto.randomUUID();
      const job = await api.startBagImageExportBatch({ product_ids: selected, manifest_token: preview.manifest_token, request_id: requestId.current });
      onStarted(job, preview.title);
      if (mounted.current) onClose();
    } catch (err) { if (mounted.current) setError(err instanceof Error ? err.message : "批量导出失败"); }
    finally { submitting.current = false; if (mounted.current) setBusy(false); }
  }
  const all = products.length > 0 && products.slice(0, 20).every((product) => selected.includes(product.id));
  return <Dialog open onOpenChange={(open) => { if (!open && !busy) onClose(); }}>
    <DialogContent className="bag-image-export-dialog" showCloseButton={!busy}>
      <DialogHeader><DialogTitle>批量导出泡袋</DialogTitle>
        <DialogDescription>已选 {selected.length}/20 款{preview ? ` · ${preview.image_count} 张原图 · 1 个 ZIP` : ""}</DialogDescription>
      </DialogHeader>
      <div className="bag-image-export-body" aria-busy={loading}>
        {products.length ? <>
          <label className="bag-batch-row"><Checkbox checked={all ? true : selected.length ? "indeterminate" : false}
            disabled={busy} onCheckedChange={() => select(all ? [] : products.slice(0, 20).map((product) => product.id))} />
            <span>{products.length > 20 ? "全选（前20款）" : "全选"}</span></label>
          {products.map((product) => <label className="bag-batch-row" key={product.id}>
            <Checkbox checked={selected.includes(product.id)} disabled={busy || (!selected.includes(product.id) && selected.length >= 20)}
              onCheckedChange={(checked) => select(checked === true ? [...selected, product.id] : selected.filter((id) => id !== product.id))} />
            <span>{product.title}</span>
            <small>{preview?.products.find((item) => item.product_id === product.id)?.image_count !== undefined
              ? `${preview.products.find((item) => item.product_id === product.id)!.image_count} 张原图` : ""}</small>
          </label>)}
        </> : <p>当前页没有可导出的泡袋</p>}
        {loading ? <p role="status">正在预览图片清单…</p> : null}
        {error ? <p role="alert" className="bag-image-export-error">{error}</p> : null}
      </div>
      <DialogFooter>
        {error && !preview ? <Button variant="outline" disabled={busy || loading} onClick={() => setRevision((value) => value + 1)}><RefreshCw />重新预览</Button> : null}
        <Button variant="outline" disabled={busy} onClick={onClose}>取消</Button>
        <Button disabled={!preview || loading || busy} onClick={() => void start()}><Download />{busy ? "提交中" : error && preview ? "重试提交" : "开始导出"}</Button>
      </DialogFooter>
    </DialogContent>
  </Dialog>;
}
