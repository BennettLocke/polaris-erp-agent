import { AlertTriangle, RefreshCw } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from "@/components/ui/empty";
import { Skeleton } from "@/components/ui/skeleton";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import type { ConsoleAuditData, ConsoleAuditItem } from "./types";

type Props = {
  data: ConsoleAuditData | null;
  loading: boolean;
  error: string;
  channel: string;
  status: string;
  onChannelChange: (channel: string) => void;
  onStatusChange: (status: string) => void;
  onRefresh: () => void;
};

const CHANNEL_FILTERS = [
  { value: "all", label: "全部渠道" },
  { value: "mcp", label: "远程 MCP" },
  { value: "wecom", label: "企微机器人" },
  { value: "external_inbound", label: "B 机 / 对外通道" },
  { value: "web_chat", label: "网站对话框" },
];

const STATUS_FILTERS = [
  { value: "all", label: "全部结果" },
  { value: "ok", label: "正常放行" },
  { value: "denied", label: "拦截 / 急停" },
  { value: "error", label: "执行异常" },
];

function formatTime(iso: string): string {
  if (!iso) return "—";
  return iso.replace("T", " ").slice(5, 19);
}

function statusPill(item: ConsoleAuditItem): { label: string; tone: "ok" | "danger" | "warn" } {
  if (item.status === "blocked" || item.reason === "kill_switch") {
    return { label: "急停拦截", tone: "danger" };
  }
  if (item.denied || item.status === "denied") {
    return { label: "策略拒绝", tone: "warn" };
  }
  if (item.status === "error") {
    return { label: "执行异常", tone: "danger" };
  }
  return { label: "正常放行", tone: "ok" };
}

