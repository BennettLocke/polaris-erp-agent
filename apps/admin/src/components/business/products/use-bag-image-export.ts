import { useEffect, useRef, useState } from "react";
import { ApiError, api } from "@/api";
import type { TaobaoDetailExportJob } from "@/types";
import { bagImageStorageKey, expireBagImageTask, parseBagImageTasks, reconcileBagImageTasks } from "./bag-image-export-helpers";
import type { BagImageExportTask } from "./bag-image-export-types";

export function useBagImageExport() {
  const [tasks, setTasks] = useState<BagImageExportTask[]>([]);
  const [storageKey, setStorageKey] = useState<string | null>(null);
  const [downloadingJobId, setDownloadingJobId] = useState("");
  const downloading = useRef(false);
  // Without a verified account, keep jobs in memory instead of sharing another account's history.
  useEffect(() => {
    let disposed = false;
    void api.me().then(({ user }) => {
      if (disposed || !user.id) return;
      const key = bagImageStorageKey(user.id);
      let stored: BagImageExportTask[] = [];
      try { stored = parseBagImageTasks(window.localStorage.getItem(key) || "[]"); } catch { /* Memory-only fallback. */ }
      setTasks((current) => [...current, ...stored.filter((task) => !current.some((item) => item.job.job_id === task.job.job_id))].slice(0, 30));
      setStorageKey(key);
      const ids = stored.filter((task) => !task.expired).map((task) => task.job.job_id);
      if (ids.length) {
        void api.bagImageExportJobs(ids).then((data) => {
          if (!disposed && Array.isArray(data.list)) setTasks((current) => reconcileBagImageTasks(current, ids, data.list));
        }).catch(() => { /* A network error is not evidence of expiration. */ });
      }
    }).catch(() => { /* Authentication failure must not expose cached jobs. */ });
    return () => { disposed = true; };
  }, []);

  useEffect(() => {
    if (!storageKey) return;
    try { window.localStorage.setItem(storageKey, JSON.stringify(tasks.slice(0, 30))); } catch { /* Memory-only fallback. */ }
  }, [storageKey, tasks]);

  const pollIds = tasks.filter((task) => !task.expired && ["pending", "running"].includes(task.job.status)).map((task) => task.job.job_id).join(",");
  useEffect(() => {
    if (!pollIds) return;
    const ids = pollIds.split(",");
    let disposed = false;
    let inFlight = false;
    async function refresh() {
      if (inFlight) return;
      inFlight = true;
      try {
        const data = await api.bagImageExportJobs(ids);
        if (!disposed && Array.isArray(data.list)) setTasks((current) => reconcileBagImageTasks(current, ids, data.list));
      } catch { /* Preserve snapshots on transport/server failures. */ }
      finally { inFlight = false; }
    }
    void refresh();
    const timer = window.setInterval(refresh, 3000);
    return () => { disposed = true; window.clearInterval(timer); };
  }, [pollIds]);

  function add(job: TaobaoDetailExportJob, productName: string) {
    if (!job.job_id.startsWith("bix-")) throw new Error("泡袋导出任务编号无效");
    const task: BagImageExportTask = { kind: "bag-images", job: { ...job, include_main_image: true }, productName, productId: job.product_id, includeMainImage: true, createdAt: Date.now() };
    setTasks((current) => [task, ...current.filter((item) => item.job.job_id !== job.job_id)].slice(0, 30));
  }

  async function download(task: BagImageExportTask) {
    if (downloading.current || task.expired || task.job.status !== "completed") return;
    downloading.current = true;
    setDownloadingJobId(task.job.job_id);
    try {
      const file = await api.downloadBagImageExportJob(task.job.job_id, task.job.filename || "bag-images.zip");
      const url = URL.createObjectURL(file.blob);
      const anchor = document.createElement("a");
      anchor.href = url;
      anchor.download = file.filename;
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
      setTasks((current) => current.map((item) => item.job.job_id === task.job.job_id ? { ...item, downloaded: true, error: "" } : item));
    } catch (err) {
      setTasks((current) => current.map((item) => item.job.job_id !== task.job.job_id ? item
        : err instanceof ApiError && [404, 410].includes(err.status) ? expireBagImageTask(item)
        : { ...item, error: err instanceof Error ? err.message : "泡袋图片下载失败" }));
    } finally { downloading.current = false; setDownloadingJobId(""); }
  }

  return { tasks, add, download, downloadingJobId, remove: (id: string) => setTasks((current) => current.filter((task) => task.job.job_id !== id)) };
}
