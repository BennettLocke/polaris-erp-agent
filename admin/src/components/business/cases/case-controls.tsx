import { useQuery, useQueryClient } from "@tanstack/react-query";
import { caseApi, type CaseCategory } from "@/api";
import { Button, type ButtonProps } from "@/components/ui/button";
import { useState } from "react";
import { Check, ChevronDown, Search } from "lucide-react";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import "./cases.css";

export function useCaseCategories() {
  const client = useQueryClient();
  const query = useQuery({
    queryKey: ["cases", "categories"],
    queryFn: caseApi.categories,
    gcTime: 0,
    staleTime: 0
  });
  return {
    ...query,
    refresh: () => client.invalidateQueries({ queryKey: ["cases"] })
  };
}

export function IconButton({ title, ...props }: ButtonProps & { title: string }) {
  return <Button variant="ghost" size="icon-sm" aria-label={title} title={title} {...props} />;
}

type CategorySelectProps = {
  categories: CaseCategory[];
  label: string;
  value: number | undefined;
  onChange: (id: number) => void;
  disabled?: boolean;
};

export function CategorySelect({ categories, label, value, onChange, disabled }: CategorySelectProps) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const current = categories.find(c => c.id === value);
  const parent = categories.find(c => c.id === current?.parent_id);
  const title = current ? [parent?.name, current.name].filter(Boolean).join(" / ") + (current.is_active ? "" : "（已停用）") : label;
  const words = query.trim().toLowerCase().split(/\s+/);
  const matches = (name: string) => words.every(w => name.toLowerCase().includes(w));
  const groups = categories.filter(c => c.is_active && !c.parent_id).map(root => ({
    root,
    children: categories.filter(c => c.is_active && c.parent_id === root.id && matches(root.name + " " + c.name))
  })).filter(g => g.children.length || matches(g.root.name));
  function choose(id: number) {
    onChange(id);
    setOpen(false);
  }
  return (
    <Popover modal open={open} onOpenChange={next => { setQuery(""); setOpen(next); }}>
      <PopoverTrigger asChild>
        <Button type="button" variant="outline" disabled={disabled} aria-label={label} title={title} className="case-select">
          <span>{title}</span><ChevronDown />
        </Button>
      </PopoverTrigger>
      <PopoverContent className="case-picker" aria-label={label} collisionPadding={10}
        onOpenAutoFocus={event => {
          const panel = event.currentTarget as HTMLElement;
          requestAnimationFrame(() => panel.querySelector('[aria-pressed="true"]')?.scrollIntoView({ block: "nearest" }));
        }}>
        <label className="case-picker-search">
          <Search size={16} />
          <input type="search" aria-label="搜索案例分类" placeholder="搜索大分类或子分类" value={query}
            onChange={e=>setQuery(e.target.value)}
            onKeyDown={e=>{
              if (e.key !== "Enter" || e.nativeEvent.isComposing) return;
              e.preventDefault();
              const results=groups.flatMap(g=>[...(matches(g.root.name)?[g.root]:[]),...g.children]);
              if (query.trim() && results.length===1) choose(results[0].id);
            }} />
        </label>
        <div className="case-picker-list">
          {groups.map(({root,children}) => (
            <section key={root.id} aria-label={root.name}>
              <div className="case-picker-header">
                <strong>{root.name}</strong>
                {matches(root.name) && <button type="button" aria-pressed={value===root.id} onClick={()=>choose(root.id)}>
                  {value===root.id && <Check size={14}/>}选择此大类
                </button>}
              </div>
              {!!children.length && <div className="case-picker-grid">
                {children.map(c=><button type="button" key={c.id} aria-pressed={value===c.id} onClick={()=>choose(c.id)}>
                  {c.name}{value===c.id && <Check size={14}/>}
                </button>)}
              </div>}
            </section>
          ))}
          {!groups.length && <p className="case-muted">没有匹配的分类</p>}
        </div>
      </PopoverContent>
    </Popover>
  );
}
