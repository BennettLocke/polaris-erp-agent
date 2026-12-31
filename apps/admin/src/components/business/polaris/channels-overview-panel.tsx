import { useEffect, useState } from "react";
import {
  AlertTriangle,
  ArrowRight,
  Bot,
  MessageSquare,
  Monitor,
  Radio,
  RefreshCw,
  ShieldAlert,
} from "lucide-react";

import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import type { Data as PurchaseData } from "@/PurchasePage";
import type { ChannelStatus, ConsoleChannelItem, ConsoleOverviewData } from "./types";

type Props = {
  overview: ConsoleOverviewData | null;
  loading: boolean;
  error: string;
  onRefresh: () => void;
  onOpenSubTab: (sub: "purchase" | "uv" | "bag-silkscreen" | "qianniu-print" | "devices") => void;
  onOpenControls: () => void;
};

type LiveStationSummary = {
  online: boolean | null;
  version: string;
  lastSeen: string;
  todayTotal: number | null;
  todaySent: number | null;
  ruleSummary: string;
};

function statusLabel(status: ChannelStatus): { text: string; tone: "ok" | "danger" | "warn" | "muted" } {
  switch (status) {
    case "online":
      return { text: "运行中", tone: "ok" };
    case "paused":
      return { text: "已急停", tone: "danger" };
    case "offline":
      return { text: "已离线", tone: "danger" };
    case "heartbeat_timeout":
      return { text: "心跳超时", tone: "warn" };
    case "misconfigured":
      return { text: "配置待补齐", tone: "warn" };
    case "disabled":
      return { text: "未启用", tone: "muted" };
    case "unconfigured":
      return { text: "未配置", tone: "muted" };
    default:
      return { text: "待命", tone: "muted" };
  }
}

function formatHeartbeatTime(iso?: unknown): string {
  const text = String(iso || "").trim();
  if (!text) return "";
  return text.replace("T", " ").slice(5, 19);
}

function formatUnix(sec?: number): string {
  if (!sec) return "暂无心跳";
  return new Date(sec * 1000).toLocaleString("zh-CN", { hour12: false });
}

function channelIcon(key: string) {
  switch (key) {
    case "wecom":
      return <MessageSquare size={15} />;
    case "external_inbound":
      return <Monitor size={15} />;
    case "web_chat":
      return <Bot size={15} />;
    default:
      return <Radio size={15} />;
  }
}

