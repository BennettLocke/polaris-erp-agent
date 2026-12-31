import { useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowLeft, Bot, ChevronLeft, ChevronRight, Pencil, RefreshCw, UserRound, Wrench } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { fetchMessages, fetchThreads, saveAlias, type Thread, type Turn } from "./types";

const channels = [
  ["all", "全部"],
  ["wecom_dm", "企微员工"],
  ["wecom_group", "企微内部群"],
  ["web_chat", "网站对话框"],
  ["mcp", "远程 MCP"],
  ["external_inbound", "智能体客户端"],
];

function stamp(iso: string) {
  return iso.slice(5, 16).replace("T", " ");
}

type EditTarget = Pick<Thread, "thread_key" | "target_id" | "alias" | "display_name">;

function AliasDialog({ target, close }: { target: EditTarget; close: () => void }) {
  const [alias, setAlias] = useState(target.alias);
  const client = useQueryClient();
  const save = useMutation({
    mutationFn: () => saveAlias(target.thread_key, alias.trim()),
    onSuccess: async () => {
      await client.invalidateQueries({ queryKey: ["console-threads"] });
      close();
    },
  });
  return (
    <Dialog open onOpenChange={(open) => !open && close()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>编辑备注名</DialogTitle>
          <DialogDescription className="pac-wrap">
            {target.display_name} · {target.target_id}
          </DialogDescription>
        </DialogHeader>
        <form
          className="pac-stack"
          onSubmit={(event) => {
            event.preventDefault();
            save.mutate();
          }}
        >
          <Input
            aria-label="备注名"
            maxLength={48}
            placeholder="输入中文备注名，留空可清除"
            value={alias}
            onChange={(event) => setAlias(event.target.value)}
          />
          {save.error && <span role="alert">{save.error.message}</span>}
          <DialogFooter>
            <Button variant="outline" className="whitespace-nowrap shrink-0" onClick={close}>
              取消
            </Button>
            <Button type="submit" className="whitespace-nowrap shrink-0" disabled={save.isPending}>
              保存备注
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function EditButton({ target, edit }: { target: EditTarget; edit: (t: EditTarget) => void }) {
  return (
    <Button
      variant="ghost"
      size="icon-sm"
      className="whitespace-nowrap shrink-0"
      aria-label={"编辑备注 · " + target.display_name}
      onClick={() => edit(target)}
    >
      <Pencil size={14} />
    </Button>
  );
}

function Exchange({ turn, thread, edit }: { turn: Turn; thread: Thread; edit: (t: EditTarget) => void }) {
  const group = thread.channel === "wecom_group";
  const author = turn.sender_display_name || (group ? "历史发言人" : thread.alias || thread.channel_label);
  const status =
    turn.reason === "kill_switch"
      ? "急停拦截"
      : turn.status === "error"
        ? "调用失败"
        : turn.denied || turn.blocked_tools.length
          ? "策略拦截"
          : "";
  return (
    <article className="pac-exchange">
      <div className="pac-toolbar-group">
        <UserRound size={15} />
        <strong>{author}</strong>
        {group && turn.sender_id && (
          <>
            {turn.sender_id !== author && <span>{turn.sender_id}</span>}
            <EditButton
              edit={edit}
              target={{
                thread_key: "wecom_dm:" + turn.sender_id,
                alias: turn.sender_alias,
                display_name: author,
                target_id: turn.sender_id,
              }}
            />
          </>
        )}
        <time dateTime={turn.created_at}>{stamp(turn.created_at)}</time>
      </div>
      <p>{turn.question || "（无提问内容）"}</p>
      <div className="pac-toolbar-group">
        <Bot size={16} />
        <strong>北极星</strong>
        <span>{turn.elapsed_ms} ms</span>
        {status && <span className="pac-pill pac-pill--warn">{status}</span>}
      </div>
      <p>{turn.reply || "（无回复）"}</p>
      {(turn.tools_called.length > 0 || turn.blocked_tools.length > 0) && (
        <div className="pac-tools">
          <Wrench size={13} />
          <span>
            {turn.tools_called.join(" · ")}
            {turn.blocked_tools.length > 0 && " 拦截 " + turn.blocked_tools.join(" · ")}
          </span>
        </div>
      )}
    </article>
  );
}

export function ThreadPanel() {
  const [channel, setChannel] = useState("all");
  const [input, setInput] = useState("");
  const [query, setQuery] = useState("");
  const [page, setPage] = useState(1);
  const [selected, select] = useState("");
  const [editing, edit] = useState<EditTarget | null>(null);
  const client = useQueryClient();

  useEffect(() => {
    const timer = setTimeout(() => {
      if (query !== input) {
        setQuery(input);
        select("");
        setPage(1);
      }
    }, 250);
    return () => clearTimeout(timer);
  }, [input, query]);

  const list = useQuery({
    queryKey: ["console-threads", "list", channel, query, page],
    queryFn: () => fetchThreads(channel, query, page),
    gcTime: 0,
  });
  const rows = list.data?.items ?? [];
  const active = rows.find((item) => item.thread_key === selected) ?? rows[0];
  const messages = useQuery({
    queryKey: ["console-threads", "messages", active?.thread_key],
    queryFn: () => fetchMessages(active.thread_key),
    enabled: Boolean(active),
    gcTime: 0,
  });
  useEffect(() => {
    if (list.data && !list.data.items.length && page > 1) setPage(1);
  }, [list.data, page]);

  const pages = list.data ? Math.ceil(list.data.total / list.data.limit) : 0;
  useEffect(() => {
    if (selected && window.matchMedia("(max-width: 900px)").matches) window.scrollTo(0, 0);
  }, [selected]);

  const mobileDetail = Boolean(selected && selected === active?.thread_key);
  return (
    <div className="pac-stack" data-detail={mobileDetail}>
      <div className="pac-thread-filters pac-toolbar">
        <div role="navigation" className="pac-subnav" aria-label="渠道筛选">
          {channels.map(([id, label]) => (
            <Button
              key={id}
              className="whitespace-nowrap shrink-0"
              size="sm"
              variant={channel === id ? "default" : "ghost"}
              aria-pressed={channel === id}
              onClick={() => {
                setChannel(id);
                select("");
                setPage(1);
              }}
            >
              {label}
            </Button>
          ))}
        </div>
        <div className="pac-thread-search">
          <Input
            type="search"
            aria-label="搜索会话"
            placeholder="搜索备注、名称或摘要"
            value={input}
            onChange={(e) => setInput(e.target.value)}
          />
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label="刷新会话"
            className="whitespace-nowrap shrink-0"
            disabled={list.isFetching || messages.isFetching}
            onClick={() => void client.invalidateQueries({ queryKey: ["console-threads"] })}
          >
            <RefreshCw size={15} />
          </Button>
        </div>
      </div>
      {list.error && <div role="alert">{list.error.message}</div>}
      {list.isPending && <p>正在读取会话…</p>}
      {list.data && !rows.length && <p>暂无匹配会话</p>}
      {active && (
        <div className="pac-conversations">
          <aside aria-label="会话列表">
            {rows.map((row) => (
              <div key={row.thread_key} className="pac-thread" data-active={row === active}>
                <Button
                  variant="ghost"
                  className="pac-thread-open whitespace-nowrap shrink-0"
                  aria-pressed={row === active}
                  onClick={() => select(row.thread_key)}
                >
                  <strong>{row.display_name}</strong>
                  <span>
                    {row.channel_label} · {row.message_count} 条 · {stamp(row.last_active)}
                  </span>
                  <span title={row.summary}>{row.summary}</span>
                </Button>
                <EditButton target={row} edit={edit} />
              </div>
            ))}
            {pages > 1 && (
              <div className="pac-toolbar">
                <Button
                  variant="ghost"
                  size="icon-sm"
                  className="whitespace-nowrap shrink-0"
                  aria-label="上一页"
                  disabled={page === 1}
                  onClick={() => {
                    select("");
                    setPage(page - 1);
                  }}
                >
                  <ChevronLeft />
                </Button>
                <span>
                  {page} / {pages}
                </span>
                <Button
                  variant="ghost"
                  size="icon-sm"
                  className="whitespace-nowrap shrink-0"
                  aria-label="下一页"
                  disabled={page >= pages}
                  onClick={() => {
                    select("");
                    setPage(page + 1);
                  }}
                >
                  <ChevronRight />
                </Button>
              </div>
            )}
          </aside>
          <section className="pac-timeline pac-wrap" key={active.thread_key} aria-label="对话详情">
            <header className="pac-toolbar">
              <Button
                className="pac-back whitespace-nowrap shrink-0"
                variant="ghost"
                size="sm"
                onClick={() => select("")}
              >
                <ArrowLeft size={15} />
                返回列表
              </Button>
              <div className="pac-toolbar-group">
                <strong>{active.display_name}</strong>
                <EditButton target={active} edit={edit} />
              </div>
              <span>
                {active.channel_label} · {active.message_count} 条
              </span>
            </header>
            {messages.isPending && <p>正在读取对话…</p>}
            {messages.error && <p role="alert">{messages.error.message}</p>}
            {messages.data?.items.map((turn) => (
              <Exchange key={turn.id} turn={turn} thread={active} edit={edit} />
            ))}
          </section>
        </div>
      )}
      {editing && <AliasDialog target={editing} close={() => edit(null)} />}
    </div>
  );
}
