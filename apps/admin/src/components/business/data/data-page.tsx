import { useEffect, useState, type ReactNode } from "react";
import { format, startOfMonth, startOfWeek, subDays, subMonths } from "date-fns";
import { ArrowUpRight, Boxes, ChartNoAxesCombined, ChevronRight, CircleHelp, HandCoins, Landmark, PackageOpen, Users, Wallet } from "lucide-react";
import { request } from "@/api";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { DatePicker } from "@/components/ui/date-picker";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Empty } from "@/components/ui/empty";
import { Skeleton } from "@/components/ui/skeleton";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";
import "./cockpit.css";

type Value = number | null;
type Metric = { revenue: number; profit: Value; margin: Value; covered: number; orders: number; qty: number };
type Kpi = Metric & { average: Value; coverage: Value; missingOrders: number; estimate: Value; difference: number;
  cash: number; direct: number; purchases: number; pending: number; paid: Value; net: Value; service: number };
type Rank = Metric & { id: number; name: string; latest: string; sleeping: boolean; debt: number;
  code: string; cost: number; occupied: number; units: number };
type Report = {
  kpi: Kpi; previous: Kpi; debt: number; due: Value; flows: Record<string, number>;
  missing: { id: number; name: string; code: string; orders: string[]; revenue: number }[];
  trend: (Metric & { day: string })[]; mix: (Metric & { name: string; kind: string })[];
  customers: Rank[]; styles: Rank[]; margins: Rank[]; stock: Rank[];
  funnel: number[] | null; backlog: Record<string, number>;
};
const periods = ["今日", "本周", "本月", "上月", "自定义区间"];
const money = (v: Value) => v == null ? "—" : "¥" + v.toLocaleString("zh-CN", { maximumFractionDigits: 2 });
const pct = (v: Value) => v == null ? "—" : Number(v.toFixed(2)) + "%";
const iso = (d: Date) => format(d, "yyyy-MM-dd");
const nowrap = "whitespace-nowrap shrink-0";

function range(key: string) {
  const today = new Date(new Date().toLocaleString("en-US", { timeZone: "Asia/Shanghai" }));
  const month = startOfMonth(today);
  const start = key === "今日" ? today : key === "本周" ? startOfWeek(today, { weekStartsOn: 1 })
    : key === "上月" ? subMonths(month, 1) : month;
  return { start: iso(start), end: iso(key === "上月" ? subDays(month, 1) : today) };
}

function Hint({ text }: { text: string }) {
  return <Tooltip><TooltipTrigger asChild>
    <Button className={nowrap} size="icon-xs" variant="ghost" aria-label={text}><CircleHelp /></Button>
  </TooltipTrigger><TooltipContent className="boss-tip">{text}</TooltipContent></Tooltip>;
}

function Delta({ value, prior }: { value: Value; prior: Value }) {
  if (value == null) return null;
  if (!prior) return <small>上期无可比值</small>;
  const delta = (value - prior) / Math.abs(prior) * 100;
  return <small data-sign={Math.sign(delta)}>环比 {delta > 0 ? "+" : ""}{pct(delta)}</small>;
}

function Panel({ title, extra, children }: { title: ReactNode; extra?: ReactNode; children: ReactNode }) {
  return <Card size="sm"><CardHeader><CardTitle>{title}</CardTitle>{extra}</CardHeader>
    <CardContent>{children}</CardContent></Card>;
}

