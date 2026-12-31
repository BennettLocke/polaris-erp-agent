import { useEffect, useState, useRef } from "react";
import { ArrowLeft, Banknote, ListFilter, SlidersHorizontal, Undo2 } from "lucide-react";
import { DatePicker } from "@/components/ui/date-picker";
import { Field, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogTitle, DialogDescription } from "@/components/ui/dialog";
import { money, post } from "./accounts";

const labels = {
  opening: "设置期初",
  opening_revision: "修订期初",
  receipt: "进货入账",
  reprice: "进货变动",
  payment: "登记结款",
  increase: "增加欠款",
  decrease: "减少欠款",
  undo_payment: "冲销结款",
  undo_adjustment: "冲销调整",
};
type Entry = {
  id: number;
  event_type: keyof typeof labels;
  business_date: string;
  delta: string;
  opening_before?: string;
  opening_after?: string;
  balance_before: string;
  balance_after: string;
  actor_id: number | null;
  actor_name: string;
  created_at: string;
  method: string;
  note: string;
  reversed: boolean;
  reversed_entry_id: number | null;
  receipt_item_id: number | null;
};
type Account = {
  id: number;
  name: string;
  active: boolean;
  token: string;
  start: string | null;
  opening: string | null;
  due: string | null;
  paid: string;
  month_paid: string;
  purchases: string;
  pending: number;
  adjustments: string;
  events: Entry[];
  days: Record<string, { amount: string; pending: number }>;
};
type Books = { accounts: Account[]; today: string; unknown: number };
type Action = "opening" | "opening_revision" | "payment" | "increase" | "decrease" | "reverse";
type Draft = { action: Action; entry?: Entry };
const cents = (v: string | null) => Math.round(Number(v) * 100);
const display = (n: number) => (n < 0 ? "预付 " + money(-n / 100) : money(n / 100));
const due = (a: Account) => (a.due === null ? "未建账" : display(cents(a.due)));
const sum = (rows: Account[], key: "due" | "month_paid" | "paid") =>
  money(rows.reduce((total, a) => total + cents(a[key]), 0) / 100);
const canUndo = (e: Entry) => ["increase", "decrease", "payment"].includes(e.event_type) && !e.reversed;

