import { useMemo, useState } from "react";
import { AlertTriangle, Check, ChevronDown, Lock, RefreshCw, Search, ShieldCheck, X } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import type { ConsoleCapabilitiesData } from "./types";

type Props = {
  data: ConsoleCapabilitiesData | null;
  loading: boolean;
  error: string;
  onRefresh: () => void;
};

const compactPolicy: Record<string, string> = {
  internal_readonly: "企微",
  external_admin: "外管",
  external_customer: "对外",
  qianniu_cs: "千牛",
  mcp_readonly: "MCP",
};

const MODULE_LABELS: Record<string, string> = {
  erp_tools: "ERP 核心",
  order_tools: "订单与打印",
  db_tools: "只读库查询",
  script_tools: "外部脚本",
  wiki_tools: "私有 Wiki",
};

export function BrainCapabilitiesPanel({ data, loading, error, onRefresh }: Props) {
  const [toolFilter, setToolFilter] = useState<"all" | "readonly" | "controlled_write">("all");
  const [toolQuery, setToolQuery] = useState("");

  const filteredTools = useMemo(() => {
    const tools = data?.tools || [];
    const q = toolQuery.trim().toLowerCase();
    return tools.filter((tool) => {
      if (toolFilter !== "all" && tool.access !== toolFilter) return false;
      if (!q) return true;
      return (
        tool.name.toLowerCase().includes(q) ||
        tool.description.toLowerCase().includes(q) ||
        tool.module.toLowerCase().includes(q)
      );
    });
  }, [data?.tools, toolFilter, toolQuery]);

  if (loading && !data) {
    return (
      <div className="pac-stack">
        <Skeleton style={{ height: 240 }} />
        <Skeleton style={{ height: 260 }} />
      </div>
    );
  }

  const policies = data?.policy_matrix.policies || [];
  const matrixRows = data?.policy_matrix.rows || [];
  const writeBlocked = data?.policy_matrix.write_tools_blocked;

  return (
    <div className="pac-stack">
      <div className="pac-toolbar">
        <strong>渠道权限矩阵总表（含 {data?.tool_stats.channel_facade ?? 0} 项通道专用查询）</strong>
        <Button
          size="sm"
          variant="outline"
          className="whitespace-nowrap shrink-0"
          disabled={loading}
          onClick={onRefresh}
        >
          <RefreshCw size={14} />
          刷新
        </Button>
      </div>

      {error ? (
        <div className="pac-banner pac-banner--warning" role="alert">
          <div className="pac-banner-copy">
            <AlertTriangle size={16} />
            <span>{error}</span>
          </div>
          <Button size="sm" variant="outline" className="whitespace-nowrap shrink-0" onClick={onRefresh}>
            重试
          </Button>
        </div>
      ) : null}

      <Table className="pac-matrix-table">
        <TableHeader>
          <TableRow>
            <TableHead>工具与权限范围</TableHead>
            {policies.map((p) => (
              <TableHead key={p.key} className="pac-matrix-head">
                <div>{p.label}</div>
                <span className="pac-matrix-head-sub">
                  允许 {p.allowed_count} · 禁止 {p.blocked_count}
                </span>
              </TableHead>
            ))}
          </TableRow>
        </TableHeader>
        <TableBody>
          {matrixRows.map((row) => (
            <TableRow key={row.tool}>
              <TableCell>
                <span className="pac-matrix-tool-name" title={row.description}>
                  {row.tool}
                </span>
              </TableCell>
              {policies.map((p) => {
                const allowed = Boolean(row.allowed_by[p.key]);
                return (
                  <TableCell
                    key={p.key}
                    className="pac-matrix-cell"
                    aria-label={p.label}
                    data-short={compactPolicy[p.key] ?? p.label}
                  >
                    {allowed ? (
                      <span className="pac-pill pac-pill--ok">
                        <Check size={12} />
                        允许
                      </span>
                    ) : (
                      <span className="pac-pill pac-pill--muted">
                        <X size={12} />
                        禁止
                      </span>
                    )}
                  </TableCell>
                );
              })}
            </TableRow>
          ))}
          {writeBlocked ? (
            <TableRow className="pac-matrix-write-row">
              <TableCell>
                <span className="pac-matrix-tool-name">全部受控写操作工具（共 {writeBlocked.count} 项）</span>
                <span className="pac-matrix-tool-desc">
                  如 {writeBlocked.sample.slice(0, 5).join("、")} 等 ERP 写操作，仅限网站主脑确认执行
                </span>
              </TableCell>
              {policies.map((p) => (
                <TableCell
                  key={p.key}
                  className="pac-matrix-cell"
                  aria-label={p.label}
                  data-short={compactPolicy[p.key] ?? p.label}
                >
                  <span className="pac-pill pac-pill--danger">
                    <Lock size={12} />
                    禁止
                  </span>
                </TableCell>
              ))}
            </TableRow>
          ) : null}
        </TableBody>
      </Table>
      <details className="pac-disclosure">
        <summary>
          业务 Skill 清单（{data?.skill_stats.total ?? 0} 项）
          <ChevronDown size={16} />
        </summary>
        <div className="pac-skill-grid">
          {(data?.skills || []).map((skill) => (
            <div key={skill.key} className="pac-skill-card">
              <div className="pac-skill-head">
                <span className="pac-skill-name">{skill.name}</span>
                <span className={`pac-pill ${skill.access === "readonly" ? "pac-pill--ok" : "pac-pill--warn"}`}>
                  {skill.access === "readonly" ? "只读" : "受控写"}
                </span>
              </div>
              <p className="pac-skill-desc">{skill.description}</p>
              <div className="pac-skill-meta">
                <span className="pac-mono">{skill.key}</span>
                {skill.aliases.length > 0 ? <span>别名：{skill.aliases.join(" / ")}</span> : null}
                <span>· {skill.class_name}</span>
              </div>
            </div>
          ))}
        </div>
      </details>
      <details className="pac-disclosure">
        <summary>
          底层注册工具清单（{data?.tool_stats.total ?? 0} 项）
          <ChevronDown size={16} />
        </summary>
        <div className="pac-stack">
          <div className="pac-toolbar">
            <div className="pac-toolbar-group">
              <Button
                size="sm"
                variant={toolFilter === "all" ? "default" : "outline"}
                className="whitespace-nowrap shrink-0"
                onClick={() => setToolFilter("all")}
              >
                全部（{data?.tool_stats.total ?? 0}）
              </Button>
              <Button
                size="sm"
                variant={toolFilter === "readonly" ? "default" : "outline"}
                className="whitespace-nowrap shrink-0"
                onClick={() => setToolFilter("readonly")}
              >
                只读（{data?.tool_stats.readonly ?? 0}）
              </Button>
              <Button
                size="sm"
                variant={toolFilter === "controlled_write" ? "default" : "outline"}
                className="whitespace-nowrap shrink-0"
                onClick={() => setToolFilter("controlled_write")}
              >
                受控写（{data?.tool_stats.controlled_write ?? 0}）
              </Button>
            </div>
            <div className="pac-toolbar-group">
              <Search size={14} aria-hidden="true" />
              <Input
                aria-label="筛选工具名称或用途"
                className="pac-search-input"
                placeholder="搜索工具名或用途…"
                value={toolQuery}
                onChange={(e) => setToolQuery(e.target.value)}
              />
            </div>
          </div>

          <Table className="pac-tool-table">
            <TableHeader>
              <TableRow>
                <TableHead className="pac-nowrap">工具名</TableHead>
                <TableHead className="pac-tool-desc-col">中文用途说明</TableHead>
                <TableHead className="pac-nowrap">读写性质</TableHead>
                <TableHead className="pac-nowrap">模块来源</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {filteredTools.map((tool) => (
                <TableRow key={tool.name}>
                  <TableCell className="pac-mono pac-nowrap">{tool.name}</TableCell>
                  <TableCell className="pac-tool-desc-col">{tool.description || "—"}</TableCell>
                  <TableCell className="pac-nowrap">
                    <span className={`pac-pill ${tool.access === "readonly" ? "pac-pill--ok" : "pac-pill--warn"}`}>
                      {tool.access === "readonly" ? (
                        <>
                          <ShieldCheck size={12} />
                          只读
                        </>
                      ) : (
                        <>
                          <Lock size={12} />
                          受控写
                        </>
                      )}
                    </span>
                  </TableCell>
                  <TableCell className="pac-nowrap">{MODULE_LABELS[tool.module] || tool.module}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      </details>
    </div>
  );
}