const trends = [["revenue", "营业额"], ["profit", "已核毛利"], ["margin", "毛利率"]] as const;
function Trend({ points }: { points: Report["trend"] }) {
  const [key, setKey] = useState<typeof trends[number][0]>("revenue");
  const [hover, setHover] = useState<number>();
  const values = points.map(p => p[key]);
  const nums = values.filter((n): n is number => n != null);
  const top = Math.max(1, ...nums), bottom = Math.min(0, ...nums);
  const x = (i: number) => 3 + (points.length === 1 ? 297 : i * 594 / (points.length - 1));
  const y = (v: number) => 6 + (top - v) * 126 / (top - bottom);
  const label = (v: Value) => key === "margin" ? pct(v) : money(v);
  const index = Math.min(hover ?? points.length - 1, points.length - 1);
  return <Panel title="经营趋势" extra={<Tabs value={key} onValueChange={v => setKey(v as typeof key)}>
    <TabsList>{trends.map(([k, text]) => <TabsTrigger key={k} value={k} className={nowrap}>{text}</TabsTrigger>)}</TabsList>
  </Tabs>}>
    <div className="boss-row"><span>{points[index].day}</span><strong>{label(values[index])}</strong></div>
    {nums.length ? <div className="boss-chart" role="slider" tabIndex={0} aria-label="趋势日期" aria-valuemin={0}
      aria-valuemax={points.length - 1} aria-valuenow={index} aria-valuetext={points[index].day + " " + label(values[index])}
      onKeyDown={e => { if (e.key === "ArrowLeft" || e.key === "ArrowRight")
        setHover(Math.max(0, Math.min(points.length - 1, index + (e.key === "ArrowLeft" ? -1 : 1)))); }}
      onPointerMove={e => {
        const box = e.currentTarget.getBoundingClientRect();
        setHover(Math.max(0, Math.round((e.clientX - box.left) / box.width * (points.length - 1))));
      }} onPointerLeave={() => setHover(undefined)}>
      {hover != null && <div role="tooltip" className="boss-point" style={{ left: Math.min(55, x(index)/6) + "%" }}>
        {points[index].day} · {label(values[index])}
      </div>}
      <svg viewBox="0 0 600 140" preserveAspectRatio="none" aria-hidden="true">
        {[top, (top + bottom) / 2, bottom].map(v => <path key={v} d={"M0 " + y(v) + "h600"} stroke="var(--sj-border)" strokeDasharray="4 4" />)}
        <path fill="none" stroke="currentColor" strokeWidth="2.4" vectorEffect="non-scaling-stroke"
          d={values.map((v, i) => v == null ? "" : (values[i-1] == null ? "M" : "L") + x(i) + " " + y(v)).join(" ")} />
        <path d={"M" + x(index) + " 0v140"} stroke="var(--sj-muted)" strokeDasharray="3 3" />
        {values.map((v, i) => v != null && (i === index || (values[i-1] == null && values[i+1] == null))
          ? <circle key={i} cx={x(i)} cy={y(v)} r={4} fill="currentColor" /> : null)}
      </svg>
      <div className="boss-row"><span>{points[0].day}</span><span>{points.length > 1 && points[points.length-1].day}</span></div>
    </div> : <Empty>该区间没有正成本快照</Empty>}
  </Panel>;
}

const groups = { customers: "客户贡献", styles: "畅销款式", margins: "高毛利款式", stock: "滞销库存" };
type Group = keyof typeof groups;
type Detail = { group: Group; row: Rank } | "missing" | "flows";
function Ranking({ group, rows, open, extra }: {
  group: Group; rows: Rank[]; open: (d: Detail) => void; extra?: ReactNode;
}) {
  const Icon = group === "customers" ? Users : group === "stock" ? Boxes : PackageOpen;
  return <Panel title={<><Icon />{groups[group]} · TOP 10</>} extra={extra}>
    {!rows.length && <Empty>暂无符合条件的记录</Empty>}
    {rows.map((r, i) => <button key={i} className="boss-rank" onClick={() => open({ group, row: r })}>
      <small>{String(i+1).padStart(2, "0")}</small>
      <span><b>{r.name}</b>{r.sleeping && <em>超 60 天未复购</em>}
        <small>{group === "customers" ? r.orders + " 单 · 毛利 " + money(r.profit) + " · 欠款 " + money(r.debt)
          : group === "stock" ? r.code + " · 库存 " + r.qty + " · 60 天售 " + r.units
          : "售 " + r.qty + " · 毛利率 " + pct(r.margin)}</small></span>
      <strong>{money(group === "stock" ? r.occupied : r.revenue)}</strong><ChevronRight />
    </button>)}
  </Panel>;
}

function EditLink({ id }: { id: number }) {
  return <Button variant="outline" size="sm" asChild className={nowrap}>
    <a href={"/admin/products?editSku=" + id}>编辑商品<ArrowUpRight data-icon="inline-end" /></a>
  </Button>;
}