function ChannelCard({
  item,
  station,
  onOpenSubTab,
  onOpenControls,
}: {
  item: ConsoleChannelItem;
  station: LiveStationSummary | null;
  onOpenSubTab: Props["onOpenSubTab"];
  onOpenControls: () => void;
}) {
  const badge = statusLabel(item.status);
  const meta = item.meta || {};

  return (
    <article className="pac-channel-card">
      <div className="pac-channel-head">
        <div className="pac-channel-title-wrap">
          <span className="pac-channel-icon" aria-hidden="true">
            {channelIcon(item.key)}
          </span>
          <div>
            <h3 className="pac-channel-title">{item.name}</h3>
            <p className="pac-channel-policy">
              策略：<span className="pac-mono">{item.policy}</span> · {item.policy_label}
            </p>
          </div>
        </div>
        <span className={`pac-pill pac-pill--${badge.tone}`}>{badge.text}</span>
      </div>

      {item.key === "wecom" ? (
        <div className="pac-kv-list">
          <div className="pac-kv">
            <span className="pac-kv-label">内部群授权</span>
            <span className="pac-kv-value">
              已授权 {Number(meta.authorized_groups || 0)} 群（已登记 {Number(meta.registered_groups || 0)}）
            </span>
          </div>
          <div className="pac-kv">
            <span className="pac-kv-label">内部私聊开关</span>
            <span className="pac-kv-value">{String(meta.dm_mode || "已关闭")}</span>
          </div>
          <div className="pac-kv">
            <span className="pac-kv-label">长连接心跳</span>
            <span className="pac-kv-value">
              {meta.heartbeat_state === "fresh"
                ? `在线${formatHeartbeatTime(meta.heartbeat_updated_at) ? ` · ${formatHeartbeatTime(meta.heartbeat_updated_at)}` : ""}`
                : meta.heartbeat_state === "timeout"
                  ? `心跳超时${formatHeartbeatTime(meta.heartbeat_updated_at) ? ` · ${formatHeartbeatTime(meta.heartbeat_updated_at)}` : ""}`
                  : meta.heartbeat_state === "disconnected"
                    ? `连接断开${formatHeartbeatTime(meta.heartbeat_updated_at) ? ` · ${formatHeartbeatTime(meta.heartbeat_updated_at)}` : ""}`
                    : meta.bot_configured
                      ? "本机环境变量模式"
                      : "未检测到进程心跳"}
            </span>
          </div>
          <div className="pac-kv">
            <span className="pac-kv-label">机器人凭据</span>
            <span className="pac-kv-value">{String(meta.secret_mask || "未配置")}</span>
          </div>
        </div>
      ) : item.key === "external_inbound" ? (
        <div className="pac-kv-list">
          <div className="pac-kv">
            <span className="pac-kv-label">B 机设备心跳</span>
            <span className="pac-kv-value">
              {station?.online === true
                ? `在线 · ${station.lastSeen}`
                : station?.online === false
                  ? `离线 · ${station.lastSeen}`
                  : "等待设备服务回报"}
            </span>
          </div>
          <div className="pac-kv">
            <span className="pac-kv-label">客户端版本 / 规则</span>
            <span className="pac-kv-value">
              {station?.version ? `v${station.version}` : "未上报"}
              {station?.ruleSummary ? ` · ${station.ruleSummary}` : ""}
            </span>
          </div>
          <div className="pac-kv">
            <span className="pac-kv-label">统一入站网关</span>
            <span className="pac-kv-value pac-mono">{String(meta.inbound_endpoint || "/api/channel/inbound")}</span>
          </div>
          <div className="pac-kv">
            <span className="pac-kv-label">网关鉴权凭据</span>
            <span className="pac-kv-value">{String(meta.token_mask || "未配置")}</span>
          </div>
        </div>
      ) : item.key === "web_chat" ? (
        <div className="pac-kv-list">
          <div className="pac-kv">
            <span className="pac-kv-label">对话入口</span>
            <span className="pac-kv-value pac-mono">{String(meta.endpoint || "/api/agent/chat")}</span>
          </div>
          <div className="pac-kv">
            <span className="pac-kv-label">主脑执行引擎</span>
            <span className="pac-kv-value">
              {String(meta.engine || "ChannelAgent")}（{Number(meta.tool_count || 0)} 工具 · {Number(meta.skill_count || 0)} 桥接 Skill）
            </span>
          </div>
          <div className="pac-kv">
            <span className="pac-kv-label">写操作保护</span>
            <span className="pac-kv-value">后台登录鉴权 + 写操作二次确认</span>
          </div>
          <div className="pac-kv">
            <span className="pac-kv-label">运行状态</span>
            <span className="pac-kv-value">{meta.agent_ready ? "主脑已就绪" : "待初始化"}</span>
          </div>
        </div>
      ) : (
        <div className="pac-kv-list">
          <div className="pac-kv">
            <span className="pac-kv-label">MCP 端点路径</span>
            <span className="pac-kv-value pac-mono">{String(meta.endpoint || "/mcp")}</span>
          </div>
          <div className="pac-kv">
            <span className="pac-kv-label">访问密钥（脱敏）</span>
            <span className="pac-kv-value">{String(meta.token_mask || "未配置")}</span>
          </div>
          <div className="pac-kv">
            <span className="pac-kv-label">协议与只读工具</span>
            <span className="pac-kv-value">
              {String(meta.protocol_version || "2025-11-25")} · 暴露 {Number(meta.tool_count || 0)} 项只读工具
            </span>
          </div>
          <div className="pac-kv">
            <span className="pac-kv-label">环境变量开关</span>
            <span className="pac-kv-value">{meta.enabled_env ? "已开启" : "未开启"}</span>
          </div>
        </div>
      )}

      <div className="pac-channel-foot">
        <div className="pac-chip-row">
          {item.key === "wecom" ? (
            <span className="pac-subtle-note">
              热控状态：{item.paused ? "已急停拦截" : "允许自动回复"}
            </span>
          ) : null}
          {item.key === "mcp" && Array.isArray(meta.tools)
            ? (meta.tools as Array<{ name: string }>).map((t) => (
                <span key={t.name} className="pac-pill pac-mono">
                  {t.name}
                </span>
              ))
            : null}
          {item.key === "external_inbound" && station?.todayTotal !== null && station?.todayTotal !== undefined ? (
            <span className="pac-subtle-note">
              今日 B 机通知 {station.todayTotal} 条 · 已送达 {station.todaySent ?? 0} 条
            </span>
          ) : null}
        </div>
        <div className="pac-toolbar-group">
          {item.key === "external_inbound" ? (
            <Button
              size="sm"
              variant="outline"
              className="pac-btn-nowrap"
              onClick={() => onOpenSubTab("devices")}
            >
              设备与规则
              <ArrowRight size={14} />
            </Button>
          ) : null}
          {item.key !== "web_chat" ? (
            <Button
              size="sm"
              variant={item.paused ? "destructive" : "ghost"}
              className="pac-btn-nowrap"
              onClick={onOpenControls}
            >
              {item.paused ? "解除急停" : "急停控制"}
            </Button>
          ) : null}
        </div>
      </div>
    </article>
  );
}

