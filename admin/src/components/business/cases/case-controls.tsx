import { useQuery, useQueryClient } from "@tanstack/react-query";
import { caseApi, type CaseCategory } from "@/api";
import { Button, type ButtonProps } from "@/components/ui/button";
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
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
  return (
    <Select value={value == null ? "" : String(value)} onValueChange={v => onChange(Number(v))} disabled={disabled}>
      <SelectTrigger aria-label={label} className="case-select">
        <SelectValue placeholder={label} />
      </SelectTrigger>
      <SelectContent className="case-options">
        <SelectGroup>
          {categories.filter(c => c.is_active || c.id === value).map(c => (
            <SelectItem key={c.id} value={String(c.id)} disabled={!c.is_active}>
              {c.name}{!c.is_active && "（已停用）"}
            </SelectItem>
          ))}
        </SelectGroup>
      </SelectContent>
    </Select>
  );
}
