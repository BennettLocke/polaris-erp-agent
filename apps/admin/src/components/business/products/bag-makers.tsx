import { useEffect, useRef, useState } from "react";
import {
  ArrowLeft,
  ChevronLeft,
  ChevronRight,
  Copy,
  ImageOff,
  Maximize2,
  Smartphone,
  Undo2,
} from "lucide-react";
import { ApiError, request } from "@/api";
import { matches, pictureLabel } from "@/lib/bag-queue";
import { loginPath } from "@/lib/return-to";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@/components/ui/alert-dialog";
import { Switch } from "@/components/ui/switch";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import "./bag-makers.css";

type Tag = { status: string | null; revision: string | null; supplier_label: string | null };
type Card = Tag & {
  id: number;
  title: string;
  sku: string;
  category: string;
  categories: number[];
  current_id: number | null;
  listed: boolean;
  images: string[];
  image_kinds?: string[];
};
type Catalog = {
  items: Card[];
  categories: { id: number; name: string }[];
  makers: { id: number; label: string }[];
};
type Preview = {
  token?: string;
  count: number;
  conflicts: { id: number; title: string; reason: string; before: number | null; current: number | null }[];
  lines: { id: number; spu: number; sku: string; title: string; amount: string; origin: string }[];
};

const tabs = { new: "未标", pending: "待定", tagged: "已标暂存", all: "全部在架" };
const post = <T,>(action: string, body: unknown = {}) =>
  request<T>("/api/admin/bag-makers/" + action, { method: "POST", body: JSON.stringify(body) });

