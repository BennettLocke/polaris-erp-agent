import { useState } from "react";
import { AlertTriangle, RefreshCw, ShieldAlert, ShieldCheck } from "lucide-react";

import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { Switch } from "@/components/ui/switch";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import type { ConsoleControlItem, ConsoleUsageData } from "./types";

type Props = {
  controls: ConsoleControlItem[];
  usage: ConsoleUsageData | null;
  loading: boolean;
  saving: boolean;
  error: string;
  onToggle: (channel: ConsoleControlItem["channel"], nextPaused: boolean) => Promise<void>;
  onRefresh: () => void;
};

type PendingAction = {
  item: ConsoleControlItem;
  nextPaused: boolean;
} | null;

function formatUpdatedAt(iso: string): string {
  if (!iso) return "尚未修改（默认放行）";
  return iso.replace("T", " ").slice(0, 19);
}

export function ControlsUsagePanel({
  controls,
  usage,
  loading,
  saving,
  error,
  onToggle,
  onRefresh,
}: Props) {
  const [pending, setPending] = useState<PendingAction>(null);

  async function confirmToggle() {
    if (!pending) return;
    const target = pending;
    setPending(null);
    await onToggle(target.item.channel, target.nextPaused);
  }

  return (
    <div className="pac-stack">
      <div className="pac-toolbar">
        <p className="pac-subtle-note">
          单渠道热控急停开关已持久化落盘，切换后立即拦截或恢复对应渠道请求，服务重启不丢失。
        </p>
        <Button size="sm" variant="outline" className="pac-btn-nowrap" disabled={loading || saving} onClick={onRefresh}>
          <RefreshCw size={14} />
          刷新状态与用量
        </Button>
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

      {/* Kill Switches */}
      <Card>
        <CardHeader>
          <CardTitle>单渠道急停开关</CardTitle>
          <CardDescription>
            点击开关或操作按钮将弹出二次确认，防止误触。急停期间对应渠道请求会立即被拦截并计入审计与用量看板。
          </CardDescription>
        </CardHeader>
        <CardContent>
          {loading && controls.length === 0 ? (
            <div className="pac-stack">
              <Skeleton style={{ height: 76 }} />
              <Skeleton style={{ height: 76 }} />
              <Skeleton style={{ height: 76 }} />
            </div>
          ) : (
            <div className="pac-control-list">
              {controls.map((item) => (
                <div
                  key={item.channel}
                  className={`pac-control-row ${item.paused ? "pac-control-row--paused" : ""}`}
                >
                  <div className="pac-control-info">
                    <div className="pac-control-title-line">
                      <h3 className="pac-control-title">{item.label}</h3>
                      {item.paused ? (
                        <span className="pac-pill pac-pill--danger">
                          <ShieldAlert size={12} />
                          已急停拦截
                        </span>
                      ) : (
                        <span className="pac-pill pac-pill--ok">
                          <ShieldCheck size={12} />
                          正常运行中
                        </span>
                      )}
                      <span className="pac-pill pac-mono">{item.endpoint}</span>
                    </div>
                    <p className="pac-control-desc">{item.description}</p>
                    <p className="pac-control-meta">
                      最近变更：{formatUpdatedAt(item.updated_at)}
                      {item.updated_by ? ` · 操作人：${item.updated_by}` : ""}
                    </p>
                  </div>
                  <div className="pac-control-actions">
                    <Switch
                      aria-label={`${item.label}运行开关`}
                      checked={!item.paused}
                      disabled={saving}
                      onCheckedChange={(checked) => setPending({ item, nextPaused: !checked })}
                    />
                    <Button
                      size="sm"
                      variant={item.paused ? "default" : "destructive"}
                      className="pac-btn-nowrap"
                      disabled={saving}
                      onClick={() => setPending({ item, nextPaused: !item.paused })}
                    >
                      {item.paused ? "恢复通道" : "紧急暂停"}
                    </Button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </CardContent>
      </Card>

      {/* Minimalist Real Usage Dashboard */}
      <Card>
        <CardHeader>
          <CardTitle>今日极简用量看板（{usage?.today_date || "今日"}）</CardTitle>
          <CardDescription>
            100% 来自结构化审计日志的今日真实统计数据（按北京时间自然日汇总）。
          </CardDescription>
        </CardHeader>
        <CardContent className="pac-stack">
          <div className="pac-kpi-grid">
            <div className="pac-kpi-card">
              <span className="pac-kpi-label">今日调用总次数</span>
              <strong className="pac-kpi-value">{usage?.summary.total_calls ?? 0}</strong>
              <span className="pac-kpi-sub">跨全部接入渠道累计</span>
            </div>
            <div className="pac-kpi-card">
              <span className="pac-kpi-label">拦截 / 失败次数</span>
              <strong className="pac-kpi-value">{usage?.summary.denied_or_failed ?? 0}</strong>
              <span className="pac-kpi-sub">
                含急停拦截 {usage?.summary.blocked_count ?? 0} 次 · 异常 {usage?.summary.error_count ?? 0} 次
              </span>
            </div>
            <div className="pac-kpi-card">
              <span className="pac-kpi-label">平均响应耗时</span>
              <strong className="pac-kpi-value">{usage?.summary.avg_elapsed_ms ?? 0} ms</strong>
              <span className="pac-kpi-sub">今日全渠道加权平均</span>
            </div>
          </div>

          <div className="pac-table-wrap">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead className="pac-nowrap">渠道</TableHead>
                  <TableHead className="pac-nowrap">今日调用</TableHead>
                  <TableHead className="pac-nowrap">拦截 / 失败</TableHead>
                  <TableHead className="pac-nowrap">急停拦截</TableHead>
                  <TableHead className="pac-nowrap">平均响应耗时</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {(usage?.by_channel || []).map((row) => (
                  <TableRow key={row.channel}>
                    <TableCell className="pac-nowrap">{row.label}</TableCell>
                    <TableCell className="pac-mono pac-nowrap">{row.total_calls}</TableCell>
                    <TableCell className="pac-mono pac-nowrap">{row.denied_or_failed}</TableCell>
                    <TableCell className="pac-mono pac-nowrap">{row.blocked_count}</TableCell>
                    <TableCell className="pac-mono pac-nowrap">{row.avg_elapsed_ms} ms</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
        </CardContent>
      </Card>

      {/* Secondary Confirmation Dialog */}
      <AlertDialog open={Boolean(pending)} onOpenChange={(open) => !open && setPending(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {pending?.nextPaused
                ? `确认紧急暂停「${pending.item.label}」？`
                : `确认恢复「${pending?.item.label}」？`}
            </AlertDialogTitle>
            <AlertDialogDescription>
              {pending?.nextPaused
                ? `暂停后将立即持久化生效并拦截「${pending.item.label}」（${pending.item.endpoint}）的所有新请求，直至您手动恢复。`
                : `恢复后「${pending?.item.label}」（${pending?.item.endpoint}）将立即重新按既定只读策略放行请求。`}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel className="pac-btn-nowrap">取消</AlertDialogCancel>
            <AlertDialogAction className="pac-btn-nowrap" onClick={() => void confirmToggle()}>
              {pending?.nextPaused ? "确认紧急暂停" : "确认恢复通道"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