function RecordDialog({
  account: a,
  month,
  today,
  draft,
  close,
  done,
}: {
  account: Account;
  month: string;
  today: string;
  draft: Draft;
  close: () => void;
  done: (data: Books) => void;
}) {
  const [action, mode] = useState(draft.action);
  const entry = draft.entry;
  const revision = action === "opening_revision",
    initial = action === "opening" || revision,
    pay = action === "payment",
    undo = action === "reverse";
  const title = undo ? "冲销流水" : revision ? "修订期初应付" : initial ? "设置期初应付" : pay ? "登记结款" : "调整欠款";
  const [day, date] = useState(revision ? a.start! : today);
  const [amount, setAmount] = useState(revision ? a.opening! : "");
  const [method, setMethod] = useState("银行转账");
  const [note, text] = useState("");
  const [accepted, accept] = useState(false);
  const [busy, lock] = useState(false);
  const [error, warn] = useState("");
  const [key] = useState(() => crypto.randomUUID());
  const sending = useRef(false);
  const valid = undo || (/^[0-9]{1,12}(\.[0-9]{1,2})?$/.test(amount) && (initial || cents(amount) > 0));
  const included = Object.entries(a.days).filter(([d]) => d >= day);
  const purchases = included.reduce((n, [, r]) => n + cents(r.amount), 0);
  const pending = included.reduce((n, [, r]) => n + r.pending, 0);
  const delta = entry ? -cents(entry.delta) : revision ? cents(amount) - cents(a.opening)
    : valid ? cents(amount) * (pay || action === "decrease" ? -1 : 1) : 0;
  const after = cents(a.due) + delta + purchases;
  const credit = after < 0 && delta < 0;
  const allowed =
    valid && (initial || note.trim()) && day && day <= today && day >= (a.start || "2000-01-01") && (!credit || accepted);
  async function submit() {
    if (!allowed || sending.current) return;
    sending.current = true;
    lock(true);
    warn("");
    try {
      const result = await post<Books>("record", {
        month,
        supplier: a.id,
        event: action,
        amount,
        date: day,
        method: pay ? method : "",
        note,
        token: a.token,
        request_id: key,
        entry: entry?.id,
        confirm_credit: accepted,
      });
      done(result);
    } catch (err) {
      warn(err instanceof Error ? err.message : "结果待核对，请刷新检查流水");
      lock(false);
      sending.current = false;
    }
  }
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !busy) close();
      }}
    >
      <DialogContent className="sa-dialog">
        <DialogTitle>{title}</DialogTitle>
        <DialogDescription>
          {a.name} · {revision ? "原期初 " + money(a.opening) : initial ? "期初为起算日前一天结束时的欠款" : "当前余额 " + due(a)}
          {initial && <><br />仅计入厂家应付余额，不影响礼盒进货额，操作留痕可追溯。</>}
        </DialogDescription>
        <fieldset disabled={busy} className="sa-form sa-fields" onChange={() => accept(false)}>
          {(initial || pay) && (
            <Field>
              <FieldLabel>{initial ? "进货起算日（含当天）" : "结款日期"}</FieldLabel>
              {revision ? <strong>{day}</strong> :
                <DatePicker className="whitespace-nowrap shrink-0" value={day}
                  onChange={value => { date(value || today); accept(false); }} />}
              {(day > today || day < (a.start || "2000-01-01")) &&
                <span className="sa-warn">日期不能早于{a.start || "2000-01-01"}或晚于今天</span>}
            </Field>
          )}
          {!initial && !pay && !undo && (
            <div className="sa-tabs">
              {(["increase", "decrease"] as const).map((t) => (
                <button
                  key={t}
                  aria-pressed={action === t}
                  onClick={() => {
                    mode(t);
                    accept(false);
                  }}
                >
                  {labels[t]}
                </button>
              ))}
            </div>
          )}
          {entry ? (
            <div>
              原流水 #{entry.id} · {labels[entry.event_type]}　{money(Math.abs(cents(entry.delta)) / 100)}
              <p>
                {entry.business_date}　{entry.actor_name}　{entry.note}
              </p>
            </div>
          ) : (
            <label>
              {initial ? "期初欠款" : pay ? "实际已付金额" : "调整金额"}（元）
              <Input
                aria-invalid={!!amount && !valid}
                value={amount}
                placeholder={initial ? "此前无欠款填 0" : "0.00"}
                inputMode="decimal"
                onChange={(e) => setAmount(e.target.value)}
              />
            </label>
          )}
          {pay && (
            <label>
              结款方式
              <select value={method} onChange={(e) => setMethod(e.target.value)}>
                {["银行转账", "微信", "支付宝", "现金", "其他"].map((m) => (
                  <option key={m}>{m}</option>
                ))}
              </select>
            </label>
          )}
          <label>
            {initial ? "备注（选填）" : pay ? "凭证号 / 备注（必填）" : "依据 / 原因（必填）"}
            <Input
              value={note}
              maxLength={300}
              placeholder={initial ? "如：双方确认的上月月底欠款" : pay ? "如：转账流水号" : "填写本次变动原因"}
              onChange={(e) => text(e.target.value)}
            />
          </label>
        </fieldset>
        {revision ? (
          <p>起算日保持不变，已入账进货和付款保留。期初差额 {valid ? money(delta / 100) : "—"}。</p>
        ) : initial && (
          <p>
            起算日起已核价进货 {money(purchases / 100)}，待核价 {pending} 行。
          </p>
        )}
        {pay && <p>仅登记已支付的款项，不发起转账。</p>}
        {amount && !valid && <p className="sa-warn">请输入有效金额，最多两位小数。</p>}
        <strong>操作后余额　{valid ? display(after) : "—"}</strong>
        {credit && (
          <label className="sa-check">
            <input type="checkbox" checked={accepted} onChange={(e) => accept(e.target.checked)} />
            已核实，确认产生预付余额
          </label>
        )}
        {error && (
          <p role="alert" className="sa-warn">
            {error}
          </p>
        )}
        <div className="sa-actions">
          <Button className="whitespace-nowrap shrink-0" variant="outline" disabled={busy} onClick={close}>
            取消
          </Button>
          <Button className="whitespace-nowrap shrink-0" disabled={busy || !allowed} onClick={submit}>
            {busy ? "登记中" : revision ? "确认修订" : initial ? "确认建账" : undo ? "确认冲销" : pay ? "确认登记" : "确认调整"}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}

