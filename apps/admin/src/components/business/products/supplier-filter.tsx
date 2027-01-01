import { useState } from "react";
import { ChevronDown, Factory } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import type { SupplierCount } from "@/types";

export type SupplierChoice = { id: number; name: string } | null;

export function SupplierFilter({ counts, value, onChange }: {
  counts: SupplierCount[];
  value: SupplierChoice;
  onChange: (choice: SupplierChoice) => void;
}) {
  const [open, setOpen] = useState(false);
  const [keyword, setKeyword] = useState("");
  const all = counts.reduce((sum, row) => sum + row.total, 0);
  const unset = counts.find(row => row.id === null)?.total ?? 0;
  const suppliers = counts.flatMap(row => row.id === null ? [] : [{
    id: row.id, name: row.name || `厂家 #${row.id}`, total: row.total
  }]);
  if (value?.id && !suppliers.some(row => row.id === value.id)) {
    suppliers.unshift({ ...value, total: 0 });
  }
  const matches = suppliers.filter(row => row.name.toLowerCase().includes(keyword.trim().toLowerCase()));
  const selected = suppliers.find(row => row.id === value?.id);
  function toggle(next: boolean) {
    setOpen(next);
    if (!next) setKeyword("");
  }
  function option(choice: SupplierChoice, total: number) {
    const name = choice?.name ?? "全部厂家";
    return (
      <Button key={choice?.id ?? "all"} size="sm" type="button" title={name}
        className="supplier-option whitespace-nowrap shrink-0"
        variant={choice?.id === value?.id ? "default" : "ghost"}
        aria-pressed={choice?.id === value?.id}
        onClick={() => { toggle(false); onChange(choice); }}>
        <span>{name}</span> ({total})
      </Button>
    );
  }
  return (
    <Popover open={open} onOpenChange={toggle}>
      <PopoverTrigger asChild>
        <Button type="button" size="sm" variant={value ? "default" : "outline"}
          className="supplier-trigger whitespace-nowrap shrink-0" aria-label="厂家 / 供货商">
          <Factory /><span>{selected?.name ?? value?.name ?? "全部厂家"}</span>
          ({selected?.total ?? (value ? unset : all)}) <ChevronDown />
        </Button>
      </PopoverTrigger>
      <PopoverContent align="start" aria-label="厂家筛选" className="supplier-picker">
        <Input placeholder="搜索厂家" value={keyword} onChange={event => setKeyword(event.target.value)} />
        {option(null, all)}
        {option({ id: 0, name: "未设厂家" }, unset)}
        {matches.map(row => option({ id: row.id, name: row.name }, row.total))}
        {!matches.length && keyword && <span className="products-filter-label">没有匹配的厂家</span>}
      </PopoverContent>
    </Popover>
  );
}
