import { useEffect, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Check, ChevronLeft, ChevronRight, ClipboardList, Pencil, Plus, RefreshCw, Search } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogFooter,
  DialogDescription,
} from "@/components/ui/dialog";
import { TeaEditor, Thumb } from "./tea-order-editor";
import {
  teaApi,
  actions,
  stages,
  skuTitle,
  skuDesc,
  photoUrl,
  type Order,
  type Customer,
  type Material,
  type Action,
  type Filters,
  type Permissions,
} from "./tea-orders";
import { teaRollback } from "./progress";
import "./tea-orders.css";

const initial: Filters = { q: "", bag: "", box: "", status: "active" };
const views = { active: "待处理", received: "待包茶", waiting: "包茶中", done: "已完成", all: "全部", canceled: "已取消" };
const titles = { ...actions, create: "接收工单", edit: "编辑工单" };
type Editor = { order: Order | null; initial: Customer | null; key: number };
type Decision = { order: Order; action: Action };

function UndoTea({ order, act }: { order: Order; act: (o: Order, action: Action) => void }) {
  const action = teaRollback(order.status);
  return action && <Button size="sm" variant="outline" onClick={() => act(order, action)}>{actions[action]}</Button>;
}

function Packaging({ material: m, name }: { material: Material | null; name: string }) {
  if (!m) return <span className="tea-muted">不入盒</span>;
  const own = m.source === "own";
  return (
    <div className="tea-pack">
      <Thumb src={m.photo ? photoUrl(m.photo) : m.sku?.image} title={(own ? "自带" : "公司") + name} />
      <span>
        {own && <b className="tea-own-label">自带{name}</b>}
        {own && m.note && <span>{m.note}</span>}
        {m.sku && (
          <>
            {own && <small>参考款</small>}
            <span>{skuTitle(m.sku)}</span>
            <small>{skuDesc(m.sku)}</small>
          </>
        )}
      </span>
    </div>
  );
}
function State({ order: o }: { order: Order }) {
  return <span className={"tea-state " + o.status}>{stages[o.status]}</span>;
}
function Contents({ order: o }: { order: Order }) {
  return (
    <div className="tea-facts">
      <div>
        <small>客户</small>
        <b>{o.customer.name}</b> {o.customer.phone}
      </div>
      <div>
        <small>品种 / 每泡克重</small>
        <b>
          {o.tea} · {o.grams} 克
        </b>{" "}
        {o.tea_source === "auto" ? "（泡袋带入）" : "（手填）"}
      </div>
      <div>
        <small>泡袋</small>
        <Packaging material={o.bag} name="泡袋" />
      </div>
      <div>
        <small>礼盒</small>
        <Packaging material={o.box} name="礼盒" />
      </div>
      {o.total && (
        <div>
          <small>茶叶总量</small>
          {o.total} {o.total_unit}
        </div>
      )}
      {o.note && (
        <div>
          <small>包茶备注</small>
          <span className="tea-note">{o.note}</span>
        </div>
      )}
    </div>
  );
}

