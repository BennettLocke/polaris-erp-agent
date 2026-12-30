import { useMemo, useState } from "react";
import { AlertTriangle, Check, Lock, RefreshCw, Search, ShieldCheck, X } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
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

const MODULE_LABELS: Record<string, string> = {
  erp_tools: "ERP 核心",
  order_tools: "订单与打印",
  db_tools: "只读库查询",
  script_tools: "外部脚本",
  config_tools: "规则配置",
  wiki_tools: "私有 Wiki",
  channel_policy: "受限通道封装",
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
        <p className="pac-subtle-note">
          以下工具清单、业务 Skill 与渠道权限策略均由后端运行时动态读取，与实际执行层 100% 同步。
        </p>
        <Button size="sm" variant="outline" className="pac-btn-nowrap" disabled={loading} onClick={onRefresh}>
          <RefreshCw size={14} />
          刷新能力清单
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

      {/* 1. Channel Policy Matrix */}
      <Card>
        <CardHeader>
          <CardTitle>渠道权限矩阵（双层物理白名单）</CardTitle>
          <CardDescription>
            动态读取 <span className="pac-mono">src/core/channel_policy.py</span>：Layer-1 工具 Schema 暴露与 Layer-2 ToolCaller 执行门禁保持一致，全部写操作在受限通道物理禁止。
          </CardDescription>
        </CardHeader>
        <CardContent>
          <div className="pac-table-wrap">
            <Table className="pac-matrix-table">
              <TableHeader>
                <TableRow>
                  <TableHead>工具与权限范围</TableHead>
                  {policies.map((p) => (
                    <TableHead key={p.key} className="pac-matrix-head">
                      <div>{p.label}</div>
                      <span className="pac-matrix-head-sub pac-mono">{p.key}</span>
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
                      <span className="pac-matrix-tool-name">{row.tool}</span>
                      <span className="pac-matrix-tool-desc">{row.description}</span>
                    </TableCell>
                    {policies.map((p) => {
                      const allowed = Boolean(row.allowed_by[p.key]);
                      return (
                        <TableCell key={p.key} className="pac-matrix-cell">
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
                      <span className="pac-matrix-tool-name">
                        全部受控写操作工具（共 {writeBlocked.count} 项）
                      </span>
                      <span className="pac-matrix-tool-desc">
                        如 {writeBlocked.sample.slice(0, 5).join("、")} 等 ERP 写操作，仅限网站主脑确认执行
                      </span>
                    </TableCell>
                    {policies.map((p) => (
                      <TableCell key={p.key} className="pac-matrix-cell">
                        <span className="pac-pill pac-pill--danger">
                          <Lock size={12} />
                          物理禁止
                        </span>
                      </TableCell>
                    ))}
                  </TableRow>
                ) : null}
              </TableBody>
            </Table>
          </div>
        </CardContent>
      </Card>

      {/* 2. Upper-level Business Skills */}
      <Card>
        <CardHeader>
          <CardTitle>上层业务 Skill 清单（{data?.skill_stats.total ?? 0} 项）</CardTitle>
          <CardDescription>
            动态自检 <span className="pac-mono">SkillEngine</span> 当前注册的业务工作流（只读 {data?.skill_stats.readonly ?? 0} 项 · 受控写 {data?.skill_stats.controlled_write ?? 0} 项）。
          </CardDescription>
        </CardHeader>
        <CardContent>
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
        </CardContent>
      </Card>

      {/* 3. Underlying Registered Tools */}
      <Card>
        <CardHeader>
          <CardTitle>底层工具清单（{data?.tool_stats.total ?? 0} 项）</CardTitle>
          <CardDescription>
            动态读取 <span className="pac-mono">ToolRegistry</span>（{data?.tool_stats.core_registered ?? 0} 项）与受限通道封装工具（{data?.tool_stats.channel_facade ?? 0} 项）：只读 {data?.tool_stats.readonly ?? 0} 项、受控写 {data?.tool_stats.controlled_write ?? 0} 项。
          </CardDescription>
        </CardHeader>
        <CardContent className="pac-stack">
          <div className="pac-toolbar">
            <div className="pac-toolbar-group">
              <Button
                size="sm"
                variant={toolFilter === "all" ? "default" : "outline"}
                className="pac-btn-nowrap"
                onClick={() => setToolFilter("all")}
              >
                全部（{data?.tool_stats.total ?? 0}）
              </Button>
              <Button
                size="sm"
                variant={toolFilter === "readonly" ? "default" : "outline"}
                className="pac-btn-nowrap"
                onClick={() => setToolFilter("readonly")}
              >
                只读（{data?.tool_stats.readonly ?? 0}）
              </Button>
              <Button
                size="sm"
                variant={toolFilter === "controlled_write" ? "default" : "outline"}
                className="pac-btn-nowrap"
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

          <div className="pac-table-wrap">
            <Table>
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
        </CardContent>
      </Card>
    </div>
  );
}
