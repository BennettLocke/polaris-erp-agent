import { useEffect, useState } from "react";
import { PackagePlus, RefreshCw, Users, ClipboardList, Pause, Play, Check } from "lucide-react";
import Parallel, { type Pilot } from "./PurchaseParallel";
import "./purchase.css";

type Room = {
  name: string;
  room: number;
  enabled: boolean;
  role: string;
  vendors: number[];
  staff: string[];
  format: string;
  priority: number;
};
type Part = { id: string; room: number; vendor: number; text: string; ref: string; kind: string };
type Job = {
  id: string;
  batch: string;
  ord: string;
  rev: number;
  created: number;
  updated: number;
  until: number;
  state: string;
  data: Part;
  reason: string;
};
type Data = {
  parallel: Pilot;
  rooms: Room[];
  vendors: Record<number, string>;
  base: number;
  paused: boolean;
  now: number;
  device: { at?: number; version?: string };
  jobs: Job[];
};
type Order = {
  order: string;
  stamp: string;
  rev: number;
  lines: {
    title: string;
    color: string;
    vendor: number;
    code: string;
    unit: string;
    qty: string;
    id: number;
  }[];
};
type Plan = { parts: Part[]; token: string };
const states: Record<string, string> = {
  queued: "等待发送",
  reserved: "核对输入",
  submitted: "提交待回读",
  confirmed: "B 已回读",
  review: "需要核对",
  verified: "人工确认已发",
  unsent: "人工确认未发",
  cancelled: "已取消",
  expired: "已过期",
};
const stamp = (s: number) => new Date(s * 1000).toLocaleString("zh-CN", { hour12: false });
const tabs = ["通知记录", "新建通知", "群管理", "进货模板", "进货对照", "测试日报", "群权限"];
async function request<T>(body?: object): Promise<T> {
  const payload = body ? JSON.stringify(body) : undefined;
  if (payload && new TextEncoder().encode(payload).length > 8050) throw Error("选择过多，请精简后重试");
  const r = await fetch("/api/polaris/purchase", {
    method: body ? "POST" : "GET",
    body: payload,
    headers: { "Content-Type": "application/json", "X-Polaris-Admin": "1" },
    credentials: "same-origin",
    cache: "no-store",
    signal: AbortSignal.timeout(12000),
  });
  const v = await r.json().catch(() => null);
  if (!r.ok || !v) throw Error(v?.error || "无法核实操作结果，请刷新通知记录。");
  return v;
}
export default function PurchasePage({ visible }: { visible: boolean }) {
  const [data, set] = useState<Data>(),
    [rooms, edit] = useState<Room[]>([]),
    [base, revision] = useState(0),
    [dirty, touch] = useState(false);
  const [tab, view] = useState(0),
    [busy, wait] = useState(false),
    [error, warn] = useState(""),
    [note, say] = useState("");
  const [search, find] = useState(""),
    [filter, select] = useState("全部"),
    [number, write] = useState(""),
    [kind, choose] = useState("进货");
  const [src, source] = useState<Order>(),
    [values, change] = useState<Record<number, string>>({}),
    [plan, preview] = useState<Plan>();
  const [confirm, ask] = useState<{ label: string; body: object } | null>(null);
  const jobs = data?.jobs || [],
    online = data && data.device.at && data.now - data.device.at < 22;
  const queue = jobs.filter((j) => ["queued", "reserved", "submitted"].includes(j.state)).length;
  const open = jobs.filter((j) => j.state === "review").length;
  const vendor = (id: number) => (id < 0 ? "测试厂家 " + -id : data?.vendors[id] || "未绑定厂家");
  const dest = (id: number) =>
    data?.rooms.find((r) => r.enabled && r.role !== "只读" && (id === -r.room || r.vendors.includes(id)))
      ?.name || "请先绑定";
  async function load(reset = false) {
    const d = await request<Data>();
    set(d);
    if (reset || !dirty) {
      edit(d.rooms);
      revision(d.base);
      touch(false);
    }
  }
  async function run(task: () => Promise<void>) {
    if (busy) return;
    wait(true);
    warn("");
    say("");
    try {
      await task();
    } catch (e) {
      warn(e instanceof Error ? e.message : "请核对网络及通知记录");
    } finally {
      wait(false);
    }
  }
  useEffect(() => {
    if (!visible || busy) return;
    let live = true;
    const refresh = () =>
      void request<Data>()
        .then((d) => {
          if (live) {
            set(d);
            if (!dirty) {
              edit(d.rooms);
              revision(d.base);
            }
          }
        })
        .catch(() => {
          if (live) warn("连接中断，请刷新后再确认。");
        });
    refresh();
    const id = window.setInterval(refresh, 8000);
    return () => {
      live = false;
      clearInterval(id);
    };
  }, [visible, busy, dirty]);
  function patch(i: number, delta: Partial<Room>) {
    edit(rooms.map((r, n) => (n === i ? { ...r, ...delta } : r)));
    touch(true);
    preview(undefined);
    ask(null);
  }
  function reset() {
    source(undefined);
    change({});
    preview(undefined);
    ask(null);
  }
  function read(code: string) {
    reset();
    write(code);
    void run(async () => {
      const value = await request<Order>({ op: "read", order: code });
      write(value.order);
      source(value);
      choose("进货");
      if (value.order === "TEST2201") change(Object.fromEntries(value.lines.map((x) => [x.id, x.qty])));
    });
  }
  const lines = Object.entries(values)
    .filter(([, q]) => q)
    .map(([i, q]) => [+i, q]);
  const common = { order: src?.order, stamp: src?.stamp, rev: src?.rev, kind, lines };
  function save() {
    if (!confirm) return;
    const action = confirm.body as { op: string };
    ask(null);
    void run(async () => {
      const r = await request<{ count?: number }>(action);
      if (action.op === "create") {
        reset();
        view(0);
        select("全部");
        find("");
        say("已创建 " + r.count + " 条测试通知，请看回读结果。");
      } else say("已更新。");
      await load(action.op === "config");
    });
  }
  const filtered = jobs.filter(
    (j) =>
      (filter === "全部" || filter === j.state) &&
      [j.ord, j.data.text, vendor(j.data.vendor), data?.rooms[j.data.room - 1]?.name].some((x) =>
        x?.toLowerCase().includes(search.toLowerCase().trim()),
      ),
  );
  const demo = src?.order === "TEST2201";
  return (
    <section className="pkb pn">
      <header>
        <div>
          <h2>
            <PackagePlus size={22} />
            进货通知
          </h2>
          <p>
            测试环境　待处理 {queue}　/　待核对 {open}　/　已回读{" "}
            {jobs.filter((j) => j.state === "confirmed").length}
          </p>
        </div>
        <div className="pk-row">
          <span className={"pk-chip " + (online ? "ok" : "")}>
            {online ? "B 在线 " + data?.device.version : "等待 B 上报"}
          </span>
          <button disabled={busy} aria-label="刷新通知记录" onClick={() => void run(() => load())}>
            <RefreshCw size={15} />
          </button>
          <button
            disabled={busy || !data}
            className="pk-danger"
            onClick={() => {
              if (data?.paused)
                ask({ label: "恢复后将继续处理有效的待发任务", body: { op: "pause", value: false } });
              else {
                ask(null);
                void run(async () => {
                  await request({ op: "pause", value: true });
                  await load();
                });
              }
            }}
          >
            {data?.paused ? (
              <>
                <Play size={15} />
                恢复队列
              </>
            ) : (
              <>
                <Pause size={15} />
                暂停队列
              </>
            )}
          </button>
        </div>
      </header>
      <div className={data?.paused ? "pk-warn" : "pk-hint"}>
        {data?.paused
          ? "已暂停新任务。已获提交许可的消息可能仍会发出。"
          : "仅向北极星三个测试群发带测试标记的文字。不会下单、入库或回复客户。"}{" "}
        发送间隔至少 30 秒，30 分钟后未发任务过期。
      </div>
      <div className="pk-tabs">
        {tabs.map((x, i) => (
          <button
            aria-pressed={tab === i}
            key={i}
            disabled={busy || (dirty && i !== 6)}
            onClick={() => {
              view(i);
              ask(null);
              say("");
              warn("");
            }}
          >
            {i === 0 ? (
              <ClipboardList size={15} />
            ) : i === 2 ? (
              <Users size={15} />
            ) : (
              <PackagePlus size={15} />
            )}
            {x}
          </button>
        ))}
      </div>
      {error && (
        <div className="pk-warn" role="alert">
          {error}
        </div>
      )}
      {(note || busy) && (
        <div role="status" className="pk-hint">
          {busy ? "正在核对…" : note}
        </div>
      )}
      {confirm && (
        <div className="pk-warn pk-between" role="alert">
          <b>{confirm.label}</b>
          <div className="pk-row">
            <button onClick={() => ask(null)}>返回</button>
            <button disabled={busy} className="pk-primary" onClick={save}>
              确认操作
            </button>
          </div>
        </div>
      )}
      {data && tab === 0 && (
        <article>
          <div className="pk-between">
            <div className="pk-row">
              <input
                aria-label="查找进货通知"
                placeholder="单号、款号、群名或厂家"
                value={search}
                onChange={(e) => find(e.target.value)}
              />
              <select aria-label="任务状态" value={filter} onChange={(e) => select(e.target.value)}>
                <option>全部</option>
                {Object.entries(states).map(([k, v]) => (
                  <option key={k} value={k}>
                    {v}
                  </option>
                ))}
              </select>
            </div>
            <button
              className="pk-primary"
              onClick={() => {
                view(1);
                ask(null);
              }}
            >
              创建进货通知
            </button>
          </div>
          {!filtered.length && (
            <div className="pk-empty">暂无匹配任务。可在「新建通知」中读取销售单或尝试三群样例。</div>
          )}
          {filtered.map((j) => (
            <div key={j.id} className="pk-entry">
              <div className="pk-between">
                <b>
                  {data.rooms[j.data.room - 1]?.name}　{vendor(j.data.vendor)}
                </b>
                <span className={"pk-chip " + (j.state === "confirmed" ? "ok" : j.state)}>
                  {states[j.state]}
                </span>
              </div>
              <div className="pn-body">{j.data.text}</div>
              <div className="pk-between">
                <small>
                  {j.ord} / 第 {j.rev} 批　{stamp(j.created)} 创建　{stamp(j.updated)} 更新　{j.reason}
                </small>
                {j.state === "queued" && (
                  <button
                    disabled={busy}
                    onClick={() =>
                      ask({ label: "取消待发的 " + j.data.ref + " 单？", body: { op: "cancel", id: j.id } })
                    }
                  >
                    取消待发
                  </button>
                )}
                {j.state === "review" && (
                  <div className="pk-row">
                    {["verified", "unsent"].map((op) => (
                      <button
                        key={op}
                        onClick={() =>
                          ask({
                            label: "已检查群内 " + j.data.ref + " 单，" + states[op] + "？不会自动补发。",
                            body: { op, id: j.id },
                          })
                        }
                      >
                        {states[op]}
                      </button>
                    ))}
                  </div>
                )}
              </div>
            </div>
          ))}
          <small>最近 100 条任务。B 已回读表示目标群出现新的右侧气泡，供应商是否接单需另行确认。</small>
        </article>
      )}
      {data && tab === 1 && (
        <article>
          <h3>手动按销售单补充测试</h3>
          <div className="pk-hint">
            此入口独立于进货流水，沿用款号和数量短格式。查看按厂家模板生成的进货请到「进货对照」。请勿对同一业务重复操作。
          </div>
          <div className="pk-row">
            <input
              value={number}
              disabled={busy}
              placeholder="输入完整销售单号"
              aria-label="销售单号"
              onChange={(e) => {
                reset();
                write(e.target.value);
              }}
            />
            <button disabled={!number.trim() || busy} onClick={() => read(number)}>
              读取销售单
            </button>
            <button disabled={busy} onClick={() => read("TEST2201")}>
              载入三群样例
            </button>
          </div>
          {src && (
            <fieldset disabled={busy}>
              <div className="pk-row">
                <b>
                  {src.order}　第 {src.rev} 批
                </b>
                <select
                  aria-label="通知类型"
                  value={kind}
                  onChange={(e) => {
                    choose(e.target.value);
                    preview(undefined);
                    ask(null);
                  }}
                >
                  {["进货", "追加", "更正", "取消"].map((k) => (
                    <option key={k}>{k}</option>
                  ))}
                </select>
              </div>
              <small>
                {demo
                  ? "固定模拟数据，选择后会真实发送到对应测试群。"
                  : "填写本次所需的进货数量，留空的行不会发送。只支持 SJ 款号，勾选群绑定后重新预览。"}
              </small>
              {src.lines.map((x) => (
                <div className="pk-between pk-entry" key={x.id}>
                  <div>
                    <b>
                      {x.code}　{x.title} {x.color}
                    </b>
                    <p>
                      {vendor(x.vendor)} → {dest(x.vendor)}　原单 {Number(x.qty)} {x.unit}
                    </p>
                  </div>
                  <div className="pk-row">
                    {demo ? (
                      <label>
                        <input
                          type="checkbox"
                          checked={!!values[x.id]}
                          onChange={(e) => {
                            preview(undefined);
                            ask(null);
                            change({ ...values, [x.id]: e.target.checked ? x.qty : "" });
                          }}
                        />
                        进货 {x.qty} {x.unit}
                      </label>
                    ) : (
                      <label>
                        本次
                        <input
                          inputMode="decimal"
                          value={values[x.id] || ""}
                          onChange={(e) => {
                            preview(undefined);
                            ask(null);
                            change({ ...values, [x.id]: e.target.value.trim() });
                          }}
                        />
                        {x.unit}
                      </label>
                    )}
                  </div>
                </div>
              ))}
              <div className="pk-row">
                <button
                  disabled={!lines.length || dirty}
                  onClick={() =>
                    void run(async () => {
                      ask(null);
                      preview(await request<Plan>({ ...common, op: "preview" }));
                    })
                  }
                >
                  预览拆单
                </button>
                {dirty && <small>请先处理未保存的群设置。</small>}
              </div>
              {plan && (
                <div className="pk-hint">
                  {plan.parts.map((item) => (
                    <div className="pn-body" key={item.ref}>
                      <b>
                        {data.rooms[item.room - 1].name}　{vendor(item.vendor)}
                      </b>
                      <p>{item.text}</p>
                    </div>
                  ))}
                  <button
                    disabled={data.paused || !!confirm}
                    className="pk-primary"
                    onClick={() =>
                      ask({
                        label:
                          "将向指定测试群实际发送 " + plan.parts.length + " 条通知，确认数量和单位无误？",
                        body: { ...common, op: "create", token: plan.token },
                      })
                    }
                  >
                    <Check size={15} />
                    提交 {plan.parts.length} 条通知
                  </button>
                </div>
              )}
            </fieldset>
          )}
        </article>
      )}
      {data && tab >= 2 && tab <= 5 && (
        <Parallel
          key={tab <= 3 ? "editor" : tab}
          tab={tab}
          data={data}
          request={request}
          refresh={() => load(true)}
          states={states}
          toJobs={() => view(0)}
        />
      )}
      {data && tab === 6 && (
        <article>
          <div className="pk-between">
            <h3>群权限与手动单设置</h3>
            <div className="pk-row">
              <button disabled={busy} onClick={() => void run(() => load(true))}>
                重新载入
              </button>
              <button
                className="pk-primary"
                disabled={busy || !dirty || data.base !== base}
                onClick={() =>
                  ask({
                    label: "改动群配置会取消所有待发通知，保存后请重新核对。",
                    body: { op: "config", rooms, base },
                  })
                }
              >
                保存群设置
              </button>
            </div>
          </div>
          {data.base !== base && <p className="pk-warn">其他管理员已更新，请重新载入。</p>}
          <small>
            一个供应商只能选择一个目标群。关闭通知或改为只读后，仍可能进行群巡检。员工别名用于后续学习配置。
          </small>
          {rooms.map((r, i) => (
            <fieldset key={r.room} disabled={busy} className="pk-entry">
              <div className="pk-between">
                <h3>{r.name}</h3>
                <div className="pk-row">
                  <label>
                    <input
                      type="checkbox"
                      checked={r.enabled}
                      onChange={(e) => patch(i, { enabled: e.target.checked })}
                    />
                    允许进货通知
                  </label>
                </div>
              </div>
              <div className="pn-grid">
                <label>
                  用途
                  <select value={r.role} onChange={(e) => patch(i, { role: e.target.value })}>
                    {["测试群", "采购测试", "只读"].map((x) => (
                      <option key={x}>{x}</option>
                    ))}
                  </select>
                </label>
                <label>
                  发送优先级
                  <select value={r.priority} onChange={(e) => patch(i, { priority: +e.target.value })}>
                    <option value={1}>优先</option>
                    <option value={2}>普通</option>
                    <option value={3}>低</option>
                  </select>
                </label>
                <label>
                  手动销售单格式
                  <select value={r.format} onChange={(e) => patch(i, { format: e.target.value })}>
                    <option>简短</option>
                    <option>核对</option>
                  </select>
                </label>
              </div>
              <b>关联供应商</b>
              <div className="pk-row">
                {Object.entries(data.vendors).map(([k, v]) => (
                  <label key={k}>
                    <input
                      type="checkbox"
                      checked={r.vendors.includes(+k)}
                      disabled={rooms.some((x) => x.room !== r.room && x.vendors.includes(+k))}
                      onChange={(e) =>
                        patch(i, {
                          vendors: e.target.checked ? [...r.vendors, +k] : r.vendors.filter((n) => n !== +k),
                        })
                      }
                    />
                    {v}
                  </label>
                ))}
              </div>
              <label>
                管理员昵称 <small>每行一人</small>
                <textarea
                  rows={2}
                  value={r.staff.join("\n")}
                  onChange={(e) => patch(i, { staff: e.target.value.split("\n") })}
                />
              </label>
            </fieldset>
          ))}
        </article>
      )}
    </section>
  );
}
