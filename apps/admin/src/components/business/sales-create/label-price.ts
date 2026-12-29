import type { SalesFormLine } from "./types";

export function validLabelPrice(value: string) {
  return /^\d+(\.\d{1,2})?$/.test(value) && Number(value) > 0 && Number(value) < 1e10;
}

export function labelPrice(choice: "tier" | {manual: string} | undefined, history: number | null | undefined, tier: number) {
  if (typeof choice === "object") return {source: "manual", value: choice.manual};
  if (!choice && history) return {source: "history", value: history.toFixed(2)};
  return {source: "tier", value: tier.toFixed(2)};
}

export function editLabelPrice(line: SalesFormLine, price: number): SalesFormLine {
  if (line.making?.project_code !== "label_print") return line;
  return {...line, price, making: {...line.making, unit_price: price},
    making_total: validLabelPrice(String(price)) ? Math.round(price * 100) * line.buy_number / 100 : 0};
}