export function ChannelsOverviewPanel({
  overview,
  loading,
  error,
  onRefresh,
  onOpenSubTab,
  onOpenControls,
}: Props) {
  const [station, setStation] = useState<LiveStationSummary | null>(null);

  useEffect(() => {
    let active = true;
    async function loadStation() {
      try {
        const res = await fetch("/api/polaris/purchase", {
          credentials: "same-origin",
          cache: "no-store",
          headers: { "X-Polaris-Admin": "1" },
          signal: AbortSignal.timeout(6000),
        });
        if (!res.ok) return;
        const data = (await res.json().catch(() => null)) as PurchaseData | null;
        if (!active || !data?.device) return;
        const rules = data.device.active_rules || [];
        const enabledRules = rules.filter((r) => r.state === "已开启").length;
        setStation({
          online: data.device.online_status === "online",
          version: data.device.client_version || data.device.version || "",
          lastSeen: formatUnix(data.device.last_seen_at || data.device.at),
          todayTotal: data.today?.total ?? null,
          todaySent: data.today?.sent ?? null,
          ruleSummary: rules.length ? `${enabledRules}/${rules.length} 条规则开启` : "",
        });
      } catch {
        // Optional B-machine sidecar summary; silently stay neutral when unavailable locally
      }
    }
    void loadStation();
    return () => {
      active = false;
    };
  }, [overview?.server_time]);

  const pausedControls = (overview?.controls || []).filter((c) => c.paused);

  return (
    <div className="pac-stack">
      {pausedControls.length > 0 ? (
        <div className="pac-banner pac-banner--danger" role="alert">
          <div className="pac-banner-copy">
            <ShieldAlert size={16} />
            <span>
              <strong>当前有 {pausedControls.length} 个通道处于急停状态：</strong>
              {pausedControls.map((c) => c.label).join("、")}（新请求正被立即拦截）
            </span>
          </div>
          <Button size="sm" variant="outline" className="pac-btn-nowrap" onClick={onOpenControls}>
            前往急停开关管理
          </Button>
        </div>
      ) : null}

      <div className="pac-toolbar">
        <div>
          <p className="pac-subtle-note">
            一脑多口接入总览 · 实时汇总企微、B 机桌面、网站对话框与远程 MCP 通道状态
            {overview?.server_time ? ` · 更新于 ${overview.server_time.slice(11, 19)}` : ""}
          </p>
        </div>
        <Button size="sm" variant="outline" className="pac-btn-nowrap" disabled={loading} onClick={onRefresh}>
          <RefreshCw size={14} />
          刷新状态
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

      {loading && !overview ? (
        <div className="pac-channel-grid">
          <Skeleton style={{ height: 186 }} />
          <Skeleton style={{ height: 186 }} />
          <Skeleton style={{ height: 186 }} />
          <Skeleton style={{ height: 186 }} />
        </div>
      ) : (
        <div className="pac-channel-grid">
          {(overview?.channels || []).map((item) => (
            <ChannelCard
              key={item.key}
              item={item}
              station={item.key === "external_inbound" ? station : null}
              onOpenSubTab={onOpenSubTab}
              onOpenControls={onOpenControls}
            />
          ))}
        </div>
      )}

      <div className="pac-banner">
        <div className="pac-banner-copy">
          <span>
            <strong>自动化任务与设备运维</strong> · 消息队列、定时提醒、千牛清单与 B 机设备规则均完整保留：
          </span>
        </div>
        <div className="pac-toolbar-group">
          <Button size="sm" variant="outline" className="pac-btn-nowrap" onClick={() => onOpenSubTab("purchase")}>
            消息队列
          </Button>
          <Button size="sm" variant="outline" className="pac-btn-nowrap" onClick={() => onOpenSubTab("uv")}>
            UV 定时提醒
          </Button>
          <Button size="sm" variant="outline" className="pac-btn-nowrap" onClick={() => onOpenSubTab("bag-silkscreen")}>
            提袋丝印提醒
          </Button>
          <Button size="sm" variant="outline" className="pac-btn-nowrap" onClick={() => onOpenSubTab("qianniu-print")}>
            千牛清单
          </Button>
          <Button size="sm" variant="outline" className="pac-btn-nowrap" onClick={() => onOpenSubTab("devices")}>
            B 机设备与规则
          </Button>
        </div>
      </div>
    </div>
  );
}
