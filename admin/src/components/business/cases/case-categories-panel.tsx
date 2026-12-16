import { useState } from "react";
import { Pencil, Plus, Trash2 } from "lucide-react";
import { caseApi, type CaseCategory } from "@/api";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Field, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { IconButton, useCaseCategories } from "./case-controls";
import { message } from "./case-helpers";

type Action = { category?: CaseCategory; deleting?: boolean };

export function CaseCategoriesPanel({ onSaved }: { onSaved: (text: string) => void }) {
  const { data, error, refresh } = useCaseCategories();
  const [action, setAction] = useState<Action | null>(null);

  if (error) return <div className="form-error">{error.message}</div>;
  if (!data) return <p>正在加载案例分类…</p>;
  if (!data.can_configure) return <p>没有案例分类设置权限。</p>;

  return (
    <section className="case-categories">
      <div className="case-bar">
        <span>共 {data.list.length} 个分类</span>
        <Button onClick={() => setAction({})}><Plus />新增分类</Button>
      </div>
      <Table>
        <TableHeader>
          <TableRow>
            {["分类名称", "排序", "案例数", "状态", "操作"].map(label => <TableHead key={label}>{label}</TableHead>)}
          </TableRow>
        </TableHeader>
        <TableBody>
          {data.list.map(category => (
            <TableRow key={category.id}>
              <TableCell>{category.name}</TableCell>
              <TableCell>{category.sort_order}</TableCell>
              <TableCell>{category.count}</TableCell>
              <TableCell>{category.is_active ? "已启用" : "已停用"}</TableCell>
              <TableCell>
                <IconButton title="编辑分类" onClick={() => setAction({ category })}><Pencil /></IconButton>
                <span title={category.count ? "仅可删除空分类" : undefined}>
                  <IconButton title="删除分类" disabled={category.count !== 0}
                    onClick={() => setAction({ category, deleting: true })}><Trash2 /></IconButton>
                </span>
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
      {action && <CategoryDialog {...action} close={() => setAction(null)} saved={() => {
        setAction(null);
        onSaved(action.deleting ? "案例分类已删除" : "案例分类已保存");
        void refresh();
      }} />}
    </section>
  );
}

function CategoryDialog({ category, deleting, close, saved }: Action & { close: () => void; saved: () => void }) {
  const [name, setName] = useState(category?.name ?? "");
  const [order, setOrder] = useState(String(category?.sort_order ?? 0));
  const [active, setActive] = useState(category?.is_active ?? true);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  async function submit() {
    setBusy(true);
    try {
      if (deleting && category) await caseApi.deleteCategory(category.id);
      else await caseApi.saveCategory({ name: name.trim(), sort_order: Number(order), is_active: active }, category?.id);
      saved();
    } catch (err) {
      setError(message(err));
      setBusy(false);
    }
  }

  return (
    <Dialog open onOpenChange={open => { if (!open && !busy) close(); }}>
      <DialogContent showCloseButton={!busy}>
        <DialogHeader>
          <DialogTitle>{deleting ? "删除" : category ? "编辑" : "新增"}案例分类</DialogTitle>
          <DialogDescription>{deleting ? "确定删除「" + name + "」？删除后无法恢复。" : "案例图库"}</DialogDescription>
        </DialogHeader>
        {!deleting && (
          <FieldGroup>
            <Field>
              <FieldLabel htmlFor="case-name">分类名称</FieldLabel>
              <Input id="case-name" maxLength={60} value={name} disabled={busy} onChange={e => setName(e.target.value)} />
            </Field>
            <Field>
              <FieldLabel htmlFor="case-order">排序</FieldLabel>
              <Input id="case-order" type="number" value={order} disabled={busy} onChange={e => setOrder(e.target.value)} />
            </Field>
            <Field orientation="horizontal">
              <Switch id="case-active" checked={active} disabled={busy} onCheckedChange={setActive} />
              <FieldLabel htmlFor="case-active">启用分类</FieldLabel>
            </Field>
          </FieldGroup>
        )}
        {error && <div role="alert" className="form-error">{error}</div>}
        <DialogFooter>
          <Button variant="outline" onClick={close} disabled={busy}>取消</Button>
          <Button disabled={busy || (!deleting && (!name.trim() || !order || !Number.isSafeInteger(Number(order))))}
            variant={deleting ? "destructive" : "default"} onClick={submit}>
            {deleting ? "确认删除" : "保存"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