export function SupplierBalances({
  id,
  choose,
  month,
}: {
  id: number;
  choose: (id: number) => void;
  month: string;
}) {
  const [data, set] = useState<Books>();
  const [error, warn] = useState("");
  const [message, notice] = useState("");
  const [draft, edit] = useState<Draft>();
  const [filter, change] = useState("");
  const [period, limit] = useState(false);
  useEffect(() => {
    const c = new AbortController();
    post<Books>("balances", { month }, c.signal)
      .then((r) => {
        if (!c.signal.aborted) set(r);
      })
      .catch((e) => {
        if (!c.signal.aborted) warn(e.message);
      });
    return () => c.abort();
  }, [month]);
  if (!data) return <p role="status">{error || "正在核对往来余额…"}</p>;
  const rows = data.accounts;
  const a = rows.find((r) => r.id === id);
  const opened = rows.filter((r) => r.start);
  const unpriced = opened.reduce((n, r) => n + r.pending, 0);
  const records = (a?.events || []).filter(
    (e) =>
      (!period || e.business_date.startsWith(month)) &&
      (!filter ||
        (filter === "payment"
          ? ["payment", "undo_payment"].includes(e.event_type)
          : filter === "receipt"
            ? !!e.receipt_item_id
            : !e.receipt_item_id && !["payment", "undo_payment"].includes(e.event_type))),
  );
  const go = (value: number) => {
    choose(value);
    change("");
    limit(false);
    notice("");
  };
  return (
    <>
      {a && (
        <div className="sa-tools">
          <Button className="whitespace-nowrap shrink-0" variant="outline" size="sm" onClick={() => go(0)}>
            <ArrowLeft />
            全部厂家
          </Button>
          <select aria-label="切换供货商" value={id} onChange={(e) => go(Number(e.target.value))}>
            {rows.map((r) => (
              <option value={r.id} key={r.id}>
                {r.name}
              </option>
            ))}
          </select>
          {a.start ? (
            <>
              <span>{a.start} 起算</span>
              {a.active && <Button className="sa-end whitespace-nowrap shrink-0" variant="outline" onClick={() => edit({ action: "opening_revision" })}>
                修订期初应付
              </Button>}
              <Button className="whitespace-nowrap shrink-0" variant="outline" onClick={() => edit({ action: "increase" })}>
                <SlidersHorizontal />
                调整欠款
              </Button>
              <Button className="whitespace-nowrap shrink-0" onClick={() => edit({ action: "payment" })}>
                <Banknote />
                登记结款
              </Button>
            </>
          ) : (
            <Button className="sa-end whitespace-nowrap shrink-0" disabled={!a.active} onClick={() => edit({ action: "opening" })}>
              设置期初应付
            </Button>
          )}
        </div>
      )}
      {message && <p role="status">{message}</p>}
      {!a ? (
        <>
          <div className="sa-stat sa-money">
            <div>
              当前欠款
              <strong>
                {sum(
                  opened.filter((r) => cents(r.due) > 0),
                  "due",
                )}
              </strong>
            </div>
            <div>
              {month} 已结款<strong>{sum(opened, "month_paid")}</strong>
            </div>
            <div>
              累计已结款<strong>{sum(opened, "paid")}</strong>
            </div>
            <div>
              已建账
              <strong>
                {opened.length} / {rows.length} 家
              </strong>
            </div>
          </div>
          {(data.unknown > 0 || unpriced > 0 || opened.length < rows.length) && (
            <p className="sa-warn">
              仅统计已建账厂家。起算后待核价 {unpriced} 行，全部历史未分配厂家 {data.unknown} 行，均未计入。
            </p>
          )}
          <div className="sa-scroll sa-month sa-balances">
            <table>
              <thead>
                <tr>
                  <th>供货商</th>
                  <th>起算日</th>
                  <th>期初欠款</th>
                  <th>累计进货</th>
                  <th>{month} 已结款</th>
                  <th>累计结款</th>
                  <th>当前欠款</th>
                  <th>操作</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((r) => (
                  <tr key={r.id}>
                    <td>
                      <button className="sa-party" onClick={() => go(r.id)}>
                        {r.name}
                      </button>
                    </td>
                    <td data-label="起算日">{r.start || "—"}</td>
                    <td data-label="期初欠款">{r.start ? money(r.opening) : "—"}</td>
                    <td data-label="累计进货">{r.start ? money(r.purchases) : "—"}</td>
                    <td data-label={month + " 结款"}>{r.start ? money(r.month_paid) : "—"}</td>
                    <td data-label="累计结款">{r.start ? money(r.paid) : "—"}</td>
                    <td data-label="当前欠款">
                      <strong>{due(r)}</strong>
                      {!!r.start && !!r.pending && <small>待核价 {r.pending} 行</small>}
                    </td>
                    <td>
                      <Button className="whitespace-nowrap shrink-0"
                        variant="outline"
                        size="sm"
                        disabled={!r.active && !r.start}
                        onClick={() => {
                          go(r.id);
                          if (!r.start) edit({ action: "opening" });
                        }}
                      >
                        {r.start ? "账户明细" : r.active ? "设置期初应付" : "已停用"}
                      </Button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      ) : !a.start ? (
        <p className="sa-empty">{a.name} 尚未设置期初欠款，当前余额未确定。</p>
      ) : (
        <>
          <div className="sa-stat sa-money">
            <div>
              {cents(a.due) < 0 ? "当前预付" : "当前欠款"}
              <strong>{money(Math.abs(cents(a.due)) / 100)}</strong>
            </div>
            <div>
              {month} 已结款<strong>{money(a.month_paid)}</strong>
            </div>
            <div>
              累计已结款<strong>{money(a.paid)}</strong>
            </div>
            <div>
              累计进货<strong>{money(a.purchases)}</strong>
            </div>
          </div>
          <div className="sa-tools">
            <span>期初欠款 {money(a.opening)}</span>
            <span>净调整 {money(a.adjustments)}</span>
            {(!!a.pending || !!data.unknown) && (
              <span className="sa-warn">
                本厂待核价 {a.pending} 行 · 全部历史未分配 {data.unknown} 行未计入
              </span>
            )}
          </div>
          <div className="sa-tools">
            <strong>余额变动记录</strong>
            <ListFilter size={16} />
            <select value={filter} aria-label="流水类型" onChange={(e) => change(e.target.value)}>
              <option value="">全部类型</option>
              <option value="payment">结款</option>
              <option value="adjust">期初与调整</option>
              <option value="receipt">进货</option>
            </select>
            <label className="sa-check">
              <input type="checkbox" checked={period} onChange={(e) => limit(e.target.checked)} />
              只看 {month} 业务
            </label>
          </div>
          <div className="sa-scroll sa-month sa-balances">
            <table>
              <thead>
                <tr>
                  <th>流水 / 业务日</th>
                  <th>类型</th>
                  <th>变动金额</th>
                  <th>变动前</th>
                  <th>变动后</th>
                  <th>操作人 / 记录时间</th>
                  <th>备注 / 凭证</th>
                  <th>操作</th>
                </tr>
              </thead>
              <tbody>
                {records.map((e) => (
                  <tr key={e.id}>
                    <td>
                      #{e.id}　{e.business_date}
                    </td>
                    <td data-label="类型">
                      {labels[e.event_type]}
                      {e.reversed ? "（已冲销）" : ""}
                      <small>
                        {e.opening_after != null && <>期初 {money(e.opening_before!)} → {money(e.opening_after)}</>}
                        {e.method}
                        {e.reversed_entry_id ? "原流水 #" + e.reversed_entry_id : ""}
                        {e.receipt_item_id ? "明细 #" + e.receipt_item_id : ""}
                      </small>
                    </td>
                    <td data-label="变动金额">
                      {cents(e.delta) > 0 ? "+" : ""}
                      {money(e.delta)}
                    </td>
                    <td data-label="变动前">{display(cents(e.balance_before))}</td>
                    <td data-label="变动后">{display(cents(e.balance_after))}</td>
                    <td data-label="操作人">
                      {e.actor_name}
                      {e.actor_id ? " #" + e.actor_id : ""}
                      <small>{e.created_at}</small>
                    </td>
                    <td data-label="备注 / 凭证" className="sa-note">
                      {e.note}
                    </td>
                    <td>
                      {canUndo(e) && (
                        <Button className="whitespace-nowrap shrink-0" variant="outline" size="sm" onClick={() => edit({ action: "reverse", entry: e })}>
                          <Undo2 />
                          冲销
                        </Button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            {!records.length && <p className="sa-empty">暂无相关流水</p>}
          </div>
        </>
      )}
      {a && draft && (
        <RecordDialog
          account={a}
          today={data.today}
          month={month}
          draft={draft}
          close={() => edit(undefined)}
          done={(v) => {
            set(v);
            edit(undefined);
            change("");
            limit(false);
            notice("已记账");
          }}
        />
      )}
    </>
  );
}
