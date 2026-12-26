import { canAdvance, rollbackLabel } from "./progress";
import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Plus, LayoutGrid, List, ImageIcon, Search, ArrowRight, RefreshCw, Upload } from "lucide-react";
import { api, request } from "@/api";
import type { AuthUser } from "@/types";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import "./bag-print.css";

const path = "/api/bag-print-orders";
const labels = {
  all: "全部提袋单",
  waiting: "待印刷",
  printing: "印刷晾干中",
  done: "已完成",
  urgent: "待办加急",
  canceled: "已取消",
};
const fields = {
  customer_name: "客户",
  customer_phone: "联系电话",
  bag_spec: "提袋规格 / 关联礼盒",
  bag_size: "尺寸（mm）",
  color_name: "颜色",
  color_hex: "色值",
  qty: "数量",
  craft: "丝印工艺 / 印面",
  plate_no: "网版号 / 状态",
  artwork_url: "丝印稿网址",
  note: "备注",
};
const empty = {
  customer_name: "",
  customer_phone: "",
  bag_spec: "",
  bag_size: "",
  color_name: "",
  color_hex: "#27272a",
  qty: 1,
  craft: "",
  plate_no: "",
  artwork_url: "",
  note: "",
  urgent: 0,
};
type Order = typeof empty & {
  id: number;
  revision: number;
  order_no: string;
  status: "waiting" | "printing" | "done" | "canceled";
};
type Result = { items: Order[]; counts: Record<string, number>; more: boolean };
type Draft = typeof empty & Partial<Order>;

