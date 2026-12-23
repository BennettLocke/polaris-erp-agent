import type { ProductItem, TaobaoDetailExportJob } from "@/types";
import type { BagImageExportTask } from "./bag-image-export-types";

export function isBagImageProduct(product: Pick<ProductItem, "product_type">) {
  return product.product_type === "bag" || product.product_type === "bubble_bag";
}

export function bagImageStorageKey(accountId?: string | number) {
  return `sjagent:bag-image-export-tasks:v1:${encodeURIComponent(String(accountId ?? "session"))}`;
}

export function parseBagImageTasks(raw: string): BagImageExportTask[] {
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((item): item is BagImageExportTask => !!item && item.kind === "bag-images"
      && typeof item.job?.job_id === "string" && item.job.job_id.startsWith("bix-")
      && typeof item.job.status === "string" && Array.isArray(item.job.steps))
      .slice(0, 30).map((task) => ({ ...task, includeMainImage: true, job: { ...task.job, include_main_image: true } }));
  } catch { return []; }
}

export function expireBagImageTask(task: BagImageExportTask): BagImageExportTask {
  const error = "任务已过期，请重新导出";
  return { ...task, expired: true, error, job: { ...task.job, status: "failed", message: error, error } };
}

export function reconcileBagImageTasks(tasks: BagImageExportTask[], ids: string[], jobs: TaobaoDetailExportJob[]) {
  const byId = new Map(jobs.map((job) => [job.job_id, job]));
  return tasks.map((task) => {
    if (!ids.includes(task.job.job_id)) return task;
    const job = byId.get(task.job.job_id);
    if (!job || ["expired", "unknown", "not_found"].includes(job.status)) return expireBagImageTask(task);
    return { ...task, job: { ...job, include_main_image: true }, error: job.error || "" };
  });
}
