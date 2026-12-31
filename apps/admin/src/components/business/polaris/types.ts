export type ChannelStatus =
  | "online"
  | "paused"
  | "offline"
  | "heartbeat_timeout"
  | "disabled"
  | "unconfigured"
  | "misconfigured"
  | "standby";

export type ConsoleChannelItem = {
  key: "wecom" | "external_inbound" | "web_chat" | "mcp" | string;
  name: string;
  status: ChannelStatus;
  paused: boolean;
  policy: string;
  policy_label: string;
  meta: Record<string, unknown>;
};

export type ConsoleControlItem = {
  channel: "mcp" | "wecom" | "external_inbound";
  label: string;
  description: string;
  policy: string;
  endpoint: string;
  paused: boolean;
  updated_at: string;
  updated_by: string;
  reason: string;
};

export type ConsoleUsageChannel = {
  channel: string;
  label: string;
  total_calls: number;
  denied_or_failed: number;
  blocked_count: number;
  error_count: number;
  avg_elapsed_ms: number;
};

export type ConsoleUsageData = {
  today_date: string;
  summary: {
    total_calls: number;
    denied_or_failed: number;
    blocked_count: number;
    error_count: number;
    avg_elapsed_ms: number;
  };
  by_channel: ConsoleUsageChannel[];
};

export type ConsoleOverviewData = {
  channels: ConsoleChannelItem[];
  controls: ConsoleControlItem[];
  usage: ConsoleUsageData;
  server_time: string;
};

export type ConsoleToolItem = {
  name: string;
  description: string;
  access: "readonly" | "controlled_write";
  module: string;
  scope: "core" | "channel_readonly" | "both";
  restricted_policies: string[];
};

export type ConsoleSkillItem = {
  key: string;
  name: string;
  description: string;
  access: "readonly" | "controlled_write";
  class_name: string;
  module: string;
  aliases: string[];
  enabled: boolean;
};

export type ConsolePolicySummary = {
  key: string;
  label: string;
  scope: string;
  is_customer: boolean;
  allowed_tools: string[];
  allowed_count: number;
  blocked_count: number;
};

export type ConsolePolicyMatrixRow = {
  tool: string;
  description: string;
  access: "readonly" | "controlled_write";
  allowed_by: Record<string, boolean>;
};

export type ConsoleCapabilitiesData = {
  tools: ConsoleToolItem[];
  tool_stats: {
    total: number;
    readonly: number;
    controlled_write: number;
    core_registered: number;
    channel_facade: number;
  };
  skills: ConsoleSkillItem[];
  skill_stats: {
    total: number;
    readonly: number;
    controlled_write: number;
  };
  policy_matrix: {
    policies: ConsolePolicySummary[];
    rows: ConsolePolicyMatrixRow[];
    write_tools_blocked: {
      count: number;
      sample: string[];
      allowed_by: Record<string, boolean>;
    };
  };
  knowledge_boundaries: {
    internal_wiki_configured: boolean;
    internal_wiki_readable: boolean;
    internal_policies: string[];
    public_only_policies: string[];
  };
};

export type ConsoleAuditItem = {
  id: number;
  created_at: string;
  biz_date: string;
  channel: string;
  channel_label: string;
  sub_channel: string;
  policy: string;
  actor_masked: string;
  question_summary: string;
  tools_called: string[];
  blocked_tools: string[];
  denied: boolean;
  status: "ok" | "denied" | "blocked" | "error" | string;
  reason: string;
  elapsed_ms: number;
  reply_summary: string;
};

export type ConsoleAuditData = {
  items: ConsoleAuditItem[];
  total: number;
  limit: number;
};

export type ConsoleControlsResponse = {
  controls: ConsoleControlItem[];
  usage: ConsoleUsageData;
  control?: ConsoleControlItem;
};

async function consoleRequest<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(`/api/agent-console/${path}`, {
    credentials: "same-origin",
    cache: "no-store",
    headers: {
      "Content-Type": "application/json",
      ...(init?.headers || {}),
    },
    signal: AbortSignal.timeout(12000),
    ...init,
  });
  const payload = await res.json().catch(() => null);
  if (!res.ok || !payload || payload.code !== 0) {
    throw new Error(
      payload?.msg ||
        (res.status === 403 ? "仅网站管理员可访问北极星总控台。" : "北极星总控台接口暂不可用，请稍后刷新。")
    );
  }
  return payload.data as T;
}

export function fetchConsoleOverview(): Promise<ConsoleOverviewData> {
  return consoleRequest<ConsoleOverviewData>("overview");
}

export function fetchConsoleCapabilities(): Promise<ConsoleCapabilitiesData> {
  return consoleRequest<ConsoleCapabilitiesData>("capabilities");
}

export function fetchConsoleAudit(params: {
  channel?: string;
  status?: string;
  limit?: number;
}): Promise<ConsoleAuditData> {
  const query = new URLSearchParams();
  if (params.channel && params.channel !== "all") query.set("channel", params.channel);
  if (params.status && params.status !== "all") query.set("status", params.status);
  if (params.limit) query.set("limit", String(params.limit));
  const qs = query.toString();
  return consoleRequest<ConsoleAuditData>(qs ? `audit?${qs}` : "audit");
}

export function fetchConsoleControls(): Promise<ConsoleControlsResponse> {
  return consoleRequest<ConsoleControlsResponse>("controls");
}

export function updateConsoleControl(payload: {
  channel: ConsoleControlItem["channel"];
  paused: boolean;
  reason?: string;
}): Promise<ConsoleControlsResponse> {
  return consoleRequest<ConsoleControlsResponse>("controls", {
    method: "POST",
    body: JSON.stringify(payload),
  });
}
