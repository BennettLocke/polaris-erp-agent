import { useCallback, useEffect, useRef, useState } from "react";
import { api } from "@/api";
import type { BagImportBatch, BagImportItem } from "@/types";
import { BAG_IMPORT_POLL_MS, hasActiveBagItems } from "./bag-import-helpers";

export function useBagImportTasks(onCommitted: () => void) {
  const [batches, setBatches] = useState<BagImportBatch[]>([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const alive = useRef(false);
  const lock = useRef(false);
  const epoch = useRef(0);
  const controller = useRef<AbortController | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const snapshot = useRef<BagImportBatch[]>([]);
  const callback = useRef(onCommitted);
  callback.current = onCommitted;
  const committed = useRef(new Set<string>());
  const initialized = useRef(false);
  const refreshRef = useRef<() => Promise<void>>(async () => {});

  const accept = useCallback((next: BagImportBatch[]) => {
    if (!alive.current) return;
    let changed = false;
    for (const batch of next) for (const item of batch.items) {
      if (item.status === "committed" && !committed.current.has(item.id)) {
        committed.current.add(item.id);
        if (initialized.current) changed = true;
      }
    }
    initialized.current = true;
    snapshot.current = next;
    setBatches(next);
    if (changed) callback.current();
  }, []);
  const schedule = useCallback(() => {
    clearTimeout(timer.current);
    if (alive.current && snapshot.current.some((batch) => hasActiveBagItems(batch.items))) {
      timer.current = setTimeout(() => void refreshRef.current(), BAG_IMPORT_POLL_MS);
    }
  }, []);
  const refresh = useCallback(async (clearError = true) => {
    if (!alive.current || lock.current) return;
    clearTimeout(timer.current);
    controller.current?.abort();
    const abort = new AbortController();
    controller.current = abort;
    const ticket = ++epoch.current;
    setLoading(true);
    try {
      const result = await api.bagImportBatches({ signal: abort.signal });
      if (!alive.current || ticket !== epoch.current) return;
      accept(result.batches);
      if (clearError) setError("");
    } catch (err) {
      if (!alive.current || ticket !== epoch.current || abort.signal.aborted) return;
      setError(err instanceof Error ? err.message : "任务加载失败");
    } finally {
      if (alive.current && ticket === epoch.current) {
        setLoading(false);
        schedule();
      }
    }
  }, [accept, schedule]);
  refreshRef.current = () => refresh(false);
  useEffect(() => {
    alive.current = true;
    void refresh();
    return () => {
      alive.current = false;
      ++epoch.current;
      controller.current?.abort();
      clearTimeout(timer.current);
    };
  }, [refresh]);

  async function mutate<T extends BagImportBatch | BagImportItem>(operation: () => Promise<T>) {
    if (lock.current || !alive.current) return null;
    lock.current = true;
    ++epoch.current;
    controller.current?.abort();
    clearTimeout(timer.current);
    setLoading(false);
    setBusy(true);
    setError("");
    try {
      const result = await operation();
      if (!alive.current) return null;
      if ("items" in result) {
        accept([result, ...snapshot.current.filter((batch) => batch.id !== result.id)]);
      } else {
        const updated = result as BagImportItem;
        accept(snapshot.current.map((batch) => batch.id !== updated.batch_id ? batch : {
          ...batch, items: batch.items.map((item) => item.id === updated.id ? updated : item)
        }));
      }
      return result;
    } catch (err) {
      if (alive.current) setError(err instanceof Error ? err.message : "操作失败，请刷新任务核对状态");
      return null;
    } finally {
      lock.current = false;
      if (alive.current) {
        setBusy(false);
        // Reconcile even uncertain network outcomes; never automatically repeat a write.
        void refresh(false);
      }
    }
  }
  return { batches, loading, busy, error, setError, refresh, mutate };
}
