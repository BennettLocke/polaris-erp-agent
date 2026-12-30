import { lazy, Suspense, useCallback, useEffect, useRef, useState } from "react";
import {
  BookOpen,
  Cpu,
  Globe,
  History,
  Link2,
  Lock,
  Monitor,
  Pause,
  Play,
  Radio,
  RefreshCw,
  ScrollText,
  ShieldAlert,
  ShieldCheck,
} from "lucide-react";
import { PurchaseContent } from "./PurchasePage";
import { AuditLogPanel } from "./components/business/polaris/audit-log-panel";
import { BrainCapabilitiesPanel } from "./components/business/polaris/brain-capabilities-panel";
import { ChannelsOverviewPanel } from "./components/business/polaris/channels-overview-panel";
import { ControlsUsagePanel } from "./components/business/polaris/controls-usage-panel";
import {
  fetchConsoleAudit,
  fetchConsoleCapabilities,
  fetchConsoleControls,
  fetchConsoleOverview,
  updateConsoleControl,
  type ConsoleAuditData,
  type ConsoleCapabilitiesData,
  type ConsoleControlItem,
  type ConsoleOverviewData,
  type ConsoleUsageData,
} from "./components/business/polaris/types";
import "./components/business/polaris/polaris-console.css";
import "./polaris.css";
import "./knowledge.css";

type NotifyDevice = import("./PurchasePage").Data["device"] & { station?: string };
type Rule = { station: string; revision: number; minutes: number; paused: number };
type Device = Rule & {
  local_pause: number;
  seen: number;
  applied: number;
  applied_at: number;
  desktop: string;
  version: string;
  waiting: number;
  previews: number;
  revoked: number;
  error: string;
};
type Change = Rule & { stamp: number; actor: number };
type Summary = { devices: Device[]; now: number; history: Change[] };
const when = (v: number) => (v ? new Date(v * 1000).toLocaleString("zh-CN", { hour12: false }) : "尚无记录");
async function api<T>(path: string, body?: object): Promise<T> {
  const res = await fetch("/api/polaris/" + path, {
    method: body ? "POST" : "GET",
    credentials: "same-origin",
    cache: "no-store",
    headers: { "X-Polaris-Admin": "1", "Content-Type": "application/json" },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(9000),
  });
  if (!res.ok)
    throw new Error(
      res.status === 409
        ? "配置已被更改，请重新查看最新版本。"
        : res.status === 403
          ? "仅网站管理员可以管理设备，请重新登录。"
          : "服务暂时不可用，请稍后刷新。"
    );
  return res.json();
}

