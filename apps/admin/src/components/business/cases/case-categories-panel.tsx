import { useState } from "react";
import { Save, X, Pencil, Plus, Trash2 } from "lucide-react";
import { caseApi, type CaseRules, type CaseCategory } from "@/api";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Field, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import "./case-rules.css";
import { IconButton, useCaseCategories } from "./case-controls";
import { message } from "./case-helpers";

type Action = { parent?: number; category?: CaseCategory; deleting?: boolean };

export function CaseCategoriesPanel({ onSaved }: { onSaved: (text: string) => void }) {
  const { data, error, refresh } = useCaseCategories();
  const [action, setAction] = useState<Action | null>(null);
  const [selected, select] = useState(0);
  const [draft, setDraft] = useState<CaseRules>();
  const [busy, setBusy] = useState(false);
  const [issue, setIssue] = useState("");
  if (error) return <div className="form-error">{error.message}</div>;
  if (!data) return <p>正在加载案例分类…</p>;
  if (!data.can_configure) return <p>没有案例分类设置权限。</p>;
  if (!data.rules) return <p>分类规则暂不可用</p>;

  const roots = data.list.filter(c => !c.parent_id);
  const children = (id: number) => data.list.filter(c => c.parent_id === id);
  const root = roots.find(c => c.id === selected) ?? roots[0];
  const rows = root ? children(root.id) : [];
  const rules = draft ?? data.rules;
  const stale = rules.version !== data.rules.version;
  const owners = new Map<string, number>();
  for (const c of rows) for (const word of rules.keys[c.id] ?? []) {
    const key = word.toLowerCase();
    owners.set(key, (owners.get(key) ?? 0) + 1);
  }
  const conflicts = [...owners].filter(([, n]) => n > 1).map(([key]) => key);
  function discard() { setDraft(undefined); setIssue(""); }
  function changeGroup(id: number) {
    if (id === root?.id || (draft && !window.confirm("当前规则未保存，放弃修改并切换分类？"))) return;
    discard(); select(id);
  }
  function edit(c: CaseCategory) {
    return <>
      <IconButton disabled={busy || !!draft} title="编辑分类" onClick={() => setAction({category:c})}><Pencil /></IconButton>
      <IconButton title="删除分类" disabled={busy || !!draft || !!c.count || !!children(c.id).length}
        onClick={() => setAction({category:c,deleting:true})}><Trash2 /></IconButton>
    </>;
  }
  async function save() {
    if (!draft || busy || !root) return;
    setBusy(true); setIssue("");
    try {
      await caseApi.saveRules({
        version: draft.version, parent_id: root.id, default_id: draft.defaults[root.id] || null,
        keys: Object.fromEntries(rows.map(c => [c.id, draft.keys[c.id] ?? []]))
      });
      await refresh(); discard(); onSaved("分类规则已保存");
    } catch (err) { setIssue(message(err)); }
    finally { setBusy(false); }
  }
  return <section className="case-rule-panel">
    <aside>
      <div className="case-bar"><strong>大分类</strong><IconButton title="新增大分类" disabled={!!draft || busy}
        onClick={() => setAction({})}><Plus /></IconButton></div>
      {roots.map(c => <button key={c.id} className="case-root" type="button" disabled={busy}
        aria-pressed={c.id === root?.id} onClick={() => changeGroup(c.id)}>
        <span>{c.name}{!c.is_active && "（停用）"}</span><small>{children(c.id).length}</small>
      </button>)}
    </aside>
    {root ? <div className="case-rule-main">
      <div className="case-bar">
        <div className="case-tools"><strong>{root.name}</strong>{edit(root)}</div>
        <span className="case-muted">规则 V{rules.version} · {rules.updated_at}</span>
      </div>
      <div className="case-bar">
        <label className="case-tools">未匹配关键词时
          <select className="h-9 rounded-md border px-2" disabled={busy} value={rules.defaults[root.id] ?? 0}
            onChange={e => setDraft({...rules, defaults:{...rules.defaults,[root.id]:Number(e.target.value)}})}>
            <option value={0}>等待人工分类</option>
            {rows.filter(c=>c.is_active).map(c=><option key={c.id} value={c.id}>{c.name}</option>)}
          </select>
        </label>
        <Button variant="outline" disabled={!!draft || busy} onClick={()=>setAction({parent:root.id})}><Plus />新增子分类</Button>
      </div>
      <div className="case-rule-line case-rule-header"><span>子分类</span><span>匹配关键词</span><span>案例数</span><span>状态</span><span>操作</span></div>
      {rows.map(c => <div key={c.id} className="case-rule-line">
        <span>{c.name}</span>
        <Terms key={rules.version+":"+c.id} category={c.name} words={rules.keys[c.id]??[]}
          conflicts={conflicts} busy={busy} update={words=>setDraft(prev=>{
            const base=prev??rules;
            return {...base, keys:{...base.keys,[c.id]:words}};
          })}/>
        <span>{c.count}</span><span className={c.effective_active?"":"case-muted"}>{!c.is_active?"停用":root.is_active?"启用":"上级停用"}</span>
        <span>{edit(c)}</span>
      </div>)}
      {!rows.length && <p className="case-muted">暂无子分类</p>}
      <div className="case-rule-bottom">
        {conflicts.length>0 && <p className="form-error">同组关键词重复：{conflicts.join("、")}</p>}
        {issue && <p role="alert" className="form-error">{issue}</p>}
        {stale && <p className="form-error">规则已有新版本，请取消修改后重新编辑。</p>}
        <div className="case-bar">
          <span className="case-muted">{rows.some(c=>rules.keys[c.id]?.some(w=>w.length===1))?"单字关键词容易误匹配，请核对。":""}</span>
          <div className="case-tools">
            <Button variant="outline" disabled={busy || !draft} onClick={discard}>取消</Button>
            <Button disabled={busy || stale || !draft || !!conflicts.length} onClick={save}><Save />保存规则</Button>
          </div>
        </div>
      </div>
    </div> : <p>暂无分类</p>}
    {action && <CategoryDialog {...action} roots={action.category && children(action.category.id).length ? [] : roots}
      close={()=>setAction(null)} saved={()=>{
        setAction(null);onSaved(action.deleting?"案例分类已删除":"案例分类已保存");void refresh();
      }}/>}
  </section>;
}

