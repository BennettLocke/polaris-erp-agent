import type { AuthUser } from "@/types";

export function canAdvance(user: Pick<AuthUser, "permissions" | "workorder_scopes">, line: string) {
  return user.permissions.includes("工单推进") && !!user.workorder_scopes?.includes(line);
}

export function rollbackLabel(line: "uv" | "bag", done: boolean) {
  if (done) return "取消完成";
  return line === "uv" ? "取消制作完成" : "";
}

export const bagSteps = ["已下单", "待印刷", "已完成"];

export function bagProgress(status: "waiting" | "printing" | "done" | "canceled") {
  const pending = status === "waiting" || status === "printing";
  return {
    pending,
    step: pending ? 1 : status === "done" ? 2 : -1,
    state: status === "printing" ? "waiting" : status,
    undo: status === "canceled" ? "恢复工单" : rollbackLabel("bag", status === "done"),
  };
}

export function teaRollback(status: string) {
  return status === "done" ? "reopen" : status === "waiting" ? "unqueue" : null;
}

export function initialOrderTab(search: string, permittedTabs: string[][]) {
  const tea = new URLSearchParams(search).get("line") === "tea";
  return tea && permittedTabs.some(([key]) => key === "tea") ? "tea" : permittedTabs[0]?.[0];
}
