import { useEffect, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Download, FolderInput, Images, Pencil, Plus, Search, Trash2, X } from "lucide-react";
import { caseApi, type CaseCategory, type CaseItem } from "@/api";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Pagination, PaginationContent, PaginationItem, PaginationNext, PaginationPrevious } from "@/components/ui/pagination";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { CategorySelect, IconButton, useCaseCategories } from "./case-controls";
import { CaseEditor } from "./case-editor";
import { limit, message, runBatch, selectPage } from "./case-helpers";
import { CasePreview } from "./case-preview";

type Action = { type: "delete" | "move"; items: CaseItem[] };

export function CasesPage() {
  const categories = useCaseCategories();
  const [category, setCategory] = useState("");
  const [keyword, setKeyword] = useState("");
  const [search, setSearch] = useState("");
  const [page, setPage] = useState(1);
  const [preview, setPreview] = useState<number | null>(null);
  const [editor, setEditor] = useState<CaseItem | "new" | null>(null);
  const [action, setAction] = useState<Action | null>(null);
  const [selected, setSelected] = useState<CaseItem[]>([]);
  const [downloading, setDownloading] = useState(false);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const result = useQuery({
    queryKey: ["cases", "list", category, keyword, page],
    queryFn: ({ signal }) => caseApi.list(category, keyword, page, signal),
    gcTime: 0
  });
  const list = result.data?.list ?? [];
  const total = result.data?.total ?? 0;
  const size = result.data?.page_size || 30;
  const pages = Math.max(1, Math.ceil(total / size));
  const raw = categories.data?.list ?? [];
  const groups = raw.map(c => ({ ...c, is_active: c.effective_active ?? c.is_active }));
  const root = groups.find(c => String(c.id) === category)?.parent_id || Number(category);
  const children = groups.filter(c => root && c.parent_id === root);
  const canManage = categories.data?.can_manage && !categories.error;
  const ids = new Set(selected.map(item => item.id));
  const all = list.length > 0 && list.every(item => ids.has(item.id));
  const failure = error || categories.error?.message || result.error?.message;

  useEffect(() => {
    if (result.data && page > pages) setPage(pages);
    if (result.data && preview !== null && preview >= total) setPreview(null);
  }, [result.data, page, pages, preview, total]);

  function filter(nextCategory: string, nextKeyword: string) {
    setCategory(nextCategory);
    setKeyword(nextKeyword);
    setPage(1);
    setSelected([]);
    setNotice("");
    setError("");
  }

  function select(items: CaseItem[], checked: boolean) {
    const next = selectPage(selected, items, checked);
    setError(next.length > limit ? "一次最多选择 50 个案例" : "");
    if (next.length <= limit) setSelected(next);
  }

  function changed(text: string, items?: CaseItem[]) {
    setNotice(text);
    setError("");
    setSelected(current => items ? selectPage(current, items, false) : []);
    void categories.refresh();
  }

  async function download() {
    setError("");
    setDownloading(true);
    try {
      const blob = await caseApi.download(selected.map(item => item.id));
      const link = document.createElement("a");
      link.href = URL.createObjectURL(blob);
      link.download = "案例.zip";
      link.click();
      window.setTimeout(() => URL.revokeObjectURL(link.href), 30000);
    } catch (err) {
      setError(message(err));
    } finally {
      setDownloading(false);
    }
  }

  return (
    <section className="case-gallery">
      <div className="case-bar">
        <form className="case-search" onSubmit={e => { e.preventDefault(); filter(category, search.trim()); }}>
          <Input aria-label="搜索案例" placeholder="搜索案例标题或编号" value={search}
            onChange={e => setSearch(e.target.value)} />
          {(search || keyword) && <IconButton title="清空搜索" onClick={() => { setSearch(""); filter(category, ""); }}><X /></IconButton>}
          <IconButton title="搜索" type="submit" variant="outline" size="icon"><Search /></IconButton>
        </form>
        {canManage && <Button onClick={() => setEditor("new")}><Plus />新增案例</Button>}
      </div>
      <Tabs value={root ? String(root) : "all"} onValueChange={v => filter(v === "all" ? "" : v, keyword)}>
        <TabsList aria-label="案例分类">
          <TabsTrigger value="all">全部</TabsTrigger>
          {groups.filter(c => !c.parent_id).map(c => <TabsTrigger key={c.id} value={String(c.id)}>
            {c.name}{!c.is_active && "（已停用）"} · {c.count}
          </TabsTrigger>)}
        </TabsList>
      </Tabs>
      {children.length > 0 && <Tabs value={category} onValueChange={v => filter(v, keyword)}>
        <TabsList aria-label="案例子分类">
          <TabsTrigger value={String(root)}>全部子分类</TabsTrigger>
          {children.map(c => <TabsTrigger key={c.id} value={String(c.id)}>
            {c.name}{!c.is_active && "（已停用）"} · {c.count}
          </TabsTrigger>)}
        </TabsList>
      </Tabs>}
      <div className="case-bar">
        <div className="case-tools">
          <label>
            <Checkbox checked={all} disabled={!list.length} onCheckedChange={v => select(list, v === true)} />
            全选本页
          </label>
          <span className="case-muted">{selected.length ? "已选 " + selected.length + " / 50" : "共 " + total + " 个案例"}</span>
          {!!selected.length && <>
            <Button size="sm" variant="outline" disabled={downloading} onClick={download}>
              <Download />{downloading ? "下载中…" : "批量下载"}
            </Button>
            {canManage && <>
              <Button size="sm" variant="outline" onClick={() => setAction({ type: "move", items: selected })}>
                <FolderInput />更改分类
              </Button>
              <Button size="sm" variant="destructive" onClick={() => setAction({ type: "delete", items: selected })}>
                <Trash2 />批量删除
              </Button>
            </>}
            <Button size="sm" variant="ghost" onClick={() => select(selected, false)}>取消选择</Button>
          </>}
        </div>
        {pages > 1 && <Pager page={page} pages={pages} change={setPage} />}
      </div>
      {failure ? <div role="alert" className="form-error">{failure}
        <Button size="sm" variant="ghost" onClick={() => { setError(""); void categories.refresh(); }}>刷新</Button>
      </div> : notice && <div role="status" className="form-success">{notice}</div>}
      {result.isPending ? <div className="case-empty">正在加载案例…</div> :
        !list.length && !result.error ? <div className="case-empty"><Images />{keyword ? "没有匹配的案例" : "暂无案例"}</div> :
        <div className="case-grid">
          {list.map((item, index) => (
            <article key={item.id} data-selected={ids.has(item.id)} className="case-tile">
              <button type="button" className="case-thumb" aria-label={"预览 " + item.title}
                onClick={() => setPreview((page - 1) * size + index)}>
                <img src={item.thumbnail_url || item.url} loading="lazy" alt={item.title}
                  onError={e => { if (e.currentTarget.getAttribute("src") !== item.url) e.currentTarget.src = item.url; }} />
              </button>
              <div className="case-caption">
                <Checkbox aria-label={"选择 " + item.title} checked={ids.has(item.id)}
                  onCheckedChange={v => select([item], v === true)} />
                <div>
                  <div className="case-title-line">
                    <strong className="case-truncate" title={item.title}>{item.title}</strong>
                    <span className="case-muted">权重 {item.weight}</span>
                  </div>
                  <span className="case-truncate case-muted" title={item.created_at}>{item.code}<span className="case-group-name">{item.category_name}</span></span>
                </div>
                {canManage && <div className="case-tile-actions">
                  <IconButton title="编辑案例" onClick={() => setEditor(item)}><Pencil /></IconButton>
                  <IconButton title="删除案例" onClick={() => setAction({ type: "delete", items: [item] })}><Trash2 /></IconButton>
                </div>}
              </div>
            </article>
          ))}
        </div>}
      {pages > 1 && <Pager page={page} pages={pages} change={next => {
        setPage(next);
        document.querySelector(".case-gallery")?.scrollIntoView({ block: "start" });
      }} />}
      {preview !== null && <CasePreview item={list[preview % size]} total={total} position={preview + 1}
        error={result.error?.message} close={() => setPreview(null)}
        move={step => { setPreview(preview + step); setPage(Math.floor((preview + step) / size) + 1); }} />}
      {canManage && editor && <CaseEditor item={editor === "new" ? undefined : editor}
        categories={groups} initialCategory={groups.find(c => String(c.id) === category && c.is_active)?.id}
        close={() => setEditor(null)} saved={count => changed("已保存 " + count + " 个案例")}
        cleanupFailed={() => setError("部分草稿未能删除，将在 24 小时后过期")} />}
      {canManage && action && <BatchDialog action={action} categories={groups} close={() => setAction(null)}
        done={(completed, failed) => {
          setAction(null);
          changed("已" + (action.type === "delete" ? "删除" : "更改分类") + " " + completed.length + " 个案例", completed);
          if (failed) setError(failed);
        }} />}
    </section>
  );
}

