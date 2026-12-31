import { useEffect, useState } from "react";
import { AlertTriangle, Bot, MessageSquare, Monitor, Radio, RefreshCw } from "lucide-react";

import { ChannelSwitch } from "./controls-usage-panel";
import { Card } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import type { Data as PurchaseData } from "@/PurchasePage";
import type { ChannelStatus, ConsoleChannelItem, ConsoleOverviewData } from "./types";

type Props = {
  overview: ConsoleOverviewData | null;
  loading: boolean;
  error: string;
  onRefresh: () => void;
  navigate: (hash: string) => void;
};

type LiveStationSummary = {
  online: boolean | null;
  version: string;
  lastSeen: string;
  ruleSummary: string;
  data: PurchaseData;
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
  navigate,
  station,
  overview,
}: {
  item: ConsoleChannelItem;
  navigate: Props["navigate"];
  station: LiveStationSummary | null;
  overview: ConsoleOverviewData;
}) {
  const control = overview.controls.find((c) => c.channel === item.key);
  const name = item.key === "external_inbound" ? "智能体客户端" : item.key === "mcp" ? "远程 MCP 通道" : item.name;
  const badge = statusLabel(item.status);
  const meta = item.meta || {};

  return (
    <Card className="pac-channel-card">
      <div className="pac-channel-head">
        <div className="pac-channel-title-wrap">
          <span className="pac-channel-icon" aria-hidden="true">
            {channelIcon(item.key)}
          </span>
          <div>
            <h3 className="pac-channel-title">{name}</h3>
          </div>
        </div>
        {control && <ChannelSwitch name={name} control={control} />}
      </div>
      <div className="pac-toolbar-group">
        <span className={`pac-pill pac-pill--${badge.tone}`}>{badge.text}</span>
        <span className="pac-subtle-note">
          {item.key === "web_chat" ? "多轮对话 · 写入需确认" : item.policy_label}
        </span>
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
            <span className="pac-kv-label">客户端心跳</span>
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
            <span className="pac-kv-label">通知队列状态</span>
            <span className="pac-kv-value">{station
              ? `${station.data.paused ? "已暂停" : "运行中"} · 今日 ${station.data.today.total}（已送达 ${station.data.today.sent}）`
              : "等待上报"}</span>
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
              {String(meta.engine || "ChannelAgent")} · {Number(meta.tool_count || 0)} 工具 ·{" "}
              {Number(meta.skill_count || 0)} Skill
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
            <span className="pac-kv-label">协议与工具</span>
            <span className="pac-kv-value">
              {String(meta.protocol_version || "2025-11-25")} · {Number(meta.tool_count || 0)} 项只读
            </span>
          </div>
          <div className="pac-kv">
            <span className="pac-kv-label">环境变量开关</span>
            <span className="pac-kv-value">{meta.enabled_env ? "已开启" : "未开启"}</span>
          </div>
        </div>
      )}
      {item.key === "external_inbound" && <ClientLinks station={station} navigate={navigate} />}
    </Card>
  );
}

function ClientLinks({ station, navigate }: { station: LiveStationSummary | null; navigate: Props["navigate"] }) {
  const data = station?.data;
  const print = data?.qianniuPrintReminder;
  const status = (enabled?: boolean) => enabled === undefined ? "未上报" : enabled ? "已开" : "已关";
  const links = [
    ["#uv", "定时提醒（UV + 提袋丝印）", `UV ${status(data?.workReminder?.config.enabled)} · 提袋丝印 ${status(data?.bagReminder?.config.enabled)}`],
    ["#purchase", "消息队列", data && `今日 ${data.today.total} 条 · ${data.today.failed + data.today.review} 条异常`],
    ["#qianniu-print", "千牛清单", print && `定时${status(print.config.enabled)} · ${!print.snapshot ? "暂无快照" : print.is_stale ? "快照过期" : print.warning ? "快照异常" : "快照正常"}`],
    ["#devices", "设备与规则", `配对 / 升级 · ${data?.device.active_rules?.length ?? "—"} 条规则`],
  ] as const;
  return <>
    <div className="pac-client-links">
      {links.map(([hash, title, detail]) => (
        <button type="button" key={hash} onClick={() => navigate(hash)}>
          <b>{title}</b><span>{detail || "等待上报"}</span>
        </button>
      ))}
    </div>
    <Button className="whitespace-nowrap shrink-0" size="sm" onClick={() => navigate("#uv")}>
      进入智能体客户端配置 →
    </Button>
  </>;
}

const shortLabels: Record<string, string> = {
  wecom: "企微",
  external_inbound: "智能体客户端",
  web_chat: "网站",
  mcp: "MCP",
};

export function ChannelsOverviewPanel({ overview, loading, error, onRefresh, navigate }: Props) {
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
        if (!res.ok) throw Error();
        const data = (await res.json().catch(() => null)) as PurchaseData | null;
        if (!active || !data?.device) return;
        const rules = data.device.active_rules || [];
        const enabledRules = rules.filter((r) => r.state === "已开启").length;
        setStation({
          data,
          online: data.device.online_status === "online",
          version: data.device.client_version || data.device.version || "",
          lastSeen: formatUnix(data.device.last_seen_at || data.device.at),
          ruleSummary: rules.length ? `${enabledRules}/${rules.length} 条规则开启` : "",
        });
      } catch {
        if (active) setStation(null);
      }
    }
    void loadStation();
    const timer = window.setInterval(loadStation, 8000);
    return () => {
      clearInterval(timer);
      active = false;
    };
  }, [overview?.server_time]);

  const usage = overview?.usage;
  return (
    <div className="pac-stack">
      <div className="pac-toolbar pac-usage">
        {usage && (
          <>
            <div className="pac-toolbar-group">
              <span>
                今日调用 <b>{usage.summary.total_calls}</b>
              </span>
              <span>
                拦截与急停 <b>{usage.summary.denied_or_failed - usage.summary.error_count}</b>
              </span>
              <span>
                平均 <b>{usage.summary.avg_elapsed_ms}</b> ms
              </span>
            </div>
            <div className="pac-toolbar-group">
              {usage.by_channel.map((row) => (
                <span key={row.channel}>
                  {shortLabels[row.channel]} <b>{row.total_calls}</b>
                </span>
              ))}
            </div>
          </>
        )}
        <Button
          size="icon-sm"
          variant="ghost"
          className="whitespace-nowrap shrink-0"
          disabled={loading}
          onClick={onRefresh}
          aria-label="刷新状态"
        >
          <RefreshCw size={15} />
        </Button>
      </div>
      {error && (
        <div role="alert" className="pac-banner pac-banner--warning">
          <AlertTriangle size={16} />
          {error}
        </div>
      )}
      <div className="pac-channel-grid">
        {loading && !overview && Array.from({ length: 4 }, (_, i) => <Skeleton key={i} style={{ height: 186 }} />)}
        {overview?.channels.map((item) => (
          <ChannelCard navigate={navigate} key={item.key} item={item} overview={overview} station={station} />
        ))}
      </div>
    </div>
  );
}