function Terms({ category, words, conflicts, busy, update }: {
  category:string; words:string[]; conflicts:string[]; busy:boolean; update:(terms:string[])=>void;
}) {
  const [text, setText] = useState("");
  function add(raw:string) {
    const unique = new Map(words.map(w=>[w.toLowerCase(),w]));
    for (const part of raw.split(/[,，、;；\r\n]/)) {
      const w=part.trim();
      if (w && !unique.has(w.toLowerCase())) unique.set(w.toLowerCase(),w);
    }
    if(unique.size!==words.length)update([...unique.values()]);
    setText("");
  }
  return <div className="case-terms">
    {words.map(w=><span key={w} className={conflicts.includes(w.toLowerCase())?"conflict":""}>{w}
      <button type="button" disabled={busy} aria-label={"删除关键词 "+w} title={"删除 "+w}
        onMouseDown={e=>e.preventDefault()} onClick={()=>update(words.filter(v=>v!==w))}><X size={14}/></button></span>)}
    <input value={text} aria-label={category+"关键词"} disabled={busy} placeholder="添加关键词"
      onChange={e=>{setText(e.target.value);update(words);}} onBlur={e=>add(e.target.value)}
      onPaste={e=>{e.preventDefault();add(text+"，"+e.clipboardData.getData("text/plain"));}}
      onKeyDown={e=>{if(e.key==="Enter" && !e.nativeEvent.isComposing){e.preventDefault();add(text);}}}/>
  </div>;
}

function CategoryDialog({ roots, parent, category, deleting, close, saved }: Action & { roots: CaseCategory[]; close: () => void; saved: () => void }) {
  const [parentId, setParent] = useState(category?.parent_id ?? parent ?? 0);
  const [name, setName] = useState(category?.name ?? "");
  const [order, setOrder] = useState(String(category?.sort_order ?? 0));
  const [active, setActive] = useState(category?.is_active ?? true);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  async function submit() {
    setBusy(true);
    try {
      if (deleting && category) await caseApi.deleteCategory(category.id);
      else await caseApi.saveCategory({ parent_id: parentId, name: name.trim(), sort_order: Number(order), is_active: active }, category?.id);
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
              <FieldLabel htmlFor="case-parent">上级分类</FieldLabel>
              <select className="h-9 rounded-md border px-2" id="case-parent" disabled={!roots.length}
                value={parentId} onChange={e => setParent(Number(e.target.value))}>
                <option value={0}>无（一级分类）</option>
                {roots.filter(c => c.id !== category?.id).map(c => <option value={c.id} key={c.id}>{c.name}</option>)}
              </select>
            </Field>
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