export function BagPrintOrders({ user }: { user: AuthUser }) {
  const client = useQueryClient();
  const [filter, setFilter] = useState("all");
  const [page, setPage] = useState(1);
  const [keyword, setKeyword] = useState("");
  const [table, setTable] = useState(false);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [preview, setPreview] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const edit = user.permissions.includes("开单");
  const params = new URLSearchParams({
    keyword,
    page: String(page),
    status: filter === "urgent" ? "active" : filter,
  });
  if (filter === "urgent") params.set("urgent", "1");
  const {
    data,
    isLoading,
    error: loadError,
    refetch,
  } = useQuery({
    queryKey: ["bag-print", user.id, params.toString()],
    queryFn: ({ signal }) => request<Result>(path + "?" + params, { signal }),
  });
  function select(value: string) {
    setFilter(value);
    setPage(1);
  }
  async function save(url: string, method: string, body: object) {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      await request(url, { method, body: JSON.stringify(body) });
      if (draft && !draft.id) {
        select("all");
        setKeyword("");
      }
      if (!draft && page > 1 && data?.items.length === 1) setPage(page - 1);
      setDraft(null);
      await client.invalidateQueries({ queryKey: ["bag-print"] });
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  async function upload(file: File) {
    setBusy(true);
    setError("");
    try {
      const result = await api.uploadWorkflowOrderImage(file);
      const url = result.url || result.full_url || result.images || result.path;
      if (!url) throw new Error("图片未返回地址");
      setDraft((d) => d && { ...d, artwork_url: new URL(url, location.origin).href });
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  function actions(order: Order) {
    const url = path + "/" + order.id;
    const { status, revision } = order;
    const active = status === "waiting" || status === "printing";
    const undo = status === "canceled" ? "恢复工单" : rollbackLabel("bag", status === "done");
    function act(action: string) {
      void save(url + "/action", "POST", { action, revision });
    }
    return (
      <div className="bp-actions">
        {edit && active && (
          <Button
            size="sm"
            variant="ghost"
            onClick={() => {
              setError("");
              setDraft(order);
            }}
          >
            编辑
          </Button>
        )}
        {edit && active && (
          <Button
            size="sm"
            variant="ghost"
            disabled={busy}
            onClick={() => confirm("取消 " + order.order_no + "？") && act("cancel")}
          >
            取消
          </Button>
        )}
        {user.permissions.includes("删单") && (
          <Button
            size="sm"
            variant="ghost"
            disabled={busy}
            onClick={() => confirm("永久删除 " + order.order_no + "？") && save(url, "DELETE", { revision })}
          >
            删除
          </Button>
        )}
        {canAdvance(user, "bag") && status !== "waiting" && (status !== "canceled" || edit) && (
          <Button size="sm" variant="outline" disabled={busy} onClick={() => confirm("确认" + undo + "？") && act("withdraw")}>
            {undo}
          </Button>
        )}
        {active && canAdvance(user, "bag") && (
          <Button size="sm" disabled={busy} onClick={() => act(status === "waiting" ? "start" : "complete")}>
            {status === "waiting" ? "开始印刷" : "确认完工"}
            <ArrowRight />
          </Button>
        )}
      </div>
    );
  }
  function art(order: Order) {
    return (
      <button
        className="bp-art"
        disabled={!order.artwork_url}
        onClick={() => setPreview(order.artwork_url)}
        aria-label="放大丝印稿"
      >
        {order.artwork_url ? <img src={order.artwork_url} alt="丝印稿" /> : <ImageIcon />}
      </button>
    );
  }
  function info(order: Order) {
    return (
      <div className="bp-info">
        <strong>
          {order.customer_name} · {order.qty} 个
        </strong>
        <div>
          {order.bag_spec} {order.bag_size}
        </div>
        <div>
          <i style={{ background: order.color_hex }} />
          {order.color_name || "未选颜色"} · {order.plate_no || "待定网版"}
        </div>
      </div>
    );
  }
  return (
    <div className="bp">
      <div className="bp-kpis">
        {Object.entries(labels)
          .slice(0, 5)
          .map(([key, title]) => (
            <button key={key} aria-pressed={filter === key} onClick={() => select(key)}>
              {title}
              <b>{data?.counts[key] ?? "—"}</b>
            </button>
          ))}
      </div>
      <div className="bp-tools">
        <label>
          <Search size={16} />
          <Input
            placeholder="搜索单号、客户、规格、网版号"
            value={keyword}
            onChange={(e) => {
              setKeyword(e.target.value);
              setPage(1);
            }}
          />
        </label>
        <Button
          variant={filter === "canceled" ? "secondary" : "ghost"}
          onClick={() => select(filter === "canceled" ? "all" : "canceled")}
        >
          已取消
        </Button>
        <Button variant={table ? "ghost" : "secondary"} onClick={() => setTable(false)}>
          <LayoutGrid />
          看板
        </Button>
        <Button variant={table ? "secondary" : "ghost"} onClick={() => setTable(true)}>
          <List />
          列表
        </Button>
        <Button variant="ghost" size="icon" aria-label="刷新" onClick={() => void refetch()}>
          <RefreshCw />
        </Button>
        {edit && (
          <Button
            onClick={() => {
              setError("");
              setDraft(empty);
            }}
          >
            <Plus />
            新建提袋印刷工单
          </Button>
        )}
      </div>
      {(loadError || error) && !draft && <p role="alert">{loadError?.message || error}</p>}
      {isLoading ? (
        "加载中…"
      ) : data && !data.items.length ? (
        <p className="bp-empty">没有符合条件的提袋工单</p>
      ) : null}
      {table && !!data?.items.length && (
        <div className="bp-columns">
          <b>单号 / 状态</b>
          <b>丝印稿与提袋信息</b>
          <b>工艺与备注</b>
          <b>操作</b>
        </div>
      )}
      <div className={table ? "bp-list" : "bp-cards"}>
        {data?.items.map((order) => {
          const step = { waiting: 1, printing: 2, done: 3, canceled: -1 }[order.status];
          return (
            <article key={order.id}>
              <header>
                <b>{order.order_no}</b>
                {!!order.urgent && <em>加急</em>}
                <span className={order.status}>{labels[order.status]}</span>
              </header>
              <section>
                {art(order)}
                {info(order)}
              </section>
              <div className="bp-note">
                <span>{order.craft || "工艺待定"}</span> {order.note}
              </div>
              {!table && (
                <div className="bp-track">
                  {["已下单", "待印刷", "印刷晾干", "已完成"].map((title, i) => (
                    <span key={title} data-active={i <= step}>
                      {title}
                    </span>
                  ))}
                </div>
              )}
              {actions(order)}
            </article>
          );
        })}
      </div>
      {(page > 1 || data?.more) && (
        <div className="bp-actions">
          <Button variant="outline" disabled={page === 1} onClick={() => setPage(page - 1)}>
            上一页
          </Button>
          {page}
          <Button variant="outline" disabled={!data?.more} onClick={() => setPage(page + 1)}>
            下一页
          </Button>
        </div>
      )}
      <Dialog
        open={!!draft}
        onOpenChange={(open) => {
          if (!open && !busy) setDraft(null);
        }}
      >
        <DialogContent className="bp-dialog">
          <DialogHeader>
            <DialogTitle>{draft?.id ? "编辑" : "新建"}提袋印刷工单</DialogTitle>
          </DialogHeader>
          {draft && (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                void save(draft.id ? path + "/" + draft.id : path, draft.id ? "PATCH" : "POST", draft);
              }}
            >
              <div className="bp-fields">
                {(Object.keys(fields) as (keyof typeof fields)[]).map((key) => (
                  <label key={key}>
                    {fields[key]}
                    <Input
                      required={["customer_name", "qty", "bag_spec"].includes(key)}
                      type={
                        key === "qty"
                          ? "number"
                          : key === "color_hex"
                            ? "color"
                            : key === "artwork_url"
                              ? "url"
                              : "text"
                      }
                      min={1}
                      value={draft[key]}
                      onChange={(e) => setDraft({ ...draft, [key]: e.target.value })}
                    />
                  </label>
                ))}
                <label>
                  <span>
                    <Upload size={14} /> 上传丝印稿
                  </span>
                  <Input
                    type="file"
                    accept="image/*"
                    disabled={busy}
                    onChange={(e) => e.target.files?.[0] && upload(e.target.files[0])}
                  />
                </label>
              </div>
              <label className="bp-urgent">
                <input
                  type="checkbox"
                  checked={!!draft.urgent}
                  onChange={(e) => setDraft({ ...draft, urgent: Number(e.target.checked) })}
                />{" "}
                加急处理
              </label>
              {error && <p role="alert">{error}</p>}
              <DialogFooter>
                <Button type="button" variant="outline" onClick={() => setDraft(null)} disabled={busy}>
                  取消
                </Button>
                <Button disabled={busy} type="submit">
                  保存工单
                </Button>
              </DialogFooter>
            </form>
          )}
        </DialogContent>
      </Dialog>
      <Dialog open={!!preview} onOpenChange={() => setPreview("")}>
        <DialogContent className="bp-preview">
          <DialogTitle>丝印稿</DialogTitle>
          {preview && <img src={preview} alt="丝印稿高清预览" />}
        </DialogContent>
      </Dialog>
    </div>
  );
}