type Build = { build: string; version: string; sha256: string; size: number };
type Runtime = { station: string; active: string; previous: string; seen: number; busy: string };
type Deployment = {
  job: string;
  station: string;
  actor: number;
  origin: string;
  target: string;
  action: string;
  phase: string;
  reason: string;
  changed: number;
};
type Catalog = { stations: Runtime[]; releases: Build[]; history: Deployment[]; now: number };
const phases: Record<string, string> = {
  queued: "等待设备接收",
  download: "下载并验签",
  verified: "已验签，正在备份和切换",
  backup: "正在备份",
  switching: "正在切换",
  checking: "正在检查服务",
  done: "已完成",
  failed: "未完成",
  reverted: "已自动恢复原版",
};
const reasons: Record<string, string> = {
  network: "下载失败",
  signature: "签名不符",
  integrity: "文件校验失败",
  environment: "依赖不兼容或磁盘空间不足",
  preflight: "运行或数据检查失败",
  busy: "服务忙",
  backup: "备份未通过",
  state: "当前版本已变更",
  health: "启动检查未通过",
  interrupted: "切换意外中断",
  expired: "排队超时",
  cancelled: "管理员取消",
  authorization: "授权确认失败",
};
function Versions({
  station,
  info,
  disabled,
  save,
}: {
  station: string;
  info: Catalog | null;
  disabled: boolean;
  save: (path: string, body: object) => Promise<void>;
}) {
  const [pick, setPick] = useState("");
  const r = info?.stations.find((v) => v.station === station);
  if (!info || !r) return <p>更新服务暂未连接，客服规则可单独管理。</p>;
  const find = (id: string) => info.releases.find((b) => b.build === id);
  const label = (id: string) => (find(id) ? "v" + find(id)?.version : id.slice(0, 10));
  const current = find(r.active);
  const previous = find(r.previous);
  const compare = (a: Build, b: Build) => a.version.localeCompare(b.version, "en", { numeric: true });
  const choices = current
    ? info.releases.filter((b) => compare(b, current) > 0).sort((a, b) => compare(b, a))
    : [];
  const target = choices.find((b) => b.build === pick) ?? choices[0];
  const back = current && previous && compare(previous, current) < 0 ? previous : undefined;
  const jobs = info.history.filter((j) => j.station === station);
  const busy = jobs.find((j) => j.job === r.busy);
  const offline = info.now - r.seen > 45;
  const blocked = disabled || offline || !!r.busy;
  function submit(action: "update" | "rollback", to: Build) {
    if (!r || blocked) return;
    const verb = action === "update" ? "在线更新" : "回退";
    if (
      window.confirm(
        "站点 " +
          station +
          " · " +
          verb +
          "\n" +
          label(r.active) +
          " → v" +
          to.version +
          "（" +
          to.build.slice(0, 10) +
          "）\n将短暂停止接收、备份并检查服务。保留当前数据和规则。确认继续？"
      )
    )
      void save("deploy", { station, action, active: r.active, target: to.build });
  }
  return (
    <section className="pl-versions">
      <div className="pl-line">
        <h3>版本管理</h3>
        <span className={offline || r.busy ? "pl-warn" : "pl-green"} role="status">
          {offline ? "更新服务离线" : r.busy ? phases[busy?.phase || "queued"] : "更新服务在线"}
        </span>
      </div>
      <p>
        运行中 <b>{label(r.active)}</b> · {r.active.slice(0, 10)}　上次连接 {when(r.seen)}
      </p>
      <div className="pl-line">
        {target ? (
          <div className="pl-line">
            <select
              aria-label="选择目标版本"
              value={target.build}
              disabled={blocked}
              onChange={(e) => setPick(e.target.value)}
            >
              {choices.map((c) => (
                <option key={c.build} value={c.build}>
                  v{c.version} · {c.build.slice(0, 10)}
                </option>
              ))}
            </select>
            <button
              type="button"
              className="pl-primary"
              disabled={blocked}
              onClick={() => submit("update", target)}
            >
              在线更新
            </button>
          </div>
        ) : (
          <p>{current ? "已是最新发布版本" : "未找到当前版本的签名包，暂不可切换"}</p>
        )}
        {back && (
          <button
            type="button"
            className="pl-danger"
            disabled={blocked}
            onClick={() => submit("rollback", back)}
          >
            回退到 v{back.version}
          </button>
        )}
        {busy?.phase === "queued" && (
          <button
            type="button"
            disabled={disabled}
            onClick={() => void save("cancel-deploy", { station, job: busy.job })}
          >
            取消排队
          </button>
        )}
      </div>
      <p>设备验签后短暂停机并备份，启动检查失败时自动恢复。回退仅切换程序，保留最新数据。</p>
      {jobs.slice(0, 4).map((j) => (
        <div key={j.job} className="pl-deploy">
          <span>
            {j.action === "rollback" ? "回退" : "更新"}　{label(j.origin)} → {label(j.target)}
          </span>
          <small>
            {when(j.changed)} · 管理员 #{j.actor}
          </small>
          <b>
            {phases[j.phase]}
            {j.reason ? " · " + (reasons[j.reason] || "请检查设备") : ""}
          </b>
        </div>
      ))}
    </section>
  );
}