function Pager({ page, pages, change }: { page: number; pages: number; change: (page: number) => void }) {
  return (
    <Pagination aria-label="案例分页">
      <PaginationContent>
        <PaginationItem><PaginationPrevious disabled={page === 1} onClick={() => change(page - 1)} /></PaginationItem>
        <PaginationItem>{page} / {pages}</PaginationItem>
        <PaginationItem><PaginationNext disabled={page >= pages} onClick={() => change(page + 1)} /></PaginationItem>
      </PaginationContent>
    </Pagination>
  );
}

function BatchDialog({ action, categories, close, done }: {
  action: Action;
  categories: CaseCategory[];
  close: () => void;
  done: (completed: CaseItem[], error?: string) => void;
}) {
  const [category, setCategory] = useState<number>();
  const [busy, setBusy] = useState(false);
  const deleting = action.type === "delete";
  const { items } = action;
  async function confirm() {
    setBusy(true);
    const failed = await runBatch(items, async item => {
      if (deleting) await caseApi.delete(item.id);
      else await caseApi.update(item.id, { category_id: category! });
    });
    const rejected = new Set(failed.map(f => f.item.id));
    done(items.filter(item => !rejected.has(item.id)), failed.length ?
      failed.length + " 个案例操作失败：" + failed[0].item.title + "，" + failed[0].error : undefined);
  }

  return (
    <Dialog open onOpenChange={open => { if (!open && !busy) close(); }}>
      <DialogContent showCloseButton={!busy}>
        <DialogHeader>
          <DialogTitle>{deleting ? "删除案例" : "更改分类"}</DialogTitle>
          <DialogDescription className="case-wrap">
            {items.length === 1 ? "「" + items[0].title + "」" : "已选择 " + items.length + " 个案例"}
            {deleting && "，删除后无法恢复。"}
          </DialogDescription>
        </DialogHeader>
        {!deleting && <CategorySelect label="选择目标分类" value={category} onChange={setCategory}
          categories={categories} disabled={busy} />}
        <DialogFooter>
          <Button variant="outline" disabled={busy} onClick={close}>取消</Button>
          <Button variant={deleting ? "destructive" : "default"} onClick={confirm}
            disabled={busy || (!deleting && category == null)}>
            {busy ? "处理中…" : deleting ? "确认删除" : "确认更改"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