export function AuditLogPanel({
  data,
  loading,
  error,
  channel,
  status,
  onChannelChange,
  onStatusChange,
  onRefresh,
}: Props) {
  const items = data?.items || [];

  return (
    <div className="pac-stack">
      <Card>
        <CardHeader>
          <CardTitle>多渠道对话回放与审计</CardTitle>
          <CardDescription>
            统一汇聚企微、B 机对外通道、远程 MCP 与网站对话框的结构化只读审计记录。用户标识、凭据与手机号均已脱敏，保留最近 2000 条。
          </CardDescription>
        </CardHeader>
        <CardContent className="pac-stack">
          <div className="pac-toolbar">
            <div className="pac-toolbar-group" role="group" aria-label="按渠道筛选">
              {CHANNEL_FILTERS.map((opt) => (
                <Button
                  key={opt.value}
                  size="sm"
                  variant={channel === opt.value ? "default" : "outline"}
                  className="pac-btn-nowrap"
                  onClick={() => onChannelChange(opt.value)}
                >
                  {opt.label}
                </Button>
              ))}
            </div>
            <div className="pac-toolbar-group">
              {STATUS_FILTERS.map((opt) => (
                <Button
                  key={opt.value}
                  size="sm"
                  variant={status === opt.value ? "secondary" : "ghost"}
                  className="pac-btn-nowrap"
                  onClick={() => onStatusChange(opt.value)}
                >
                  {opt.label}
                </Button>
              ))}
              <Button size="sm" variant="outline" className="pac-btn-nowrap" disabled={loading} onClick={onRefresh}>
                <RefreshCw size={14} />
                刷新
              </Button>
            </div>
          </div>

          {error ? (
            <div className="pac-banner pac-banner--warning" role="alert">
              <div className="pac-banner-copy">
                <AlertTriangle size={16} />
                <span>{error}</span>
              </div>
              <Button size="sm" variant="outline" className="pac-btn-nowrap" onClick={onRefresh}>
                重试
              </Button>
            </div>
          ) : null}

          {loading && !data ? (
            <div className="pac-stack">
              <Skeleton style={{ height: 48 }} />
              <Skeleton style={{ height: 48 }} />
              <Skeleton style={{ height: 48 }} />
            </div>
          ) : items.length === 0 ? (
            <Empty>
              <EmptyHeader>
                <EmptyTitle>暂无匹配的审计记录</EmptyTitle>
                <EmptyDescription>
                  当企微、B 机对外通道、远程 MCP 或网站对话框产生请求后，脱敏审计记录会实时显示在这里。
                </EmptyDescription>
              </EmptyHeader>
            </Empty>
          ) : (
            <>
              <div className="pac-audit-desktop pac-table-wrap">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead className="pac-nowrap">时间</TableHead>
                      <TableHead className="pac-nowrap">渠道</TableHead>
                      <TableHead className="pac-nowrap">脱敏标识</TableHead>
                      <TableHead>问题摘要</TableHead>
                      <TableHead>调用工具</TableHead>
                      <TableHead className="pac-nowrap">结果</TableHead>
                      <TableHead className="pac-nowrap">耗时</TableHead>
                      <TableHead>脱敏回复摘要</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {items.map((item) => {
                      const pill = statusPill(item);
                      return (
                        <TableRow key={item.id}>
                          <TableCell className="pac-mono pac-nowrap">{formatTime(item.created_at)}</TableCell>
                          <TableCell className="pac-nowrap">
                            <div>{item.channel_label}</div>
                            {item.sub_channel && item.sub_channel !== item.channel ? (
                              <span className="pac-subtle-note pac-mono">{item.sub_channel}</span>
                            ) : null}
                          </TableCell>
                          <TableCell className="pac-mono pac-nowrap">{item.actor_masked}</TableCell>
                          <TableCell>
                            <div className="pac-audit-text" title={item.question_summary || ""}>
                              {item.question_summary || "—"}
                            </div>
                          </TableCell>
                          <TableCell>
                            <div className="pac-chip-row">
                              {item.tools_called.map((tool, idx) => (
                                <span key={`${tool}-${idx}`} className="pac-pill pac-mono">
                                  {tool}
                                </span>
                              ))}
                              {item.blocked_tools.map((tool, idx) => (
                                <span key={`blk-${tool}-${idx}`} className="pac-pill pac-pill--danger pac-mono">
                                  禁:{tool}
                                </span>
                              ))}
                              {item.tools_called.length === 0 && item.blocked_tools.length === 0 ? (
                                <span className="pac-subtle-note">无工具调用</span>
                              ) : null}
                            </div>
                          </TableCell>
                          <TableCell className="pac-nowrap">
                            <span className={`pac-pill pac-pill--${pill.tone}`}>{pill.label}</span>
                          </TableCell>
                          <TableCell className="pac-mono pac-nowrap">{item.elapsed_ms} ms</TableCell>
                          <TableCell>
                            <div className="pac-audit-reply" title={item.reply_summary || ""}>
                              {item.reply_summary || "—"}
                            </div>
                          </TableCell>
                        </TableRow>
                      );
                    })}
                  </TableBody>
                </Table>
              </div>

              <div className="pac-audit-mobile">
                {items.map((item) => {
                  const pill = statusPill(item);
                  return (
                    <article key={item.id} className="pac-audit-card">
                      <div className="pac-audit-card-head">
                        <span className="pac-pill">{item.channel_label}</span>
                        <span className={`pac-pill pac-pill--${pill.tone}`}>{pill.label}</span>
                      </div>
                      <div className="pac-audit-card-meta">
                        <span className="pac-mono">{formatTime(item.created_at)}</span>
                        <span className="pac-mono">{item.actor_masked}</span>
                        <span className="pac-mono">{item.elapsed_ms} ms</span>
                      </div>
                      <p className="pac-audit-card-q">问：{item.question_summary || "—"}</p>
                      <p className="pac-audit-card-r">答：{item.reply_summary || "—"}</p>
                      {item.tools_called.length > 0 || item.blocked_tools.length > 0 ? (
                        <div className="pac-chip-row">
                          {item.tools_called.map((tool, idx) => (
                            <span key={`${tool}-${idx}`} className="pac-pill pac-mono">
                              {tool}
                            </span>
                          ))}
                          {item.blocked_tools.map((tool, idx) => (
                            <span key={`blk-${tool}-${idx}`} className="pac-pill pac-pill--danger pac-mono">
                              禁:{tool}
                            </span>
                          ))}
                        </div>
                      ) : null}
                    </article>
                  );
                })}
              </div>
            </>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