function Detail({
  id,
  rights,
  close,
  edit,
  act,
}: {
  id: number;
  rights: Permissions;
  close: () => void;
  edit: (o: Order) => void;
  act: (o: Order, a: Action) => void;
}) {
  const result = useQuery({
    queryKey: ["tea-orders", "detail", id],
    queryFn: ({ signal }) => teaApi.detail(id, signal),
    retry: false,
    staleTime: 0,
  });
  const o = result.data;
  const current = o && (o.status === "waiting" || o.status === "received");
  return (
    <Dialog
      open
      onOpenChange={(v) => {
        if (!v) close();
      }}
    >
      <DialogContent className="tea-modal" aria-describedby={undefined}>
        <DialogHeader>
          <DialogTitle>包茶工单 {o?.order_no}</DialogTitle>
        </DialogHeader>
        <div className="tea-scroll">
          {result.isError ? (
            <div className="form-error">{result.error.message}</div>
          ) : !o ? (
            <p>正在读取工单…</p>
          ) : (
            <>
              <State order={o} />
              <Contents order={o} />
              <h3>操作记录</h3>
              {o.events.map((e, index) => (
                <div className="tea-event" key={e.revision}>
                  <div>
                    <b>{titles[e.action]}</b> · {e.operator_name} <small>{e.created_at}</small>
                  </div>
                  {e.reason && <p>{e.reason}</p>}
                  {e.action === "edit" && (
                    <details>
                      <summary>查看修改前后</summary>
                      {o.events[index + 1] && (
                        <>
                          <small>修改前</small>
                          <Contents order={o.events[index + 1].snapshot} />
                        </>
                      )}
                      <small>修改后</small>
                      <Contents order={e.snapshot} />
                    </details>
                  )}
                </div>
              ))}
            </>
          )}
        </div>
        <DialogFooter>
          {o && rights.reverse && current && (
            <Button variant="destructive" onClick={() => act(o, "cancel")}>
              取消工单
            </Button>
          )}
          {o && rights.advance && <UndoTea order={o} act={act} />}
          {current && (rights.advance ?? rights.edit) && (
            <>
              {rights.edit && <Button variant="outline" onClick={() => edit(o)}>
                <Pencil />
                编辑
              </Button>}
              <Button onClick={() => act(o, o.status === "received" ? "queue" : "complete")}>
                {o.status === "received" ? "确认接收" : "完成"}
              </Button>
            </>
          )}
          {(!current || !rights.edit) && <Button onClick={close}>关闭</Button>}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function Confirm({
  decision: { order, action },
  close,
  done,
}: {
  decision: Decision;
  close: () => void;
  done: (o: Order) => void;
}) {
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const lock = useRef(false);
  const required = action === "cancel";
  async function submit() {
    if (lock.current) return;
    lock.current = true;
    setBusy(true);
    try {
      done(await teaApi.advance(order, action, reason || (action === "reopen" ? actions.reopen : "")));
    } catch (err) {
      setError(err instanceof Error ? err.message : "操作失败");
    } finally {
      lock.current = false;
      setBusy(false);
    }
  }
  return (
    <Dialog
      open
      onOpenChange={(v) => {
        if (!v && !busy) close();
      }}
    >
      <DialogContent className="tea-modal" showCloseButton={!busy}>
        <DialogHeader>
          <DialogTitle>{actions[action]}</DialogTitle>
          <DialogDescription>
            {order.order_no} · {action === "reopen" ? "将退回包茶中" : action === "unqueue" ? "将退回待包茶" : stages[order.status]}
          </DialogDescription>
        </DialogHeader>
        <div className="tea-scroll">
          <Contents order={order} />
          {required && (
            <Textarea
              placeholder="填写原因（必填）"
              aria-label="原因"
              maxLength={300}
              value={reason}
              onChange={(e) => setReason(e.target.value)}
            />
          )}
          {error && (
            <div className="form-error" role="alert">
              {error}
            </div>
          )}
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={close} disabled={busy}>
            返回
          </Button>
          <Button
            variant={action === "cancel" ? "destructive" : "default"}
            disabled={busy || (required && !reason.trim())}
            onClick={() => void submit()}
          >
            {action === "queue" ? actions.queue : "确认" + actions[action]}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export function TeaOrders() {
  const client = useQueryClient();
  const [filters, setFilters] = useState<Filters>(initial);
  const [keyword, setKeyword] = useState("");
  const [page, setPage] = useState(1);
  const [editor, setEditor] = useState<Editor | null>(null);
  const [detail, setDetail] = useState<number | null>(null);
  const [decision, setDecision] = useState<Decision | null>(null);
  const [notice, setNotice] = useState("");
  const sequence = useRef(0);
  const { data, isFetching, error, refetch } = useQuery({
    queryKey: ["tea-orders", "list", filters, page],
    queryFn: ({ signal }) => teaApi.list(filters, page, signal),
    retry: false,
    staleTime: 0,
    refetchOnWindowFocus: true,
  });
  const pages = Math.ceil((data?.total || 0) / 30) || 1;
  useEffect(() => {
    if (data && page > pages) setPage(pages);
  }, [data, pages, page]);
  useEffect(() => {
    const t = setTimeout(() => {
      if (filters.q !== keyword.trim()) {
        setFilters((f) => ({ ...f, q: keyword.trim() }));
        setPage(1);
      }
    }, 280);
    return () => clearTimeout(t);
  }, [keyword, filters.q]);
  function filter(change: Partial<Filters>) {
    setFilters((f) => ({ ...f, ...change }));
    setPage(1);
    setNotice("");
  }
  function openEditor(order: Order | null, customer: Customer | null = null) {
    setDetail(null);
    setEditor({ order, initial: customer, key: ++sequence.current });
    setNotice("");
  }
  function act(order: Order, action: Action) {
    setDetail(null);
    setDecision({ order, action });
  }
  function saved(value: Order, again = false) {
    const created = editor && !editor.order;
    setEditor(null);
    setDecision(null);
    if (created) {
      setFilters({ ...initial, status: "received" });
      setKeyword("");
      setPage(1);
    }
    if (again) openEditor(null, value.customer);
    setNotice(
      value.customer.name +
        " · " +
        value.tea +
        " · " +
        value.order_no +
        " · " +
        (editor ? "已保存" : "已更新为" + stages[value.status]),
    );
    void client.invalidateQueries({ queryKey: ["tea-orders"] });
  }
  return (
    <section className="tea-page" aria-label="包茶工单列表">
      <div className="tea-heading">
        <h2 className="tea-work-title">包茶工单</h2>
        <Button
          variant="outline"
          size="icon-sm"
          aria-label="刷新工单"
          title="刷新工单"
          disabled={isFetching}
          onClick={() => void refetch()}
        >
          <RefreshCw />
        </Button>
        {data?.permissions.edit && (
          <Button size="sm" onClick={() => openEditor(null)}>
            <Plus />
            新建包茶工单
          </Button>
        )}
      </div>
      <div className="tea-stages">
        {Object.entries(views).map(([k, name]) => (
          <button key={k} type="button" aria-pressed={filters.status === k} onClick={() => filter({ status: k })}>
            {name} <span>{data?.counts[k] ?? "·"}</span>
          </button>
        ))}
      </div>
      <div className="tea-filters">
        <div className="tea-search">
          <Search size={16} />
          <Input
            type="search"
            maxLength={80}
            placeholder="搜索客户、工单号、品种、泡袋或礼盒"
            value={keyword}
            onChange={(e) => setKeyword(e.target.value)}
          />
        </div>
        <select aria-label="泡袋筛选" value={filters.bag} onChange={(e) => filter({ bag: e.target.value })}>
          <option value="">全部泡袋</option>
          <option value="company">公司泡袋</option>
          <option value="own">自带泡袋</option>
        </select>
        <select aria-label="入盒筛选" value={filters.box} onChange={(e) => filter({ box: e.target.value })}>
          <option value="">全部入盒要求</option>
          <option value="none">不入盒</option>
          <option value="yes">入盒</option>
          <option value="company">公司礼盒</option>
          <option value="own">自带礼盒</option>
        </select>
        <Button
          variant="ghost"
          size="sm"
          onClick={() => {
            setKeyword("");
            filter(initial);
          }}
        >
          重置
        </Button>
      </div>
      {notice && (
        <p className="tea-success" role="status">
          {notice}
        </p>
      )}
      {error ? (
        <div className="form-error" role="alert">
          {error.message}
        </div>
      ) : !data ? (
        <div className="tea-empty">正在读取工单…</div>
      ) : data.items.length === 0 ? (
        <div className="tea-empty">
          <ClipboardList size={32} />
          {filters.q || filters.box || filters.bag
            ? "没有符合条件的工单"
            : "暂无" + (filters.status === "all" ? "" : views[filters.status as keyof typeof views]) + "工单"}
        </div>
      ) : (
        <>
          <div className="tea-row tea-head">
            <span>客户 / 接收时间</span>
            <span>茶叶 / 克重</span>
            <span>泡袋</span>
            <span>入盒要求</span>
            <span>状态</span>
            <span>操作</span>
          </div>
          {data.items.map((o) => {
            const active = o.status === "waiting" || o.status === "received";
            return (
              <article className="tea-row" key={o.id}>
                <div>
                  <button className="tea-name" type="button" onClick={() => setDetail(o.id)}>
                    {o.customer.name}
                  </button>
                  <small>{o.created_at}</small>
                  <small>{o.order_no}</small>
                </div>
                <div>
                  <strong>{o.tea}</strong>
                  <small>
                    {o.grams} 克/泡{o.total ? " · 共 " + o.total + o.total_unit : ""}
                  </small>
                </div>
                <Packaging material={o.bag} name="泡袋" />
                <Packaging material={o.box} name="礼盒" />
                <State order={o} />
                <div className="tea-actions">
                  <Button size="sm" variant="ghost" onClick={() => setDetail(o.id)}>
                    详情
                  </Button>
                  {data.permissions.advance && <UndoTea order={o} act={act} />}
                  {active && (data.permissions.advance ?? data.permissions.edit) && (
                    <>
                      {data.permissions.edit && <Button
                        size="icon-sm"
                        variant="ghost"
                        aria-label="编辑工单"
                        title="编辑工单"
                        onClick={() => openEditor(o)}
                      >
                        <Pencil />
                      </Button>}
                      <Button
                        size="sm"
                        variant={o.status === "waiting" ? "default" : "outline"}
                        onClick={() => act(o, o.status === "waiting" ? "complete" : "queue")}
                      >
                        {o.status === "waiting" ? (
                          <>
                            <Check />
                            完成
                          </>
                        ) : (
                          "确认接收"
                        )}
                      </Button>
                    </>
                  )}
                </div>
                {o.note && <span className="tea-row-note">备注：{o.note}</span>}
              </article>
            );
          })}
          <div className="tea-pager">
            共 {data.total} 单
            <Button
              size="icon-sm"
              variant="outline"
              disabled={page <= 1}
              onClick={() => setPage(page - 1)}
              aria-label="上一页"
            >
              <ChevronLeft />
            </Button>
            {page} / {pages}
            <Button
              size="icon-sm"
              variant="outline"
              disabled={page >= pages}
              onClick={() => setPage(page + 1)}
              aria-label="下一页"
            >
              <ChevronRight />
            </Button>
          </div>
        </>
      )}
      {editor && (
        <TeaEditor
          key={editor.key}
          order={editor.order}
          initial={editor.initial}
          canUpload={!!data?.permissions.upload}
          onClose={() => setEditor(null)}
          onSaved={saved}
        />
      )}
      {detail !== null && (
        <Detail
          id={detail}
          rights={data?.permissions ?? { edit: false, reverse: false, upload: false }}
          close={() => setDetail(null)}
          edit={openEditor}
          act={act}
        />
      )}
      {decision && <Confirm decision={decision} close={() => setDecision(null)} done={saved} />}
    </section>
  );
}
