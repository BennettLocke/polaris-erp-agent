import type { CaseDraft, CaseItem } from "@/api";

export const limit = 50;

export function pickFiles(files: File[], available: number) {
  const accepted: File[] = [];
  const errors: string[] = [];
  for (const file of files) {
    if (!/\.(jpe?g|png|webp|eps)$/i.test(file.name)) {
      errors.push(file.name + "：格式不支持");
    } else if (!file.size || file.size > 50 * 1024 * 1024) {
      errors.push(file.name + (file.size ? "：超过 50 MB" : "：文件为空"));
    } else if (accepted.length >= available) {
      errors.push("超出数量限制，其余文件未添加");
      break;
    } else {
      accepted.push(file);
    }
  }
  return { accepted, errors };
}

export function message(error: unknown) {
  return error instanceof Error ? error.message : "操作失败，请重试";
}

export function selectPage(selected: CaseItem[], items: CaseItem[], checked: boolean) {
  const ids = new Set(items.map(item => item.id));
  const rest = selected.filter(item => !ids.has(item.id));
  return checked ? [...rest, ...items] : rest;
}

export async function runBatch<T>(items: T[], action: (item: T) => Promise<unknown>) {
  const failed = [];
  for (const item of items) {
    try {
      await action(item);
    } catch (error) {
      failed.push({ item, error: message(error) });
    }
  }
  return failed;
}

type Upload = {
  key: number;
  file: File;
  start: () => void;
  ready: (draft: CaseDraft) => void;
  fail: (error: string) => void;
};

export function draftQueue(upload: (file: File) => Promise<CaseDraft>, discard: (id: string) => Promise<unknown>) {
  const waiting = new Map<number, Upload>();
  const drafts = new Map<number, string>();
  let running = false;

  async function pump() {
    if (running) return;
    running = true;
    while (waiting.size) {
      const job = waiting.values().next().value!;
      job.start();
      try {
        // Keep the request alive so a late response can still be discarded.
        const draft = await upload(job.file);
        if (waiting.get(job.key) === job) {
          drafts.set(job.key, draft.draft_id);
          job.ready(draft);
        } else {
          void discard(draft.draft_id);
        }
      } catch (error) {
        if (waiting.get(job.key) === job) job.fail(message(error));
      }
      if (waiting.get(job.key) === job) waiting.delete(job.key);
    }
    running = false;
  }

  function remove(key: number) {
    waiting.delete(key);
    const draft = drafts.get(key);
    drafts.delete(key);
    if (draft) void discard(draft);
  }

  return {
    add(job: Upload) {
      waiting.set(job.key, job);
      return pump();
    },
    remove,
    committed(key: number) {
      drafts.delete(key);
    },
    clear() {
      waiting.clear();
      drafts.forEach((_, key) => remove(key));
    }
  };
}