function DevicePanel({
  device: d,
  history,
  now,
  save,
  active,
  info,
  notify,
}: {
  notify?: NotifyDevice;
  device: Device;
  history: Change[];
  now: number;
  save: (path: string, body: object) => Promise<void>;
  active: boolean;
  info: Catalog | null;
}) {
  const [draft, setDraft] = useState<{ value: string; base: number } | null>(null);
  const minutes = draft?.value ?? String(d.minutes);
  const base = draft?.base ?? d.revision;
  const stale = base !== d.revision;
  const dirty = String(d.minutes) !== minutes;
  const online = d.seen > 0 && now - d.seen <= 45;
  const valid = Number.isInteger(+minutes) && +minutes >= 1 && +minutes <= 120;
  const paused = !!d.paused;
  const version = notify?.client_version || d.version;
  function change(m: number, p: boolean) {
    if (
      !window.confirm(
        "站点 " +
          d.station +
          " · 新问题等待 " +
          m +
          " 分钟，网站" +
          (p ? "暂停" : "允许模拟演练") +
          "。确认发布？"
      )
    )
      return;
    void save("rules", { station: d.station, minutes: m, paused: p, base_revision: d.revision });
  }
  return (
    <article className="pl-card">
      <div className="pl-line">
        <h2>
          <Monitor size={18} />
          站点 {d.station}
        </h2>
        <div className="pl-line">
          <span className={online ? "pl-green" : "pl-warn"}>{online ? "在线" : "离线"}</span>
          <button
            type="button"
            disabled={active}
            className={paused ? "" : "pl-danger"}
            onClick={() => change(d.minutes, !paused)}
          >
            {paused ? <Play size={14} /> : <Pause size={14} />}
            {paused ? "解除网站暂停" : "网站暂停"}
          </button>
        </div>
      </div>
      <div className="pl-grid">
        <div>
          <small>应用版本</small>
          <strong>{version ? "v" + version : "等待首次连接"}</strong>
        </div>
        <div>
          <small>员工桌面</small>
          <strong>
            {!online
              ? "状态未知"
              : d.desktop === "online"
                ? "应用已打开"
                : d.desktop === "locked"
                  ? "已锁屏"
                  : "未打开"}
          </strong>
        </div>
        <div>
          <small>网站规则</small>
          <strong>
            第 {d.revision} 版 · {paused ? "暂停" : "允许"}
          </strong>
        </div>
        <div>
          <small>设备回执</small>
          <strong>
            {d.error ? "应用失败" : d.applied === d.revision ? "已生效" : "待同步"} · 第 {d.applied} 版
          </strong>
        </div>
      </div>
      {!!d.local_pause && (
        <p className="pl-alert">本机已暂停，只能在 B 电脑解除。网站恢复不会解除本机暂停。</p>
      )}
      {!!d.error && (
        <p className="pl-alert">
          {d.error === "invalid"
            ? "规则校验失败，已保留上个可用版本。"
            : "请检查 B 电脑的凭据或本机存储。"}
        </p>
      )}
      <p>
        最近心跳 {when(d.seen)}　·　规则回执 {when(d.applied_at)}
      </p>
      <p>
        模拟会话等待 {d.waiting} 条　·　待确认预览 {d.previews} 条
      </p>
      <div className="pl-divider" />
      <Versions station={d.station} info={info} disabled={active || !online} save={save} />
      <div className="pl-divider" />
      <h3>客服规则</h3>
      <div className="pl-line">
        <label className="pl-inline-field">
          无人接待时等待{" "}
          <input
            aria-label="等待分钟"
            type="number"
            min="1"
            max="120"
            value={minutes}
            onChange={(e) => setDraft({ value: e.target.value, base })}
          />{" "}
          分钟
        </label>
        <button
          type="button"
          className="pl-primary"
          disabled={active || !valid || stale || !dirty}
          onClick={() => change(+minutes, paused)}
        >
          发布规则
        </button>
      </div>
      <p>仅影响新提问。已有倒计时保持原截止时间，员工先答会取消等待。</p>
      {stale && (
        <div className="pl-line pl-alert">
          网站已更新至第 {d.revision} 版（{d.minutes} 分钟）
          <button
            type="button"
            onClick={() => {
              setDraft(null);
            }}
          >
            载入最新版
          </button>
        </div>
      )}
      {!valid && <p className="pl-alert">请输入 1 至 120 的整数。</p>}
      <div className="pl-divider" />
      <h3>
        <History size={16} />
        发布记录
      </h3>
      {history.slice(0, 5).map((h) => (
        <div key={h.revision} className="pl-record">
          <b>第 {h.revision} 版</b>
          <span>
            {h.minutes} 分钟 · {h.paused ? "暂停" : "允许"}
          </span>
          <small>
            {when(h.stamp)} · {h.actor ? "管理员 #" + h.actor : "部署"}
          </small>
          {h.revision !== d.revision && (
            <button
              type="button"
              disabled={active || stale}
              onClick={() => change(h.minutes, !!h.paused)}
            >
              按此版发布
            </button>
          )}
        </div>
      ))}
      <details>
        <summary>设备授权管理</summary>
        <p>吊销后设备将停止接收设置，本机模拟数据保留。</p>
        <button
          type="button"
          className="pl-danger"
          disabled={active}
          onClick={() => {
            if (window.confirm("确认吊销站点 " + d.station + " 的授权？"))
              void save("revoke", { station: d.station });
          }}
        >
          吊销设备
        </button>
      </details>
    </article>
  );
}