function Details({ data, detail, close }: { data: Report; detail: Detail; close: () => void }) {
  const [page, setPage] = useState(0);
  const title = detail === "missing" ? "缺成本明细" : detail === "flows" ? "回款与待核流水" : groups[detail.group];
  const list = detail === "flows" ? [
    ["已付现款（开单日）", data.kpi.direct], ["月结到账", data.flows.settlement ?? 0],
    ["期初欠款回款", data.flows.opening_receipt ?? 0],
    ["待核 · 独立收款", data.flows.receipt ?? 0], ["待核 · 充值", data.flows.recharge ?? 0],
    ["待核 · 手工调账", data.flows.adjustment ?? 0]
  ] as const : [];
  return <Dialog open onOpenChange={close}><DialogContent className="boss-dialog">
    <DialogHeader><DialogTitle>{title}</DialogTitle><DialogDescription>
      {detail === "missing" ? "补录现价仅更新估算，历史快照保持不变。" : detail === "flows" ?
        "月结和期初回款按到账日计一次，余额支付不重复计入。待核流水不自动抵销，不计入回款。" : detail.row.name}
    </DialogDescription></DialogHeader>
    {detail === "missing" ? <>
      {data.missing.slice(page*6, page*6+6).map(r => <div className="boss-row" key={r.id}>
        <div><b>{r.name} · {r.code}</b><small>{money(r.revenue)} · {r.orders.join("、")}</small></div>
        <EditLink id={r.id} /></div>)}
      <div className="boss-row"><Button className={nowrap} variant="outline" disabled={!page} onClick={() => setPage(page-1)}>上一页</Button>
        {page+1} / {Math.ceil(data.missing.length/6)}
        <Button className={nowrap} variant="outline" disabled={(page+1)*6 >= data.missing.length} onClick={() => setPage(page+1)}>下一页</Button></div>
    </> : detail === "flows" ? list.map(([k,v]) => <div className="boss-row" key={k}>{k}<b>{money(v)}</b></div>) :
      <RankDetail {...detail} />}
  </DialogContent></Dialog>;
}

function RankDetail({ group, row }: { group: Group; row: Rank }) {
  if (group === "stock") return <><div>{row.code} · 库存 {row.qty} · 近 60 天售出 {row.units}</div>
    <div>现成本 {money(row.cost)} · 占用 {money(row.occupied)}</div><EditLink id={row.id} /></>;
  return <><div>销售额 {money(row.revenue)} · 已核收入 {money(row.covered)}</div>
    <div>已核毛利 {money(row.profit)} · 毛利率 {pct(row.margin)}</div>
    {group === "customers" ? <div>{row.orders} 单 · 当前欠款 {money(row.debt)} · 最近成交 {row.latest}</div> :
      <><div>销量 {row.qty}</div><EditLink id={row.id} /></>}</>;
}

