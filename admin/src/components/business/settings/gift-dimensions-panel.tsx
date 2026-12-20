import { useEffect, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { ChevronLeft, ChevronRight, RotateCcw, Save, Search, X } from "lucide-react";
import { request } from "@/api";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { queryKeys } from "@/lib/admin-query";
import "./gift-dimensions-panel.css";

type Gift = { id: number; title: string; category: string; codes: string[]; dimensions_mm: number[] | null };
type Props = {
  registerSave: (section: "gift-dimensions", handler: () => Promise<boolean>) => void;
  onDirty: (changed: boolean) => void;
  onSaved: (message: string) => void;
  onError: (message: string) => void;
};
const url = "/api/settings/gift-dimensions";
const labels = ["长", "宽", "高"];
const pageSize = 20;

function display(gift: Gift) {
  return gift.dimensions_mm?.map(mm => String(Number((mm / 10).toFixed(3)))) ?? ["", "", ""];
}

function parse(values: string[]) {
  if (values.every(v => !v.trim())) return null;
  if (values.some(v => !/^\d+(?:\.\d{1,3})?$/.test(v.trim()) || Number(v) <= 0 || Number(v) > 10000)) {
    return undefined;
  }
  return values.map(v => Math.round(Number(v) * 1000) / 100);
}

export function GiftDimensionsPanel({ registerSave, onDirty, onSaved, onError }: Props) {
  const client = useQueryClient();
  const [items, setItems] = useState<Gift[] | null>(null);
  const [drafts, setDrafts] = useState<Record<number, string[]>>({});
  const [search, setSearch] = useState("");
  const [category, setCategory] = useState("");
  const [filter, setFilter] = useState("全部");
  const [page, setPage] = useState(1);
  const [busy, setBusy] = useState(false);
  const saving = useRef(false);

  useEffect(() => {
    const controller = new AbortController();
    request<Gift[]>(url, { signal: controller.signal }).then(setItems).catch(error => {
      if (!controller.signal.aborted) { setItems([]); onError(error.message); }
    });
    return () => controller.abort();
  }, []);

  const all = items ?? [];
  const edits = all.filter(g => drafts[g.id]);
  const missing = all.filter(g => !g.dimensions_mm).length;
  const keyword = search.trim().toLowerCase();
  const matches = all.filter(g =>
    (!category || g.category === category) &&
    (!keyword || [g.title, g.title.replace(/[【】\s]/g, ""), ...g.codes].some(s => s.toLowerCase().includes(keyword))) &&
    (filter === "全部" || (filter === "未填写" ? !g.dimensions_mm : !!g.dimensions_mm))
  );
  const pages = Math.max(1, Math.ceil(matches.length / pageSize));
  const current = Math.min(page, pages);
  const visible = matches.slice((current - 1) * pageSize, current * pageSize);

  function update(gift: Gift, values: string[]) {
    const next = { ...drafts };
    if (values.every((v, i) => v === display(gift)[i])) delete next[gift.id];
    else next[gift.id] = values;
    setDrafts(next);
    onDirty(Object.keys(next).length > 0);
  }

  useEffect(() => {
    if (!edits.length) return;
    const warn = (e: BeforeUnloadEvent) => { e.preventDefault(); e.returnValue = ""; };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [edits.length]);

  async function save() {
    if (saving.current) return false;
    const changes = [];
    for (const gift of edits) {
      const dims = parse(drafts[gift.id]);
      if (dims === undefined) {
        setCategory(""); setFilter("全部"); setSearch(""); setPage(Math.floor(all.indexOf(gift) / pageSize) + 1);
        onError(gift.title + "：长、宽、高须全部填写正数，最多三位小数，或全部留空。");
        return false;
      }
      changes.push({ id: gift.id, previous_mm: gift.dimensions_mm, dimensions_mm: dims });
    }
    if (!changes.length) return true;
    const clearing = changes.filter(c => c.previous_mm && !c.dimensions_mm).length;
    if (clearing && !window.confirm("本次将清除 " + clearing + " 款礼盒的尺寸，确定保存？")) return false;
    saving.current = true;
    setBusy(true);
    try {
      const result = await request<{ saved: number }>(url, { method: "POST", body: JSON.stringify({ changes }) });
      const updated = new Map(changes.map(c => [c.id, c.dimensions_mm]));
      setItems(all.map(g => updated.has(g.id) ? { ...g, dimensions_mm: updated.get(g.id) ?? null } : g));
      setDrafts({});
      void client.invalidateQueries({ queryKey: queryKeys.products.root });
      onSaved("已保存 " + result.saved + " 款礼盒的尺寸");
      return true;
    } catch (error) {
      onError(error instanceof Error ? error.message : "保存失败，修改内容已保留");
      return false;
    } finally {
      setBusy(false);
      saving.current = false;
    }
  }
  useEffect(() => { registerSave("gift-dimensions", save); });

  return <section className="gift-sizes">
    <div className="gift-size-actions">
      <div role="group" aria-label="填写状态">
        {["全部", "未填写", "已填写"].map((key, i) =>
          <button type="button" key={key} aria-pressed={key === filter}
            onClick={() => { setPage(1); setFilter(key); }}>{key} {[all.length, missing, all.length - missing][i]}</button>)}
      </div>
      <Button disabled={!edits.length || busy} onClick={() => void save()}>
        <Save data-icon="inline-start" />{busy ? "保存中" : "保存修改" + (edits.length ? "（" + edits.length + "）" : "")}
      </Button>
    </div>
    <div className="gift-size-filters">
      <label><Search size={16} /><Input type="search" placeholder="搜索礼盒名称、SKU 编号" aria-label="搜索礼盒"
        value={search} onChange={e => { setSearch(e.target.value); setPage(1); }} /></label>
      <select aria-label="礼盒分类" value={category} onChange={e => { setCategory(e.target.value); setPage(1); }}>
        <option value="">全部分类</option>
        {Array.from(new Set(all.map(g => g.category))).map(c => <option key={c} value={c}>{c}</option>)}
      </select>
    </div>
    <div className="gift-size-list">
      <div className="gift-size-row gift-size-heading"><span>礼盒 / 编号</span><span>分类</span>
        {labels.map(label => <span key={label}>{label}（cm）</span>)}<span>操作</span></div>
      {!visible.length && <div className="gift-size-empty">{items ? "没有匹配的礼盒" : "正在加载礼盒…"}</div>}
      {visible.map(g => {
        const values = drafts[g.id] || display(g);
        const invalid = parse(values) === undefined;
        return <div key={g.id} className="gift-size-row" data-edited={!!drafts[g.id]}>
          <div><strong>{g.title}</strong><small title={g.codes.join(" / ")}>{g.codes[0]}{g.codes.length > 1 && " 等 " + g.codes.length + " 个规格"}</small></div>
          <span>{g.category}</span>
          {labels.map((label, i) => <label key={label}><span>{label}（cm）</span>
            <Input disabled={busy} aria-label={g.title + " " + label} inputMode="decimal" placeholder="—"
              value={values[i]} aria-invalid={invalid && (!values[i] || parse([values[i]]) === undefined)}
              onChange={e => update(g, values.map((v, j) => j === i ? e.target.value : v))} />
          </label>)}
          <Button variant="ghost" size="icon" disabled={busy || (!drafts[g.id] && !g.dimensions_mm)}
            title={drafts[g.id] ? "撤销本行修改" : "清空尺寸"} aria-label={drafts[g.id] ? "撤销本行修改" : "清空尺寸"}
            onClick={() => update(g, drafts[g.id] ? display(g) : ["", "", ""])}>
            {drafts[g.id] ? <RotateCcw /> : <X />}
          </Button>
        </div>;
      })}
    </div>
    <div className="gift-size-pages">
      <span>共 {matches.length} 款</span>
      <Button variant="outline" size="icon" title="上一页" disabled={current <= 1} onClick={() => setPage(current - 1)}><ChevronLeft /></Button>
      {current} / {pages}
      <Button variant="outline" size="icon" title="下一页" disabled={current >= pages} onClick={() => setPage(current + 1)}><ChevronRight /></Button>
    </div>
  </section>;
}