const KnowledgePage = lazy(() => import("./KnowledgePage"));

type PrimarySection = "channels" | "brain" | "audit" | "controls";
type ChannelSubTab = "overview" | "purchase" | "uv" | "bag-silkscreen" | "qianniu-print" | "devices";
type BrainSubTab = "capabilities" | "knowledge";

type RouteState = {
  section: PrimarySection;
  channelSub: ChannelSubTab;
  brainSub: BrainSubTab;
  purchaseTab: number;
};

const CHANNEL_SUB_TABS: Array<{ key: ChannelSubTab; hash: string; label: string; purchaseTab?: number }> = [
  { key: "overview", hash: "#channels", label: "接入总览" },
  { key: "purchase", hash: "#purchase", label: "消息队列", purchaseTab: 0 },
  { key: "uv", hash: "#uv", label: "UV 定时提醒", purchaseTab: 5 },
  { key: "bag-silkscreen", hash: "#bag-silkscreen", label: "提袋丝印提醒", purchaseTab: 9 },
  { key: "qianniu-print", hash: "#qianniu-print", label: "千牛清单", purchaseTab: 10 },
  { key: "devices", hash: "#devices", label: "B 机设备与规则", purchaseTab: 6 },
];

const BRAIN_SUB_TABS: Array<{ key: BrainSubTab; hash: string; label: string }> = [
  { key: "capabilities", hash: "#brain", label: "工具与权限矩阵" },
  { key: "knowledge", hash: "#knowledge", label: "知识库" },
];

function parseHashRoute(): RouteState {
  const hash = location.hash || "";
  if (hash === "#purchase") {
    return { section: "channels", channelSub: "purchase", brainSub: "capabilities", purchaseTab: 0 };
  }
  if (hash === "#uv") {
    return { section: "channels", channelSub: "uv", brainSub: "capabilities", purchaseTab: 5 };
  }
  if (hash === "#bag-silkscreen") {
    return { section: "channels", channelSub: "bag-silkscreen", brainSub: "capabilities", purchaseTab: 9 };
  }
  if (hash === "#qianniu-print") {
    return { section: "channels", channelSub: "qianniu-print", brainSub: "capabilities", purchaseTab: 10 };
  }
  if (hash === "#devices") {
    return { section: "channels", channelSub: "devices", brainSub: "capabilities", purchaseTab: 6 };
  }
  if (hash === "#knowledge") {
    return { section: "brain", channelSub: "overview", brainSub: "knowledge", purchaseTab: 0 };
  }
  if (hash === "#brain") {
    return { section: "brain", channelSub: "overview", brainSub: "capabilities", purchaseTab: 0 };
  }
  if (hash === "#audit") {
    return { section: "audit", channelSub: "overview", brainSub: "capabilities", purchaseTab: 0 };
  }
  if (hash === "#controls") {
    return { section: "controls", channelSub: "overview", brainSub: "capabilities", purchaseTab: 0 };
  }
  return { section: "channels", channelSub: "overview", brainSub: "capabilities", purchaseTab: 0 };
}

