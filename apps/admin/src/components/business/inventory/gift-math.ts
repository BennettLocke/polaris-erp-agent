export const validQty = (value: string) => /^[1-9]\d{0,8}$/.test(value);
export const validCost = (value: string) => /^\d{1,8}(\.\d{1,4})?$/.test(value) && Number(value) > 0;

export function unpack(cases: string, pack: string) {
  return validQty(cases) && Number(pack) > 0 ? String(Number(cases) * Number(pack)) : "";
}

// Use integer ten-thousandths to match the server's per-line ROUND_HALF_UP.
export function subtotal(quantity: string, cost: string) {
  if (!validQty(quantity) || !validCost(cost)) return 0;
  const [whole, fraction = ""] = cost.split(".");
  return Number((BigInt(whole + fraction.padEnd(4, "0")) * BigInt(quantity) + 50n) / 100n);
}

// Receipt snapshots store the style and color separately. Keep the first-seen order.
export function receiptSummary(items: readonly { title: string; color: string }[]) {
  const styles = new Map<string, Set<string>>();
  for (const { title, color } of items) {
    const colors = styles.get(title) ?? new Set<string>();
    if (color) colors.add(color);
    styles.set(title, colors);
  }
  const groups = [...styles].slice(0, 2).map(([title, colors]) => {
    if (!colors.size) return title;
    return items.length <= 2 ? title + " " + [...colors].join("、") : title + "（" + colors.size + "色）";
  });
  return groups.join("、") + (styles.size > groups.length ? "等" : "");
}
