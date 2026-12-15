import { useEffect, useRef, useState } from "react";
import { Download, RefreshCw } from "lucide-react";
import { api } from "@/api";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import type { TaobaoDetailExportJob } from "@/types";
import type { BagImageExportPreview } from "./bag-image-export-types";
import "./bag-image-export.css";

export function BagImageExportDialog({ skuId, onClose, onStarted }: {
  skuId: number;
  onClose: () => void;
  onStarted: (job: TaobaoDetailExportJob, title: string) => void;
}) {
  const [preview, setPreview] = useState<BagImageExportPreview | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [revision, setRevision] = useState(0);
  const requestId = useRef<string | null>(null);
  const submitting = useRef(false);
  const mounted = useRef(true);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  useEffect(() => {
    let disposed = false;
    setLoading(true);
    setPreview(null);
    setError("");
    void api.bagImageExportPreview(skuId).then((data) => {
      if (disposed) return;
      if (!data.manifest_token || !data.groups.some((group) => group.key === "main" && group.images.length)
        || !data.groups.some((group) => group.key === "detail" && group.images.length)) throw new Error("缺少主图或详情图，无法导出");
      setPreview(data);
    }).catch((err) => { if (!disposed) setError(err instanceof Error ? err.message : "图片预览加载失败"); })
      .finally(() => { if (!disposed) setLoading(false); });
    return () => { disposed = true; };
  }, [skuId, revision]);

  async function start() {
    if (!preview || loading || submitting.current) return;
    submitting.current = true;
    setBusy(true);
    setError("");
    try {
      requestId.current ??= crypto.randomUUID();
      const job = await api.startBagImageExport(skuId, { manifest_token: preview.manifest_token, request_id: requestId.current });
      onStarted(job, preview.title);
      if (mounted.current) onClose();
    } catch (err) { if (mounted.current) setError(err instanceof Error ? err.message : "泡袋图片导出失败"); }
    finally { submitting.current = false; if (mounted.current) setBusy(false); }
  }

  return <Dialog open onOpenChange={(open) => { if (!open && !busy) onClose(); }}>
    <DialogContent className="bag-image-export-dialog" showCloseButton={!busy}>
      <DialogHeader>
        <DialogTitle>导出泡袋图片</DialogTitle>
        <DialogDescription>{preview ? `${preview.title} · ${preview.image_count} 张原图` : "图片清单"}</DialogDescription>
      </DialogHeader>
      <div className="bag-image-export-body" aria-busy={loading}>
        {loading ? <p role="status">正在加载图片…</p> : null}
        {preview?.groups.map((group) => <section className="bag-image-export-group" key={group.key}>
          <h3>{group.label}<span>{group.images.length} 张</span></h3>
          <ol>{group.images.map((image, index) => <li key={`${image.url}-${index}`}>
            <img src={image.url} alt={image.name} loading="lazy" />
            <span title={image.name}>{index + 1}. {image.name}</span>
          </li>)}</ol>
        </section>)}
        {error ? <p role="alert" className="bag-image-export-error">{error}</p> : null}
      </div>
      <DialogFooter>
        {preview && error ? <Button variant="outline" disabled={busy} onClick={() => void start()}>重试提交</Button> : null}
        {!preview && !loading ? <Button variant="outline" onClick={() => setRevision((value) => value + 1)}><RefreshCw />重新加载</Button> : null}
        <Button variant="outline" disabled={busy} onClick={onClose}>取消</Button>
        <Button disabled={loading || busy || !preview || !!error} onClick={() => void start()}><Download />{busy ? "提交中" : "开始导出"}</Button>
      </DialogFooter>
    </DialogContent>
  </Dialog>;
}