function hashForRoute(next: RouteState): string {
  if (next.section === "brain") {
    return next.brainSub === "knowledge" ? "#knowledge" : "#brain";
  }
  if (next.section === "audit") return "#audit";
  if (next.section === "controls") return "#controls";
  return CHANNEL_SUB_TABS.find((item) => item.key === next.channelSub)?.hash ?? "#channels";
}

export function PolarisPage({ visible = true }: { visible?: boolean } = {}) {
  const [route, setRoute] = useState<RouteState>(parseHashRoute);
  const [knowledgeMounted, setKnowledgeMounted] = useState(() => parseHashRoute().brainSub === "knowledge");
  const [purchaseMounted, setPurchaseMounted] = useState(() => parseHashRoute().channelSub !== "overview");
  const [busy, setBusy] = useState(false);

  const [overview, setOverview] = useState<ConsoleOverviewData | null>(null);
  const [overviewLoading, setOverviewLoading] = useState(false);
  const [overviewError, setOverviewError] = useState("");

  const [capabilities, setCapabilities] = useState<ConsoleCapabilitiesData | null>(null);
  const [capabilitiesLoading, setCapabilitiesLoading] = useState(false);
  const [capabilitiesError, setCapabilitiesError] = useState("");

  const [auditData, setAuditData] = useState<ConsoleAuditData | null>(null);
  const [auditLoading, setAuditLoading] = useState(false);
  const [auditError, setAuditError] = useState("");
  const [auditChannel, setAuditChannel] = useState("all");
  const [auditStatus, setAuditStatus] = useState("all");

  const [controls, setControls] = useState<ConsoleControlItem[]>([]);
  const [usage, setUsage] = useState<ConsoleUsageData | null>(null);
  const [controlsLoading, setControlsLoading] = useState(false);
  const [controlsSaving, setControlsSaving] = useState(false);
  const [controlsError, setControlsError] = useState("");

  const navigation = useRef<HTMLDivElement>(null);

  const loadOverview = useCallback(async () => {
    setOverviewLoading(true);
    try {
      const data = await fetchConsoleOverview();
      setOverview(data);
      setControls(data.controls);
      setUsage(data.usage);
      setOverviewError("");
    } catch (e) {
      setOverviewError(e instanceof Error ? e.message : "读取总控台总览失败");
    } finally {
      setOverviewLoading(false);
    }
  }, []);

  const loadCapabilities = useCallback(async () => {
    setCapabilitiesLoading(true);
    try {
      const data = await fetchConsoleCapabilities();
      setCapabilities(data);
      setCapabilitiesError("");
    } catch (e) {
      setCapabilitiesError(e instanceof Error ? e.message : "读取大脑能力与权限失败");
    } finally {
      setCapabilitiesLoading(false);
    }
  }, []);

  const loadAudit = useCallback(async (ch: string, st: string) => {
    setAuditLoading(true);
    try {
      const data = await fetchConsoleAudit({ channel: ch, status: st, limit: 60 });
      setAuditData(data);
      setAuditError("");
    } catch (e) {
      setAuditError(e instanceof Error ? e.message : "读取对话审计日志失败");
    } finally {
      setAuditLoading(false);
    }
  }, []);

  const loadControls = useCallback(async () => {
    setControlsLoading(true);
    try {
      const data = await fetchConsoleControls();
      setControls(data.controls);
      setUsage(data.usage);
      setControlsError("");
    } catch (e) {
      setControlsError(e instanceof Error ? e.message : "读取急停状态与用量失败");
    } finally {
      setControlsLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!visible) return;
    void loadOverview();
  }, [visible, loadOverview]);

  useEffect(() => {
    if (!visible) return;
    if (route.section === "brain" && !capabilities && !capabilitiesLoading) {
      void loadCapabilities();
    }
  }, [visible, route.section, capabilities, capabilitiesLoading, loadCapabilities]);

  useEffect(() => {
    if (!visible || route.section !== "audit") return;
    void loadAudit(auditChannel, auditStatus);
  }, [visible, route.section, auditChannel, auditStatus, loadAudit]);

  useEffect(() => {
    if (!visible || route.section !== "controls") return;
    void loadControls();
  }, [visible, route.section, loadControls]);

  const commitRoute = useCallback(
    (next: RouteState) => {
      if (busy) return;
      setRoute(next);
      if (next.section === "brain" && next.brainSub === "knowledge") setKnowledgeMounted(true);
      if (next.section === "channels" && next.channelSub !== "overview") setPurchaseMounted(true);
      window.history.replaceState(
        window.history.state,
        "",
        location.pathname + location.search + hashForRoute(next)
      );
    },
    [busy]
  );

  useEffect(() => {
    function followHash() {
      const next = parseHashRoute();
      if (next.section === "brain" && next.brainSub === "knowledge") setKnowledgeMounted(true);
      if (next.section === "channels" && next.channelSub !== "overview") setPurchaseMounted(true);
      setRoute(next);
    }
    window.addEventListener("hashchange", followHash);
    return () => window.removeEventListener("hashchange", followHash);
  }, []);

  function selectPrimary(section: PrimarySection) {
    commitRoute({
      ...route,
      section,
    });
  }

  function selectChannelSub(sub: ChannelSubTab) {
    const matched = CHANNEL_SUB_TABS.find((item) => item.key === sub);
    commitRoute({
      ...route,
      section: "channels",
      channelSub: sub,
      purchaseTab: matched?.purchaseTab ?? route.purchaseTab,
    });
  }

  function selectBrainSub(sub: BrainSubTab) {
    commitRoute({
      ...route,
      section: "brain",
      brainSub: sub,
    });
  }

  function handlePurchaseView(tabId: number) {
    const matched = CHANNEL_SUB_TABS.find((item) => item.purchaseTab === tabId);
    commitRoute({
      ...route,
      section: "channels",
      channelSub: matched ? matched.key : "purchase",
      purchaseTab: tabId,
    });
  }

  async function handleToggleControl(channel: ConsoleControlItem["channel"], nextPaused: boolean) {
    setControlsSaving(true);
    setControlsError("");
    try {
      const updated = await updateConsoleControl({ channel, paused: nextPaused });
      setControls(updated.controls);
      setUsage(updated.usage);
      void loadOverview();
    } catch (e) {
      setControlsError(e instanceof Error ? e.message : "更新急停状态失败");
    } finally {
      setControlsSaving(false);
    }
  }

  const anyPaused = controls.some((c) => c.paused);
  const showingPurchase = route.section === "channels" && route.channelSub !== "overview";
  const showingKnowledge = route.section === "brain" && route.brainSub === "knowledge";

  const primaryTabs: Array<{ key: PrimarySection; label: string; icon: typeof Radio; dot?: boolean }> = [
    { key: "channels", label: "渠道与终端", icon: Radio },
    { key: "brain", label: "大脑能力与权限", icon: Cpu },
    { key: "audit", label: "对话回放与审计", icon: ScrollText },
    { key: "controls", label: "急停与用量", icon: ShieldAlert, dot: anyPaused },
  ];

  return (
    <div className="pac-shell">
      <div className="pac-nav-bar">
        <div ref={navigation} role="navigation" className="pac-primary-tabs" aria-label="北极星智能体板块">
          {primaryTabs.map((item) => {
            const Icon = item.icon;
            const active = route.section === item.key;
            return (
              <button
                key={item.key}
                type="button"
                className="pac-tab-btn"
                data-state={active ? "active" : "inactive"}
                aria-pressed={active}
                disabled={busy}
                onClick={() => selectPrimary(item.key)}
              >
                <Icon size={15} />
                <span>{item.label}</span>
                {item.dot ? <span className="pac-tab-dot" aria-label="存在急停通道" /> : null}
              </button>
            );
          })}
        </div>
      </div>

      {/* Section 1: 渠道与终端（总览 + 自动化任务） */}
      {route.section === "channels" ? (
        <div className="pac-subnav" role="navigation" aria-label="渠道与终端子页">
          {CHANNEL_SUB_TABS.map((sub) => {
            const active = route.channelSub === sub.key;
            return (
              <button
                key={sub.key}
                type="button"
                className="pac-subtab-btn"
                data-state={active ? "active" : "inactive"}
                aria-pressed={active}
                disabled={busy}
                onClick={() => selectChannelSub(sub.key)}
              >
                {sub.label}
              </button>
            );
          })}
        </div>
      ) : null}

      {route.section === "channels" && route.channelSub === "overview" ? (
        <ChannelsOverviewPanel
          overview={overview}
          loading={overviewLoading}
          error={overviewError}
          onRefresh={() => void loadOverview()}
          onOpenSubTab={(sub) => selectChannelSub(sub)}
          onOpenControls={() => selectPrimary("controls")}
        />
      ) : null}

      {purchaseMounted ? (
        <div hidden={!showingPurchase} className="pl-shell">
          <PurchaseContent
            visible={visible && showingPurchase}
            tab={route.purchaseTab}
            view={handlePurchaseView}
            setBusy={setBusy}
            management={(notify) => <DeviceManagement notify={notify} />}
          />
        </div>
      ) : null}

      {/* Section 2: 大脑能力与权限 */}
      {route.section === "brain" ? (
        <>
          <div className="pac-subnav" role="navigation" aria-label="大脑能力与知识库子页">
            {BRAIN_SUB_TABS.map((sub) => {
              const active = route.brainSub === sub.key;
              return (
                <button
                  key={sub.key}
                  type="button"
                  className="pac-subtab-btn"
                  data-state={active ? "active" : "inactive"}
                  aria-pressed={active}
                  disabled={busy}
                  onClick={() => selectBrainSub(sub.key)}
                >
                  {sub.key === "knowledge" ? <BookOpen size={14} /> : null}
                  {sub.label}
                </button>
              );
            })}
          </div>

          {route.brainSub === "capabilities" ? (
            <BrainCapabilitiesPanel
              data={capabilities}
              loading={capabilitiesLoading}
              error={capabilitiesError}
              onRefresh={() => void loadCapabilities()}
            />
          ) : (
            <div className="pac-boundary-grid">
              <div className="pac-boundary-box">
                <h4>
                  <Lock size={14} />
                  内部资料边界（仅内部通道可读）
                </h4>
                <p>
                  私有 Markdown Wiki（
                  {capabilities?.knowledge_boundaries.internal_wiki_readable
                    ? "已挂载可读"
                    : capabilities?.knowledge_boundaries.internal_wiki_configured
                      ? "已配置路径"
                      : "未挂载"}
                  ）及下方标记为「内部 / 草稿」的卡片，仅对网站主脑与{" "}
                  <span className="pac-mono">
                    {(capabilities?.knowledge_boundaries.internal_policies || ["internal_readonly", "mcp_readonly"]).join(" / ")}
                  </span>{" "}
                  策略开放。
                </p>
              </div>
              <div className="pac-boundary-box">
                <h4>
                  <Globe size={14} />
                  外部公开知识边界（对外客服隔离）
                </h4>
                <p>
                  对外客户与千牛客服策略（
                  <span className="pac-mono">
                    {(capabilities?.knowledge_boundaries.public_only_policies || ["external_customer", "qianniu_cs"]).join(" / ")}
                  </span>
                  ）仅可检索已审核发布的公开知识卡片，物理隔离内部库存、售价、订单与财务信息。
                </p>
              </div>
            </div>
          )}
        </>
      ) : null}

      {knowledgeMounted ? (
        <div hidden={!showingKnowledge} className="pl-knowledge">
          <Suspense fallback={<p className="pl-loading">正在加载知识库…</p>}>
            <KnowledgePage visible={visible && showingKnowledge} />
          </Suspense>
        </div>
      ) : null}

      {/* Section 3: 对话回放与审计 */}
      {route.section === "audit" ? (
        <AuditLogPanel
          data={auditData}
          loading={auditLoading}
          error={auditError}
          channel={auditChannel}
          status={auditStatus}
          onChannelChange={(ch) => setAuditChannel(ch)}
          onStatusChange={(st) => setAuditStatus(st)}
          onRefresh={() => void loadAudit(auditChannel, auditStatus)}
        />
      ) : null}

      {/* Section 4: 急停开关与极简用量看板 */}
      {route.section === "controls" ? (
        <ControlsUsagePanel
          controls={controls}
          usage={usage}
          loading={controlsLoading}
          saving={controlsSaving}
          error={controlsError}
          onToggle={handleToggleControl}
          onRefresh={() => void loadControls()}
        />
      ) : null}
    </div>
  );
}

