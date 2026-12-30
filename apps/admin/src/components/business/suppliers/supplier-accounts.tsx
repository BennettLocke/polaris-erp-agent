import { useEffect, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { ChevronLeft, ChevronRight, FileText, RefreshCw, Search } from "lucide-react";
import { Button } from "@/components/ui/button";
import { queryKeys } from "@/lib/admin-query";
import {
  money,
  number,
  post,
  productKey,
  totals,
  type Accounts,
  type Report,
  type Line,
  type Product,
} from "./accounts";
import { SupplierEdit, type Edit } from "./supplier-edit";
import { SupplierStatement } from "./supplier-statement";
import { SupplierBalances } from "./supplier-balances";
import { GiftUndo } from "../inventory/gift-undo";
import "./suppliers.css";

const tabs = ["月度对账", "欠款与结款", "进货明细", "商品与厂家"] as const;
const states = { pending: "待核对", posted: "已核价", excluded: "已排除" };
const pageSize = 20;
const monthOf = (d: Date) => d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0");
const compact = (s: string) => s.replace(/[【】\s]/g, "").toLowerCase();
const incomplete = (p: Product) => !p.supplier || p.skus.some((s) => !(Number(s.cost) > 0));
function ProductCosts({ product: p }: { product: Product }) {
  const groups = new Map<number, string[]>();
  for (const sku of p.skus) {
    const price = Number(sku.cost) > 0 ? Number(sku.cost) : 0;
    if (!groups.has(price)) groups.set(price, []);
    groups.get(price)!.push(sku.color || "默认");
  }
  return (
    <>
      {Array.from(groups, ([price, colors]) => (
        <div key={price}>
          {groups.size > 1 && colors.join("、") + "："}
          {price ? money(price) + " / " + p.unit : <span className="sa-warn">缺成本价</span>}
          {!!price && Number(p.pack) > 0 && " · " + money(price * Number(p.pack)) + " / 件"}
        </div>
      ))}
    </>
  );
}
const rowKey = (r: Line | Product) => ("spu" in r ? productKey(r) : String(r.id));

export function SupplierAccounts({ canPurchase = false }: { canPurchase?: boolean }) {
  const cache = useQueryClient();
  const [month, setMonth] = useState(() => monthOf(new Date()));
  const [data, setData] = useState<Accounts>();
  const [error, warn] = useState("");
  const [refresh, reload] = useState(0);
  const [tab, setTab] = useState<(typeof tabs)[number]>("月度对账");
  const [party, setParty] = useState("");
  const [search, setSearch] = useState("");
  const [filter, setFilter] = useState("");
  const [page, setPage] = useState(0);
  const [selected, select] = useState<string[]>([]);
  const [edit, setEdit] = useState<Edit | null>(null);
  const [report, preview] = useState<{ result: Report; id: number }>();
  const [loading, lock] = useState(false);
  const [message, notice] = useState("");
  const monthly = tab === "月度对账",
    ledger = tab === "欠款与结款",
    catalog = tab === "商品与厂家";
  function reset() {
    setPage(0);
    select([]);
    notice("");
    warn("");
  }
  function go(next: (typeof tabs)[number], supplier = "", status = "") {
    reset();
    setTab(next);
    setSearch("");
    setParty(supplier);
    setFilter(status);
  }
  function move(step: number) {
    const [year, m] = month.split("-").map(Number);
    changeMonth(monthOf(new Date(year, m - 1 + step, 1)));
  }
  function changeMonth(value: string) {
    if (value !== month && /^20\d\d-(0[1-9]|1[012])$/.test(value)) {
      reset();
      setMonth(value);
    }
  }
  useEffect(() => {
    if (ledger) return;
    const controller = new AbortController();
    setData(undefined);
    warn("");
    post<Accounts>("month", { month }, controller.signal)
      .then((result) => {
        if (!controller.signal.aborted) setData(result);
      })
      .catch((e) => {
        if (!controller.signal.aborted) warn(e.message);
      });
    return () => controller.abort();
  }, [month, refresh, ledger]);
  async function save(body: object) {
    await post("change", { ...body, month, token: data?.token });
    if (edit && "products" in edit) void cache.invalidateQueries({ queryKey: queryKeys.products.root });
    setEdit(null);
    reset();
    notice("已保存");
    reload((n) => n + 1);
  }
  async function show(id: number) {
    warn("");
    lock(true);
    try {
      const result = await post<Report>("statement", { month, supplier: id });
      preview({ result, id });
    } catch (e) {
      warn(e instanceof Error ? e.message : "无法生成对账单");
    } finally {
      lock(false);
    }
  }
  const all = data?.lines || [];
  const parties = data?.suppliers || [];
  const name = (id: number | null) =>
    id ? parties.find((s) => s.id === id)?.name || "原供货商 #" + id : "未分配";
  const match = (id: number | null) => !party || String(id || 0) === party;
  const needle = compact(search);
  const lines = all.filter(
    (r) =>
      match(r.supplier) &&
      (!filter || r.state === filter) &&
      compact([r.title, r.color, r.sku_no, r.doc_no, r.warehouse, r.operator, r.note].join(" ")).includes(needle),
  );
  const products = (data?.products || []).filter(
    (p) =>
      match(p.supplier) &&
      (!filter || incomplete(p)) &&
      compact([p.title, p.series, ...p.skus.map((s) => s.color)].join(" ")).includes(needle),
  );
  const summary = Array.from(new Set([...parties.map((p) => p.id), ...all.map((r) => r.supplier || 0)]))
    .filter(match)
    .map((id) => ({ id, ...totals(lines.filter((r) => (r.supplier || 0) === id)) }))
    .filter((row) => row.count || row.id)
    .sort((a, b) => b.pending - a.pending || b.amount - a.amount);
  const aggregate = totals(lines);
  const size = catalog ? products.length : lines.length;
  const pages = Math.max(1, Math.ceil(size / pageSize));
  const offset = Math.min(page, pages - 1) * pageSize;
  const visibleProducts = products.slice(offset, offset + pageSize);
  const visibleLines = lines.slice(offset, offset + pageSize);
  const activeSuppliers = new Set(parties.filter((p) => p.status === "active").map((p) => p.id));
  const needsBinding = (r: Line) => !r.supplier || (r.state === "pending" && !activeSuppliers.has(r.supplier));
  const available = visibleProducts.map(rowKey);
  const checkbox = (r?: Product) => {
    const k = r ? rowKey(r) : null;
    const checked = k
      ? selected.includes(k)
      : available.length > 0 && available.every((v) => selected.includes(v));
    return (
      <input
        type="checkbox"
        aria-label={r ? "选择 " + r.title : "全选本页可处理项"}
        checked={checked}
        disabled={k ? !available.includes(k) : !available.length}
        onChange={() =>
          select(!k ? (checked ? [] : available) : checked ? selected.filter((v) => v !== k) : [...selected, k])
        }
      />
    );
  };
  function batch() {
    setEdit({ products: visibleProducts.filter((p) => selected.includes(rowKey(p))) });
  }
  function assign(r: Line) {
    const product = data?.products.find((p) => p.spu === r.spu_id && p.skus.some((s) => s.sku === r.sku_id));
    if (product) setEdit({ products: [product] });
    else warn("原商品或颜色已不存在，请核查原始单据");
  }
  return (
    <section className="sa-page">
      <div className="sa-tools">
        <div className="sa-tabs">
          {tabs.map((t) => (
            <button key={t} aria-pressed={tab === t} onClick={() => go(t)}>
              {t}
            </button>
          ))}
        </div>
        <div className="sa-tools sa-end">
          {!catalog && (
            <>
              <Button title="上个月" variant="outline" size="icon" onClick={() => move(-1)}>
                <ChevronLeft />
              </Button>
              <input
                aria-label="对账月份"
                type="month"
                min="2000-01"
                max="2099-12"
                value={month}
                onChange={(e) => changeMonth(e.target.value)}
              />
              <Button title="下个月" variant="outline" size="icon" onClick={() => move(1)}>
                <ChevronRight />
              </Button>
            </>
          )}
          <Button
            title="刷新"
            variant="outline"
            size="icon"
            onClick={() => {
              reset();
              reload((n) => n + 1);
            }}
          >
            <RefreshCw />
          </Button>
        </div>
      </div>
      {error && (
        <p className="sa-warn" role="alert">
          {error}
        </p>
      )}
      {message && <p role="status">{message}</p>}
      {ledger ? (
        <SupplierBalances
          key={month + ":" + refresh}
          month={month}
          id={Number(party)}
          choose={(id) => setParty(id ? String(id) : "")}
        />
      ) : !data ? (
        !error && <p>正在核对入库记录…</p>
      ) : (
        <>
          <div className="sa-tools">
            <select
              aria-label="供货商"
              value={party}
              onChange={(e) => {
                reset();
                setParty(e.target.value);
              }}
            >
              <option value="">全部供货商</option>
              <option value="0">未分配</option>
              {parties.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                  {p.status === "active" ? "" : "（停用）"}
                </option>
              ))}
            </select>
            {!monthly && (
              <>
                <select
                  aria-label="筛选状态"
                  value={filter}
                  onChange={(e) => {
                    reset();
                    setFilter(e.target.value);
                  }}
                >
                  <option value="">全部状态</option>
                  {catalog ? (
                    <option value="missing">缺厂家或成本价</option>
                  ) : (
                    Object.entries(states).map(([k, v]) => (
                      <option value={k} key={k}>
                        {v}
                      </option>
                    ))
                  )}
                </select>
                <label className="sa-search">
                  <Search size={16} />
                  <input
                    type="search"
                    placeholder={catalog ? "商品、系列、颜色" : "商品、颜色、单号、仓库"}
                    value={search}
                    onChange={(e) => {
                      reset();
                      setSearch(e.target.value);
                    }}
                  />
                </label>
                {catalog && (
                  <Button className="sa-end" onClick={batch} disabled={!selected.length}>
                    批量绑定厂家（{selected.length}）
                  </Button>
                )}
              </>
            )}
          </div>
          {catalog ? (
            <p>
              共 {size} 款 · {products.filter(incomplete).length} 款待完善
            </p>
          ) : (
            <div className="sa-stat">
              <div>
                进货单<strong>{aggregate.docs} 张</strong>
              </div>
              <div>
                入库数量<strong>{aggregate.quantity}</strong>
              </div>
              <div>
                已核价金额<strong>{money(aggregate.amount)}</strong>
              </div>
              <button disabled={!monthly || !aggregate.pending} onClick={() => go("进货明细", party, "pending")}>
                待核对<strong className={aggregate.pending ? "sa-warn" : ""}>{aggregate.pending} 行</strong>
              </button>
            </div>
          )}
          <div className={monthly ? "sa-scroll sa-month" : catalog ? "sa-scroll" : "sa-scroll sa-month sa-receipts"}>
            <table>
              {monthly ? (
                <>
                  <thead>
                    <tr>
                      <th>供货商</th>
                      <th>进货单</th>
                      <th>入库数量</th>
                      <th>已核价金额</th>
                      <th>待核对</th>
                      <th>操作</th>
                    </tr>
                  </thead>
                  <tbody>
                    {summary.map((row) => (
                      <tr key={row.id}>
                        <td>
                          {row.id ? (
                            <button
                              className="sa-party"
                              title="查看欠款与结款"
                              onClick={() => go("欠款与结款", String(row.id))}
                            >
                              {name(row.id)}
                            </button>
                          ) : (
                            <strong>未分配</strong>
                          )}
                        </td>
                        <td data-label="进货单">{row.docs} 张</td>
                        <td data-label="入库数量">{row.quantity}</td>
                        <td data-label="已核价金额">{row.count > row.pending ? money(row.amount) : "—"}</td>
                        <td data-label="待核对">
                          {row.pending ? (
                            <button className="sa-warn" onClick={() => go("进货明细", String(row.id), "pending")}>
                              {row.pending} 行
                            </button>
                          ) : (
                            "—"
                          )}
                        </td>
                        <td>
                          <div className="sa-tools">
                            <Button variant="outline" size="sm" onClick={() => go("进货明细", String(row.id))}>
                              查看明细
                            </Button>
                            {row.id !== 0 && (
                              <Button
                                variant="outline"
                                size="sm"
                                disabled={loading || row.count === row.pending}
                                onClick={() => show(row.id)}
                              >
                                <FileText />
                                对账单
                              </Button>
                            )}
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </>
              ) : catalog ? (
                <>
                  <thead>
                    <tr>
                      <th>{checkbox()}</th>
                      <th>系列 / 商品</th>
                      <th>固定供货商</th>
                      <th>进货价（商品成本价）</th>
                      <th>件规</th>
                      <th>零售价</th>
                      <th>操作</th>
                    </tr>
                  </thead>
                  <tbody>
                    {visibleProducts.map((p) => (
                      <tr key={rowKey(p)}>
                        <td>{checkbox(p)}</td>
                        <td>
                          <strong>{p.title}</strong>
                          <small>
                            {p.skus
                              .map((s) => s.color)
                              .filter(Boolean)
                              .join("、")}
                          </small>
                        </td>
                        <td>{p.conflict ? <span className="sa-warn">同系列厂家冲突</span> : name(p.supplier)}</td>
                        <td>
                          <ProductCosts product={p} />
                        </td>
                        <td>{Number(p.pack) > 0 ? number(p.pack!) + p.unit + "/件" : "—"}</td>
                        <td>{Array.from(new Set(p.skus.map((s) => money(s.retail)))).join("、")}</td>
                        <td>
                          <Button size="sm" variant="outline" onClick={() => setEdit({ products: [p] })}>
                            绑定厂家
                          </Button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </>
              ) : (
                <>
                  <thead>
                    <tr>
                      <th>入库日期 / 单号</th>
                      <th>供货商</th>
                      <th>商品 / 颜色</th>
                      <th>数量</th>
                      <th>进货价</th>
                      <th>金额</th>
                      <th>仓库 / 经手人</th>
                      <th>状态</th>
                      <th>操作</th>
                    </tr>
                  </thead>
                  <tbody>
                    {visibleLines.map((r) => (
                      <tr key={r.id}>
                        <td>
                          {r.confirmed_at}
                          <small>{r.doc_no}</small>
                        </td>
                        <td data-label="供货商">{name(r.supplier)}</td>
                        <td>
                          <strong>{r.title}</strong> {r.color}
                          <small>{r.note}</small>
                        </td>
                        <td data-label="数量">
                          {number(r.quantity)}
                          {r.unit}
                          {Number(r.case_pack) > 0 && (
                            <small>
                              {number(r.case_pack!)}
                              {r.unit}/件
                            </small>
                          )}
                        </td>
                        <td data-label="进货价">
                          {r.unit_cost
                            ? money(r.unit_cost)
                            : r.suggested_price
                              ? (r.price_source === "cost" ? "成本 " : "原单 ") + money(r.suggested_price)
                              : "—"}
                        </td>
                        <td data-label="金额">
                          {r.state === "posted" ? money(r.amount) : "—"}
                        </td>
                        <td>
                          {r.warehouse}
                          <small>{r.operator}</small>
                        </td>
                        <td className={r.state === "pending" ? "sa-warn" : ""}>
                          {r.state !== "pending" ? states[r.state] : needsBinding(r) ? "待绑定供货商"
                            : !r.suggested_price ? "缺进货价" : "待核对来源"}
                          <small>{r.conflict ? "厂家冲突" : r.historical ? "历史进货" : ""}</small>
                        </td>
                        <td>
                          <div className="sa-tools">
                            {canPurchase && r.can_undo && (
                              <GiftUndo id={r.document_id} number={r.doc_no} onDone={(msg) => {
                                reset();
                                notice(msg);
                                reload((n) => n + 1);
                              }} />
                            )}
                            {r.state !== "excluded" && (
                              <Button
                                size="sm"
                                variant="outline"
                                onClick={() =>
                                  needsBinding(r) ? assign(r) : setEdit({ action: "confirm", lines: [r] })
                                }
                              >
                                {needsBinding(r)
                                  ? "绑定"
                                  : r.state === "posted"
                                    ? "调价"
                                    : r.suggested_price
                                      ? "核对"
                                      : "补价"}
                              </Button>
                            )}
                            <Button
                              size="sm"
                              variant="ghost"
                              onClick={() =>
                                setEdit({ lines: [r], action: r.state === "excluded" ? "restore" : "exclude" })
                              }
                            >
                              {r.state === "excluded" ? "恢复" : "排除"}
                            </Button>
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </>
              )}
            </table>
            {!(monthly ? summary.length : size) && <p className="sa-empty">暂无符合条件的记录</p>}
          </div>
          {!monthly && (
            <div className="sa-tools sa-end">
              共 {size} 项 · {offset / pageSize + 1} / {pages}
              <Button
                variant="outline"
                size="icon"
                title="上一页"
                disabled={!offset}
                onClick={() => {
                  select([]);
                  setPage(offset / pageSize - 1);
                }}
              >
                <ChevronLeft />
              </Button>
              <Button
                variant="outline"
                size="icon"
                title="下一页"
                disabled={offset + pageSize >= size}
                onClick={() => {
                  select([]);
                  setPage(offset / pageSize + 1);
                }}
              >
                <ChevronRight />
              </Button>
            </div>
          )}
          {edit && <SupplierEdit edit={edit} data={data} save={save} close={() => setEdit(null)} />}
        </>
      )}
      {report && (
        <SupplierStatement report={report.result} supplier={report.id} close={() => preview(undefined)} />
      )}
    </section>
  );
}
