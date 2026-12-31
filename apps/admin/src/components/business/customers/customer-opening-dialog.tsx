import { useEffect, useState } from "react";
import { History } from "lucide-react";
import { request } from "@/api";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Field, FieldGroup, FieldLabel } from "@/components/ui/field";
import { DatePicker } from "@/components/ui/date-picker";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import type { CustomerItem } from "@/types";
import { customerName, money, payTypeOptions } from "./utils";

type Opening = {
  amount: string;
  paid: string;
  remaining: string;
  date: string | null;
  version: number;
  history: {
    id: number;
    action: "set" | "receipt";
    before: string;
    after: string;
    delta: string;
    date: string;
    note: string;
    pay_type: string | null;
    actor_id: number;
    actor_name: string;
    created_at: string;
  }[];
};

const methods = payTypeOptions.filter(item => item.value !== "balance");
const nowrap = "whitespace-nowrap shrink-0";
const cents = (value: string) => Math.round(Number(value) * 100);

export function CustomerOpeningDialog({ customer, onClose, onSaved }: {
  customer: CustomerItem;
  onClose: () => void;
  onSaved: () => void;
}) {
  const url = `/api/customers/${customer.id}/opening`;
  const [account, setAccount] = useState<Opening>();
  const [receipt, setReceipt] = useState(false);
  const [amount, setAmount] = useState("");
  const [day, setDay] = useState("");
  const [note, setNote] = useState("");
  const [pay, setPay] = useState("wechat");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  function show(data: Opening) {
    setAccount(data);
    setAmount(data.version ? data.amount : "");
    setDay(data.date || "");
    setNote("");
    setReceipt(false);
  }

  useEffect(() => {
    const controller = new AbortController();
    request<Opening>(url, { signal: controller.signal }).then(show).catch(err => {
      if (!controller.signal.aborted) setError(err.message);
    });
    return () => controller.abort();
  }, [url]);

  const unchanged = account?.version && !receipt && cents(amount) === cents(account.amount)
    && day === account.date && !note.trim();
  const invalid = !account || !/^[0-9]{1,10}(\.[0-9]{1,2})?$/.test(amount)
    ? "请输入非负金额，最多两位小数"
    : receipt && (cents(amount) <= 0 || cents(amount) > cents(account.remaining))
      ? "回款须大于零且不超过期初未收金额"
      : !receipt && cents(amount) < cents(account.paid) ? "期初欠款不能低于已核销金额" : "";

  async function save() {
    if (!account || busy || invalid || unchanged) return;
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const data = await request<Opening>(url, {
        method: "POST",
        body: JSON.stringify({
          version: account.version, action: receipt ? "receipt" : "set", amount, note,
          date: receipt ? undefined : day || undefined, pay_type: receipt ? pay : undefined
        })
      });
      show(data);
      setNotice(receipt ? "回款已核销" : "期初欠款已保存");
      onSaved();
    } catch (err) {
      setError(err instanceof Error ? err.message : "请重新打开核对流水");
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog open onOpenChange={open => { if (!open && !busy) onClose(); }}>
      <DialogContent className="opening-dialog">
        <DialogHeader>
          <DialogTitle>{receipt ? "核销期初回款" : "设置期初欠款"} · {customerName(customer)}</DialogTitle>
          <DialogDescription>
            {receipt ? "仅冲减期初未收，实收计入当日回款。月结订单请单独结款。" :
              "仅计入客户总欠款，不影响营业额与毛利，操作留痕可追溯。"}
          </DialogDescription>
        </DialogHeader>
        {account ? <>
          <div className="opening-summary">
            <span>期初欠款<strong>{money(account.amount)}</strong></span>
            <span>已核销<strong>{money(account.paid)}</strong></span>
            <span>期初未收<strong>{money(account.remaining)}</strong></span>
          </div>
          <FieldGroup>
            <div className="customer-action-form-grid">
              <Field data-invalid={!!amount && !!invalid}>
                <FieldLabel htmlFor="opening-amount">{receipt ? "本次实收" : "期初总额"}（元）</FieldLabel>
                <Input id="opening-amount" inputMode="decimal" placeholder="0.00" value={amount}
                  disabled={busy} aria-invalid={!!amount && !!invalid}
                  onChange={e => { setAmount(e.target.value); setNotice(""); }} />
              </Field>
              {receipt ? <Field>
                <FieldLabel htmlFor="opening-pay">收款方式</FieldLabel>
                <Select value={pay} onValueChange={setPay} disabled={busy}>
                  <SelectTrigger id="opening-pay"><SelectValue /></SelectTrigger>
                  <SelectContent><SelectGroup>
                    {methods.map(m => <SelectItem key={m.value} value={m.value}>{m.label}</SelectItem>)}
                  </SelectGroup></SelectContent>
                </Select>
              </Field> : <Field>
                <FieldLabel>基准日期（选填）</FieldLabel>
                <DatePicker className={nowrap} value={day} onChange={setDay} placeholder={account.date || "默认今天"} />
              </Field>}
            </div>
            <Field>
              <FieldLabel htmlFor="opening-note">备注（选填）</FieldLabel>
              <Input id="opening-note" value={note} maxLength={300} disabled={busy}
                placeholder={receipt ? "如转账凭证号" : "如双方核对的历史欠款"} onChange={e => setNote(e.target.value)} />
            </Field>
          </FieldGroup>
          {notice && <strong role="status">{notice}</strong>}
          {amount && invalid && <div role="alert" className="form-error">{invalid}</div>}
          <DialogFooter>
            {(receipt || cents(account.remaining) > 0) &&
              <Button variant="outline" className={nowrap} disabled={busy} onClick={() => {
                setReceipt(!receipt);
                setAmount(receipt ? account.amount : "");
                setNote("");
                setError("");
                setNotice("");
              }}>{receipt ? "返回期初" : "核销期初回款"}</Button>}
            <Button className={nowrap} disabled={busy || !!invalid || !!unchanged} onClick={save}>
              {busy ? "保存中" : receipt ? "确认核销" : "保存期初"}
            </Button>
          </DialogFooter>
          {account.history.length > 0 && <section className="opening-history">
            <strong><History size={16} />期初流水 · {account.history.length} 笔</strong>
            {account.history.map(e => <div key={e.id}>
              <strong>{e.action === "receipt" ? "核销未收" : "设置期初"}　{money(e.before)} → {money(e.after)}</strong>
              <span>差额 {money(e.delta)} · {e.action === "receipt"
                ? methods.find(m => m.value === e.pay_type)?.label : "基准日 " + e.date}</span>
              <span>{e.actor_name} #{e.actor_id} · {e.created_at}</span>
              {e.note && <span>{e.note}</span>}
            </div>)}
          </section>}
        </> : !error && <span role="status">正在读取期初流水…</span>}
        {error && <div role="alert" className="form-error">{error}</div>}
      </DialogContent>
    </Dialog>
  );
}