function Dashboard({ data }: { data: Report }) {
  const { kpi: k, previous, funnel } = data;
  const [detail, open] = useState<Detail>();
  const [high, setHigh] = useState(false);
  const metrics = [
    ["revenue", "营业额", ChartNoAxesCombined, "有效单应收合计，排除作废、退单和删除。", <>
      <span>{k.orders} 张有效单</span><span>客单价 {money(k.average)}</span></>],
    ["profit", "已核毛利", HandCoins, "只计正成本快照。毛利率以已核收入为分母，覆盖率以实物销售额为分母。", <>
      <span>毛利率 {pct(k.margin)}</span><b>已核成本覆盖率 {pct(k.coverage)}</b>
      <span>缺快照估算毛利 {money(k.estimate)}</span><small>按现行商品成本估算</small>
      <Button className={nowrap} variant="link" size="xs" disabled={!data.missing.length} onClick={() => open("missing")}>
        缺成本 {k.missingOrders} 单 · {data.missing.length} 款<ChevronRight /></Button></>],
    ["cash", "销售回款参考", Wallet, "已付现款按开单日估算，月结和期初回款按到账流水计一次，排除余额支付。", <>
      <span>当前全盘应收欠款</span><b>{money(data.debt)}</b>
      <Button className={nowrap} size="xs" variant="link" onClick={() => open("flows")}>查看待核流水<ChevronRight /></Button></>],
    ["purchases", "礼盒进货额", PackageOpen, "按入库确认日汇总已入账礼盒。已付与应付涵盖已建账厂家，预付不抵扣其他厂家应付。", <>
      <span>待核 {k.pending} 行</span>{data.due == null ? <em>厂家未建账，暂不可算</em> :
      <><span>本期已付 {money(k.paid)}</span><span>厂家应付未结 {money(data.due)}</span></>}</>],
    ["net", "经营净现金参考", Landmark, "销售回款参考减本期已建账厂家的未冲销付款，未扣门店其他开支。", <>
      {k.net == null ? <em>厂家未建账，暂不可算</em> : <span>回款减厂家付款</span>}<small>未扣其他经营开支</small></>]
  ] as const;
  return <>
    <div className="boss-grid boss-kpis">{metrics.map(([key,title,Icon,tip,body]) =>
      <Panel key={key} title={<><Icon />{title}</>} extra={<Hint text={tip} />}>
        <strong className="boss-number">{money(k[key])}</strong><Delta value={k[key]} prior={previous[key]} />
        <div className="boss-notes">{body}</div>
      </Panel>)}</div>
    <div className="boss-grid boss-split"><Trend points={data.trend} />
      <Panel title="业务构成" extra={<Hint text="占比按营业额计算。应收与明细差额单列，不分摊到商品毛利。" />}>
        <div className="boss-row"><span>收入来源</span><span>收入 · 占比 / 已核毛利 · 占比</span></div>
        {data.mix.map(r => <div key={r.name} className="boss-composition">
          <div className="boss-row"><b>{r.name}</b><span>{money(r.revenue)} · {pct(k.revenue ? 100*r.revenue/k.revenue : null)} / {money(r.profit)}{r.profit != null && k.profit != null && k.profit > 0 && " · " + pct(100*r.profit/k.profit)}</span></div>
          <progress max={Math.max(1,k.revenue)} value={Math.max(0,r.revenue)} /></div>)}
        <div className="boss-row"><b>加工毛收</b><strong>{money(k.service)}</strong></div>
        <small>外协成本待二期维护 · 应收与明细差额 {money(k.difference)}</small>
      </Panel></div>
    <div className="boss-grid boss-ranks">
      <Ranking group="customers" rows={data.customers} open={open} />
      <Ranking group={high ? "margins" : "styles"} rows={high ? data.margins : data.styles} open={open}
        extra={<Button className={nowrap} size="xs" variant="outline" onClick={() => setHigh(!high)}>{high ? "按销量" : "按毛利率"}</Button>} />
      <Ranking group="stock" rows={data.stock} open={open} extra={<Hint text="近 60 天销量不超过当前库存的 5%，按正库存 × 现成本排序。" />} />
    </div>
    <div className="boss-grid boss-split">
      <Panel title="设计稿转化" extra={<Hint text="按当前版本发布日期统计，客户或内部确认后匹配同版本有效销售单。未开单为确认集差额。" />}>
        {funnel ? <div className="boss-links">{["已发布","已确认","已开单","已确认未开单"].map((label,i) =>
          <a href={"/admin/my-designs?stage="+["all","confirmed","billed","ready"][i]} key={label}>{label}<strong>{funnel[i]} <ArrowUpRight /></strong></a>)}</div>
          : <Empty>设计归档暂不可用</Empty>}
      </Panel>
      <Panel title="工单履约" extra={<small>当前积压 · 分产线</small>}><div className="boss-links">
        {[["uv","UV"],["bag","提袋丝印"],["tea","包茶"]].map(([key,label]) =>
          <a href={"/admin/orders?line="+key} key={key}>{label}<strong>{data.backlog[key]} <ArrowUpRight /></strong></a>)}
      </div></Panel>
    </div>
    {detail && <Details data={data} detail={detail} close={() => open(undefined)} />}
  </>;
}

export function DataPage() {
  const [period, setPeriod] = useState("本月");
  const [dates, setDates] = useState(() => range("本月"));
  const [draft, setDraft] = useState(dates);
  const [data, setData] = useState<Report>();
  const [error, setError] = useState("");
  useEffect(() => {
    const controller = new AbortController();
    setData(undefined);
    setError("");
    request<Report>("/api/analytics/cockpit?" + new URLSearchParams(dates), { signal: controller.signal })
      .then(d => { if (!controller.signal.aborted) setData(d); })
      .catch(e => { if (!controller.signal.aborted) setError(e.message); });
    return () => controller.abort();
  }, [dates]);
  return <TooltipProvider><section className="boss">
    <div className="boss-row boss-toolbar">
      <Tabs value={period} onValueChange={key => {
        setPeriod(key);
        if (key === "自定义区间") setDraft(dates);
        else setDates(range(key));
      }}><TabsList>{periods.map(key => <TabsTrigger className={nowrap} key={key} value={key}>{key}</TabsTrigger>)}</TabsList></Tabs>
      <div>{dates.start} 至 {dates.end} <Hint text="北京时间，含首尾两天。环比为紧邻所选区间之前的等长天数，以上期绝对值为分母。当前余额和积压不随日期变化。" /></div>
    </div>
    {period === "自定义区间" && <div className="boss-custom">
      <DatePicker value={draft.start} onChange={start => setDraft({...draft,start})} />
      <DatePicker value={draft.end} onChange={end => setDraft({...draft,end})} />
      <Button className={nowrap} disabled={!draft.start || !draft.end || draft.start > draft.end} onClick={() => setDates(draft)}>应用</Button>
    </div>}
    {error ? <div role="alert">{error}</div> : data ? <Dashboard data={data} /> : <Skeleton style={{height:220}} />}
  </section></TooltipProvider>;
}
