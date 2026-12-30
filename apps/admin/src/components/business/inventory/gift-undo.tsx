import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Undo2 } from "lucide-react";
import { request } from "@/api";
import { queryKeys } from "@/lib/admin-query";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";

export const giftRoot = "/api/inventory/gift-purchases";

export function GiftUndo({ id, number, onDone }: { id: number; number: string; onDone: (message: string) => void }) {
  const cache = useQueryClient();
  const [open, show] = useState(false);
  const [reason, setReason] = useState("");
  const [busy, lock] = useState(false);
  const [error, warn] = useState("");

  async function undo() {
    lock(true);
    warn("");
    try {
      await request(giftRoot + "/" + id + "/undo", { method: "POST", body: JSON.stringify({ reason }) });
      void cache.invalidateQueries({ queryKey: queryKeys.inventory.root });
      show(false);
      onDone(number + " 已撤销，库存和厂家月账已回退");
    } catch (e) {
      warn((e as Error).message);
    } finally {
      lock(false);
    }
  }
  return <>
    <Button variant="outline" className="whitespace-nowrap shrink-0" size="sm" onClick={() => {
      warn("");
      setReason("");
      show(true);
    }}><Undo2 />撤销</Button>
    <Dialog open={open} onOpenChange={(next) => !busy && show(next)}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>撤销整张进货单</DialogTitle>
          <DialogDescription>{number} 的全部明细将退出厂家月账，并扣回原仓库的入库数量。库存不足时整单保留。</DialogDescription>
        </DialogHeader>
        <Input aria-label="撤销原因" placeholder="请填写撤销原因" maxLength={500} value={reason}
          disabled={busy} onChange={(e) => setReason(e.target.value)} />
        {error && <div role="alert" className="form-error">{error}</div>}
        <DialogFooter>
          <Button variant="outline" disabled={busy} onClick={() => show(false)}>取消</Button>
          <Button disabled={busy || !reason.trim()} onClick={undo}>确认撤销整单</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  </>;
}
