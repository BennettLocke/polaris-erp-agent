import type { AuthUser } from "@/types";

export function canAdvance(user: Pick<AuthUser, "permissions" | "workorder_scopes">, line: string) {
  return user.permissions.includes("工单推进") && !!user.workorder_scopes?.includes(line);
}

export function rollbackLabel(line: "uv" | "bag", done: boolean) {
  if (done) return "取消完成";
  return line === "uv" ? "取消制作完成" : "取消开始";
}

export function teaRollback(status: string) {
  return status === "done" ? "reopen" : status === "waiting" ? "unqueue" : null;
}