export function MakerLinks() {
  const [copied, setCopied] = useState(false);
  const path = "/admin/bag-makers";
  async function copy() {
    const link = location.origin + path;
    try {
      await navigator.clipboard.writeText(link);
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch {
      window.prompt("复制手机链接", link);
    }
  }
  return (
    <>
      <Button asChild variant="outline" className="whitespace-nowrap shrink-0">
        <a href={path}>
          <Smartphone />
          泡袋认厂家
        </a>
      </Button>
      <Button variant="outline" className="whitespace-nowrap shrink-0" onClick={copy}>
        <Copy />
        {copied ? "已复制" : "复制手机链接"}
      </Button>
    </>
  );
}

export function BagMakers({ back }: { back: () => void }) {
  const [data, setData] = useState<Catalog>({ items: [], categories: [], makers: [] });
  const [tab, setTab] = useState("new");
  const [offline, setOffline] = useState(false);
  const [category, setCategory] = useState(0);
  const [seen, setSeen] = useState<number[]>([]);
  const [history, setHistory] = useState<{ id: number; revision: string | null }[]>([]);
  const [focus, setFocus] = useState<number>();
  const [index, setIndex] = useState(0);
  const [modal, setModal] = useState<"summary" | "image" | null>(null);
  const [preview, setPreview] = useState<Preview>();
  const [done, setDone] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const lock = useRef(false);
  const queue = data.items.filter((c) => !seen.includes(c.id) && matches(c, tab, offline, category));
  const card = data.items.find((c) => c.id === focus) ?? queue[0];
  const image = card?.images[index];
  const label = pictureLabel(card?.image_kinds?.[index]);
  const staged = data.items.filter((c) => c.status === "tagged" || c.status === "pending");
  function reset() {
    setFocus(undefined);
    setSeen([]);
    setIndex(0);
  }
  async function run(fn: () => Promise<void>) {
    if (lock.current) return;
    lock.current = true;
    setBusy(true);
    setError("");
    try {
      await fn();
    } catch (e) {
      if (e instanceof ApiError && e.status === 401) location.replace(loginPath());
      setError(e instanceof Error ? e.message : "网络异常，请重试");
    } finally {
      lock.current = false;
      setBusy(false);
    }
  }
  useEffect(() => {
    void run(async () => setData(await post<Catalog>("cards")));
  }, []);
  const [next, third] = queue
    .filter((c) => c.id !== card?.id)
    .slice(0, 2)
    .map((c) => c.images[0]);
  useEffect(() => {
    for (const src of [next, third]) if (src) new Image().src = src;
  }, [next, third]);

  function choose(supplier: number | null, undo = false) {
    const target = undo ? data.items.find((c) => c.id === history[history.length - 1]?.id) : card;
    if (!target) return;
    void run(async () => {
      const { id, revision, current_id } = target;
      if (undo && revision !== history[history.length - 1].revision) throw new Error("暂存已变化，无法撤回");
      const tag = await post<Tag>(undo ? "undo" : "save", { id, revision, current_id, supplier_id: supplier });
      setData({ ...data, items: data.items.map((c) => (c.id === id ? { ...c, ...tag } : c)) });
      setHistory(undo ? history.slice(0, -1) : [...history, { id, revision: tag.revision }]);
      setSeen(undo ? seen.filter((n) => n !== id) : [...seen, id]);
      setFocus(undo ? id : undefined);
      setIndex(0);
    });
  }
  useEffect(() => {
    function key(e: KeyboardEvent) {
      if (
        modal ||
        busy ||
        !data.makers.length ||
        e.repeat ||
        e.metaKey ||
        e.ctrlKey ||
        e.altKey ||
        document.querySelector('[role="listbox"]') ||
        (e.target as HTMLElement).closest(
          'input,textarea,select,[contenteditable],[role="combobox"],[role="switch"]',
        )
      )
        return;
      const maker = /^[1-8]$/.test(e.key) && data.makers[Number(e.key) - 1];
      if (maker) choose(maker.id);
      else if (e.key === " ") choose(null);
      else if (e.key.toLowerCase() === "z" || e.key === "Backspace") choose(null, true);
      else return;
      e.preventDefault();
    }
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  });

  function summary() {
    void run(async () => {
      const { catalog, ...result } = await post<Preview & { catalog: Catalog }>("preview");
      setData(catalog);
      setIndex(0);
      setPreview(result);
      setDone(false);
      setModal("summary");
    });
  }
  function apply() {
    void run(async () => {
      const result = await post<Preview>("apply", { token: preview?.token });
      setDone(true);
      setPreview(result);
      setHistory([]);
      reset();
      setData(await post<Catalog>("cards"));
    });
  }
  const arrows = card?.images.length > 1 && (
    <div className="bm-arrows">
      <Button
        variant="ghost"
        aria-label="上一张图片"
        onClick={() => setIndex((index + card.images.length - 1) % card.images.length)}
      >
        <ChevronLeft />
      </Button>
      {index + 1} / {card.images.length}
      <Button
        variant="ghost"
        aria-label="下一张图片"
        onClick={() => setIndex((index + 1) % card.images.length)}
      >
        <ChevronRight />
      </Button>
    </div>
  );
  const warning = error && (
    <div role="alert">
      {error}{" "}
      <Button variant="link" onClick={() => location.reload()}>
        刷新
      </Button>
    </div>
  );
  return (
    <main className="bm-page">
      <header>
        <Button variant="ghost" size="icon" aria-label="商品库" onClick={back}>
          <ArrowLeft />
        </Button>
        <strong>泡袋认厂家</strong>
        <Button disabled={busy} onClick={summary}>
          汇总与写入 · {staged.length}
        </Button>
      </header>
      <fieldset disabled={busy}>
        <nav>
          {Object.entries(tabs).map(([k, v]) => (
            <Button
              key={k}
              variant="ghost"
              aria-pressed={tab === k}
              onClick={() => {
                reset();
                setTab(k);
              }}
            >
              {v}
            </Button>
          ))}
        </nav>
        <div className="bm-filter">
          <Select
            value={String(category)}
            onValueChange={(v) => {
              reset();
              setCategory(Number(v));
            }}
          >
            <SelectTrigger aria-label="泡袋分类">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="0">全部子分类</SelectItem>
              {data.categories.map((c) => (
                <SelectItem key={c.id} value={String(c.id)}>
                  {c.name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <label>
            <Switch
              checked={offline}
              onCheckedChange={(v) => {
                reset();
                setOffline(v);
              }}
            />
            含下架
          </label>
        </div>
      </fieldset>
      <section className="bm-picture">
        {image ? (
          <>
            <img src={image} alt={card.title} />
            <div className="bm-controls">
              <Button
                variant="ghost"
                size="sm"
                className="bm-zoom whitespace-nowrap shrink-0"
                aria-label={`放大${label}`}
                onClick={() => setModal("image")}
              >
                <Maximize2 />
                {label}
              </Button>
              {arrows}
            </div>
          </>
        ) : (
          <div className="bm-empty">
            <ImageOff size={32} />
            {card ? "暂无图片，可按品名和编号判断" : busy ? "正在加载" : "当前队列已完成"}
          </div>
        )}
      </section>
      {card && (
        <section className="bm-name">
          <strong>{card.title}</strong>
          <div>
            {card.sku} · {card.category}
            {!card.listed && " · 下架"}
            {card.supplier_label && " · " + card.supplier_label}
            <span>剩余 {queue.length} 款</span>
          </div>
        </section>
      )}
      {!modal && warning}
      <div className="bm-grid">
        {data.makers.map((m, i) => (
          <Button
            className="whitespace-nowrap shrink-0"
            key={m.id}
            disabled={busy || !card}
            onClick={() => choose(m.id)}
          >
            <kbd>{i + 1}</kbd>
            {m.label}
          </Button>
        ))}
        <Button variant="outline" disabled={busy || !history.length} onClick={() => choose(null, true)}>
          <Undo2 />
          撤回上一张<kbd>Z</kbd>
        </Button>
        <Button variant="outline" disabled={busy || !card} onClick={() => choose(null)}>
          待定跳过<kbd>Space</kbd>
        </Button>
      </div>
      <Dialog
        open={!!modal}
        onOpenChange={(v) => {
          if (!v && !busy) setModal(null);
        }}
      >
        {modal === "image" ? (
          <DialogContent className="bm-light" aria-describedby={undefined}>
            <DialogTitle>
              {card.title}
              <span>{label}</span>
            </DialogTitle>
            <img src={image} alt={card.title} />
            {arrows}
          </DialogContent>
        ) : (
          modal === "summary" &&
          preview && (
            <DialogContent className="bm-summary" aria-describedby={undefined}>
              <DialogTitle>汇总与写入</DialogTitle>
              <strong>
                {done ? "已写入" : "可写入"} {preview.count} 款 · 跳过冲突 {preview.conflicts.length} 款
              </strong>
              {preview.conflicts.map((c) => (
                <div key={c.id}>
                  #{c.id} {c.title} · {c.reason}（{c.before ?? "无"} → {c.current ?? "无"}）
                </div>
              ))}
              {!done && (
                <>
                  <div className="bm-counts">
                    {[...data.makers.map((m) => m.label), "待定"].map((label) => (
                      <div key={label}>
                        {label}
                        <b>{staged.filter((c) => c.supplier_label === label).length}</b>
                      </div>
                    ))}
                  </div>
                  <section>
                    <strong>应付联动预警 · {preview.lines.length} 条待记账</strong>
                    <p>下次对账同步时可能自动记账。数量 × 入库单价，缺价时取该 SKU 成本。本次仅写入厂家。</p>
                    {preview.lines.map((l) => (
                      <div key={l.id}>
                        SPU {l.spu} · SKU {l.sku} · {l.title} · ¥{l.amount}（
                        {l.origin === "receipt" ? "入库价" : "成本价"}）
                      </div>
                    ))}
                  </section>
                  <AlertDialog>
                    <AlertDialogTrigger asChild>
                      <Button disabled={busy || !preview.count}>一键正式写入泡袋</Button>
                    </AlertDialogTrigger>
                    <AlertDialogContent>
                      <AlertDialogTitle>确认写入 {preview.count} 款泡袋厂家？</AlertDialogTitle>
                      <AlertDialogDescription>
                        涉及 {preview.lines.length} 条待记账明细。待定和冲突项将保留。
                      </AlertDialogDescription>
                      <AlertDialogFooter>
                        <AlertDialogCancel>返回核对</AlertDialogCancel>
                        <AlertDialogAction onClick={apply}>确认写入</AlertDialogAction>
                      </AlertDialogFooter>
                    </AlertDialogContent>
                  </AlertDialog>
                </>
              )}
              {warning}
              <strong>暂存明细 · 点选重看</strong>
              {staged.map((c) => (
                <Button
                  variant="ghost"
                  disabled={busy}
                  key={c.id}
                  onClick={() => {
                    setFocus(c.id);
                    setIndex(0);
                    setModal(null);
                  }}
                >
                  <span>
                    {c.sku} · {c.title}
                  </span>
                  {c.supplier_label}
                  <ChevronRight />
                </Button>
              ))}
            </DialogContent>
          )
        )}
      </Dialog>
    </main>
  );
}
