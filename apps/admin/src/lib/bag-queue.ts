export function matches(
  card: { listed: boolean; categories: number[]; status: string | null; current_id: number | null },
  tab: string,
  includeOffline: boolean,
  category: number,
) {
  if ((!includeOffline && !card.listed) || (category && !card.categories.includes(category))) return false;
  if (tab === "new") return card.current_id == null && !["pending", "tagged"].includes(card.status || "");
  return tab === "all" || tab === card.status;
}

export function pictureLabel(kind?: string) {
  switch (kind) {
    case "main": return "商品主图";
    case "sku": return "规格图";
    case "detail": return "详情图";
    default: return "商品图片";
  }
}
