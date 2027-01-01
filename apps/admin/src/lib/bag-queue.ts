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