function DeviceManagement({ notify }: { notify?: NotifyDevice }) {
  const [open, setOpen] = useState(false);
  const [data, setData] = useState<Summary | null>(null);
  const [info, setInfo] = useState<Catalog | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [code, setCode] = useState("");
  const [refresh, setRefresh] = useState(0);
  const [stamp, setStamp] = useState<Record<string, number>>({});
  useEffect(() => {
    if (!open) return;
    let live = true,
      timer = 0;
    async function read() {
      try {
        const s = await api<Summary>("overview");
        if (live) {
          setData(s);
          setError("");
        }
      } catch (e) {
        if (live) setError(e instanceof Error ? e.message : "请求失败");
      }
      if (!live) return;
      try {
        const versions = await api<Catalog>("releases");
        if (live) setInfo(versions);
      } catch {
        if (live) setInfo(null);
      }
      if (live) timer = window.setTimeout(read, 5000);
    }
    void read();
    return () => {
      live = false;
      window.clearTimeout(timer);
    };
  }, [refresh, open]);
  useEffect(() => {
    if (!code) return;
    const t = window.setTimeout(() => setCode(""), 300000);
    return () => window.clearTimeout(t);
  }, [code]);
  async function save(path: string, body: object) {
    setBusy(true);
    try {
      const r = await api<{ code?: string }>(path, body);
      setCode(r.code || "");
      if (path === "rules" && "station" in body) {
        const id = String(body.station);
        setStamp((n) => ({ ...n, [id]: (n[id] || 0) + 1 }));
      }
      setRefresh((n) => n + 1);
    } catch (e) {
      window.alert(e instanceof Error ? e.message : "操作失败");
      setRefresh((n) => n + 1);
    } finally {
      setBusy(false);
    }
  }
  const devices = data?.devices.filter((d) => !d.revoked);
  return (
    <details className="pl-management" open={open} onToggle={(e) => setOpen(e.currentTarget.open)}>
      <summary>
        <ShieldCheck size={16} />
        设备管理
        <span>配对、版本更新、客服规则与授权</span>
      </summary>
      <section className="pl-main">
        <div className="pl-line">
          <button type="button" onClick={() => setRefresh((n) => n + 1)}>
            <RefreshCw size={14} />
            刷新
          </button>
          <button
            type="button"
            className="pl-primary"
            disabled={busy || !!error}
            onClick={() => void save("codes", {})}
          >
            <Link2 size={15} />
            配对设备
          </button>
        </div>
        {code && (
          <div className="pl-card">
            <b>5 分钟内在 B 电脑输入一次性配对码</b>
            <div className="pl-line">
              <code>{code}</code>
              <button type="button" onClick={() => setCode("")}>
                隐藏
              </button>
            </div>
          </div>
        )}
        {error ? (
          <div className="pl-card pl-alert" role="alert">
            {error}
          </div>
        ) : !data ? (
          <p>正在读取设备…</p>
        ) : devices?.length ? (
          devices.map((d) => (
            <DevicePanel
              notify={notify?.station === d.station ? notify : undefined}
              key={d.station + "-" + (stamp[d.station] || 0)}
              device={d}
              info={info}
              active={busy}
              save={save}
              now={data.now}
              history={data.history.filter((h) => h.station === d.station)}
            />
          ))
        ) : (
          <div className="pl-card">尚未连接设备，请先生成配对码。</div>
        )}
      </section>
    </details>
  );
}
