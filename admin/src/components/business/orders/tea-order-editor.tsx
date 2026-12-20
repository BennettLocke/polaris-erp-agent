import { useEffect, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Check, ChevronLeft, ChevronRight, ImagePlus, ImageIcon, Plus, Search, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import {
  formIssue,
  newDraft,
  newMaterial,
  photoUrl,
  skuDesc,
  skuTitle,
  teaApi,
  type Customer,
  type Draft,
  type Kind,
  type Lookup,
  type Material,
  type Order,
  type Sku,
} from "./tea-orders";

const labels = { bag: "泡袋", box: "礼盒", customer: "客户" };
export function Thumb({ src, title }: { src?: string; title: string }) {
  const [open, setOpen] = useState(false);
  if (!src)
    return (
      <span className="tea-thumb">
        <ImageIcon size={18} />
      </span>
    );
  return (
    <>
      <button
        type="button"
        className="tea-thumb"
        title={"放大" + title}
        aria-label={"放大" + title}
        onClick={() => setOpen(true)}
      >
        <img loading="lazy" src={src} alt={title} />
      </button>
      {open && (
        <Dialog open onOpenChange={setOpen}>
          <DialogContent className="tea-picture" aria-describedby={undefined}>
            <DialogHeader>
              <DialogTitle>{title}</DialogTitle>
            </DialogHeader>
            <img src={src} alt={title} />
          </DialogContent>
        </Dialog>
      )}
    </>
  );
}

function Picker({ kind, choose, close }: { kind: Lookup; choose: (item: Customer | Sku) => void; close: () => void }) {
  const [q, setQ] = useState("");
  const [term, setTerm] = useState("");
  const [page, setPage] = useState(1);
  useEffect(() => {
    const t = setTimeout(() => {
      setTerm(q.trim());
      setPage(1);
    }, 230);
    return () => clearTimeout(t);
  }, [q]);
  const result = useQuery({
    queryKey: ["tea-lookup", kind, term, page],
    queryFn: ({ signal }) => teaApi.lookup(kind, term, page, signal),
    retry: false,
    staleTime: 0,
  });
  return (
    <Dialog
      open
      onOpenChange={(v) => {
        if (!v) close();
      }}
    >
      <DialogContent className="tea-modal tea-lookup" aria-describedby={undefined}>
        <DialogHeader>
          <DialogTitle>选择{labels[kind]}</DialogTitle>
        </DialogHeader>
        <div className="tea-search">
          <Search size={16} />
          <Input
            autoFocus
            placeholder={
              kind === "customer"
                ? "搜索客户、手机号"
                : kind === "bag"
                  ? "搜索泡袋名称、编号、品种"
                  : "搜索礼盒名称、编号、颜色"
            }
            value={q}
            onChange={(e) => setQ(e.target.value)}
          />
        </div>
        <div className="tea-scroll" key={term + ":" + page}>
          {result.isPending || q.trim() !== term ? (
            <p role="status">搜索中…</p>
          ) : result.isError ? (
            <p role="alert">{result.error.message}</p>
          ) : !result.data.items.length ? (
            <p>未找到匹配的{labels[kind]}</p>
          ) : (
            result.data.items.map((item) => (
              <div key={item.id} className="tea-result">
                {"code" in item && <Thumb src={item.image} title={skuTitle(item)} />}
                <button type="button" onClick={() => choose(item)}>
                  <span>
                    <b>{"code" in item ? skuTitle(item) : item.name}</b>
                    <small>{"code" in item ? [skuDesc(item), item.tea].filter(Boolean).join(" · ") : item.phone}</small>
                  </span>
                  <Plus size={16} />
                </button>
              </div>
            ))
          )}
        </div>
        <DialogFooter>
          <Button
            size="icon-sm"
            variant="outline"
            aria-label="上一页"
            disabled={page === 1}
            onClick={() => setPage(page - 1)}
          >
            <ChevronLeft />
          </Button>
          <span>第 {page} 页</span>
          <Button
            size="icon-sm"
            variant="outline"
            aria-label="下一页"
            disabled={!result.data?.more}
            onClick={() => setPage(page + 1)}
          >
            <ChevronRight />
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function SourceChoice({
  value,
  label,
  options,
  change,
}: {
  value: boolean;
  label: string;
  options: [string, string];
  change: (v: boolean) => void;
}) {
  return (
    <div className="tea-choice" role="group" aria-label={label}>
      {options.map((s, i) => (
        <button
          key={s}
          type="button"
          aria-pressed={value === !!i}
          onClick={() => {
            if (value !== !!i) change(!!i);
          }}
        >
          {s}
        </button>
      ))}
    </div>
  );
}

function MaterialField({
  kind,
  m,
  update,
  pick,
  canUpload,
}: {
  kind: Kind;
  m: Material;
  update: (v: Material) => void;
  pick: () => void;
  canUpload: boolean;
}) {
  const input = useRef<HTMLInputElement>(null);
  const [url, setUrl] = useState("");
  const [error, setError] = useState("");
  const name = labels[kind];
  const own = m.source === "own";
  useEffect(() => {
    if (!m.file) {
      setUrl("");
      return;
    }
    const object = URL.createObjectURL(m.file);
    setUrl(object);
    return () => URL.revokeObjectURL(object);
  }, [m.file]);
  return (
    <div className="tea-material">
      <div className="tea-line">
        <strong>{name}来源</strong>
        <SourceChoice
          label={name + "来源"}
          value={own}
          options={["公司" + name, "客户自带"]}
          change={(v) => {
            setError("");
            update(newMaterial(v ? "own" : "company"));
          }}
        />
      </div>
      {own && (
        <div className="tea-own">
          <Input
            value={m.note}
            maxLength={200}
            aria-label={"自带" + name + "说明"}
            placeholder={"自带" + name + "说明或实物照片"}
            onChange={(e) => update({ ...m, note: e.target.value })}
          />
          {url || m.photo ? (
            <>
              <Thumb src={url || photoUrl(m.photo)} title={"自带" + name} />
              <Button
                size="icon-sm"
                variant="ghost"
                type="button"
                aria-label={"移除" + name + "照片"}
                onClick={() => update({ ...m, photo: "", file: undefined })}
              >
                <X />
              </Button>
            </>
          ) : null}
          {canUpload && (
            <>
              <input
                hidden
                ref={input}
                type="file"
                aria-label={name + "实物照片"}
                accept="image/jpeg,image/png,image/webp"
                onChange={(e) => {
                  const file = e.target.files?.[0];
                  e.target.value = "";
                  if (!file) return;
                  if (file.size > 12 * 1024 * 1024) {
                    setError("照片超过 12 MB，请更换");
                    return;
                  }
                  setError("");
                  update({ ...m, file, photo: "" });
                }}
              />
              <Button variant="outline" type="button" size="sm" onClick={() => input.current?.click()}>
                <ImagePlus />
                {url || m.photo ? "换图" : "添加照片"}
              </Button>
            </>
          )}
        </div>
      )}
      {error && <div className="form-error">{error}</div>}
      {m.sku ? (
        <div className="tea-selected">
          <Thumb src={m.sku.image} title={skuTitle(m.sku)} />
          <span>
            <b>
              {own ? "参考：" : ""}
              {skuTitle(m.sku)}
            </b>
            <small>{skuDesc(m.sku)}</small>
          </span>
          <Button type="button" size="sm" variant="outline" onClick={pick}>
            更换{name}
          </Button>
          {own && (
            <Button
              type="button"
              size="icon-sm"
              variant="ghost"
              aria-label="移除参考款"
              onClick={() => update({ ...m, sku: null })}
            >
              <X />
            </Button>
          )}
        </div>
      ) : (
        <Button variant={own ? "ghost" : "outline"} size="sm" type="button" onClick={pick}>
          <Search />
          {own ? "选择参考款（可选）" : "选择" + name}
        </Button>
      )}
    </div>
  );
}

type Props = {
  order: Order | null;
  initial: Customer | null;
  canUpload: boolean;
  onClose: () => void;
  onSaved: (value: Order, again: boolean) => void;
};
export function TeaEditor({ order, initial, canUpload, onClose, onSaved }: Props) {
  const [d, setD] = useState<Draft>(() => order ?? newDraft(initial));
  const [picker, setPicker] = useState<Lookup | null>(null);
  const [decision, setDecision] = useState<Material | null>(null);
  const [token] = useState(() =>
    Array.from(crypto.getRandomValues(new Uint8Array(16)), (byte) => byte.toString(16).padStart(2, "0")).join(""),
  );
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const lock = useRef(false);
  function updateBag(v: Material) {
    if (d.bag.sku?.id === v.sku?.id && d.bag.source === v.source) {
      setD({ ...d, bag: v });
      return;
    }
    const next = v.sku?.tea || "";
    if (d.tea_source === "manual" && d.tea.trim() && d.tea.trim() !== next) {
      setDecision(v);
      return;
    }
    setD({ ...d, bag: v, tea: next, tea_source: next ? "auto" : "manual" });
  }
  async function save(again: boolean) {
    if (lock.current || decision) return;
    const issue = formIssue(d);
    if (issue) {
      setError(issue);
      return;
    }
    lock.current = true;
    setBusy(true);
    setError("");
    try {
      const result = await teaApi.save(d, order, token);
      onSaved(result, again);
    } catch (err) {
      setError(err instanceof Error ? err.message : "保存失败");
    } finally {
      lock.current = false;
      setBusy(false);
    }
  }
  const hints = d.bag.sku?.hints;
  return (
    <Dialog
      open
      onOpenChange={(v) => {
        if (!v && !busy) onClose();
      }}
    >
      <DialogContent
        className="tea-modal tea-editor"
        showCloseButton={!busy}
        aria-describedby={undefined}
        onPointerDownOutside={(e) => e.preventDefault()}
      >
        <DialogHeader>
          <DialogTitle>{order ? "编辑包茶工单 · " + order.order_no : "新建包茶工单"}</DialogTitle>
        </DialogHeader>
        <div className="tea-scroll">
          <fieldset disabled={busy}>
            <div className="tea-line">
              <strong>客户</strong>
              <Button type="button" variant="outline" onClick={() => setPicker("customer")}>
                <Search />
                {d.customer ? [d.customer.name, d.customer.phone].filter(Boolean).join(" · ") : "选择客户"}
              </Button>
            </div>
            <MaterialField
              kind="bag"
              m={d.bag}
              pick={() => setPicker("bag")}
              canUpload={canUpload}
              update={updateBag}
            />
            <div className="tea-fields">
              <label>
                茶叶品种 {d.tea_source === "auto" && <small>来自泡袋</small>}
                <Input
                  value={d.tea}
                  maxLength={60}
                  placeholder="填写实际品种"
                  onChange={(e) => setD({ ...d, tea: e.target.value, tea_source: "manual" })}
                />
              </label>
              <label>
                每泡克重（克）
                <Input
                  inputMode="decimal"
                  placeholder="如 8.3"
                  value={d.grams}
                  onChange={(e) => setD({ ...d, grams: e.target.value })}
                />
              </label>
              <label>
                茶叶总量（选填）
                <span className="tea-weight">
                  <Input
                    aria-label="茶叶总量"
                    inputMode="decimal"
                    value={d.total}
                    onChange={(e) => setD({ ...d, total: e.target.value })}
                  />
                  <select
                    aria-label="总量单位"
                    value={d.total_unit}
                    onChange={(e) => setD({ ...d, total_unit: e.target.value as Draft["total_unit"] })}
                  >
                    <option>斤</option>
                    <option>克</option>
                  </select>
                </span>
              </label>
            </div>
            {!!hints?.length && !d.tea.trim() && (
              <div className="tea-line">
                核对品种
                {hints.map((t) => (
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    key={t}
                    onClick={() => setD({ ...d, tea: t, tea_source: "manual" })}
                  >
                    {t}
                  </Button>
                ))}
              </div>
            )}
            <div className="tea-line tea-rule">
              <strong>是否入盒</strong>
              <SourceChoice
                label="是否入盒"
                options={["不入盒", "入盒"]}
                value={!!d.box}
                change={(v) => setD({ ...d, box: v ? newMaterial() : null })}
              />
            </div>
            {d.box && (
              <MaterialField
                kind="box"
                m={d.box}
                pick={() => setPicker("box")}
                canUpload={canUpload}
                update={(box) => setD({ ...d, box })}
              />
            )}
            <label>
              包茶备注
              <Textarea
                rows={2}
                value={d.note}
                maxLength={500}
                onChange={(e) => setD({ ...d, note: e.target.value })}
                placeholder="选填"
              />
            </label>
          </fieldset>
        </div>
        <div>
          {error && (
            <div role="alert" className="form-error">
              {error}
            </div>
          )}
          <DialogFooter>
            <Button type="button" variant="ghost" disabled={busy} onClick={onClose}>
              取消
            </Button>
            {!order && (
              <Button type="button" variant="outline" disabled={busy} onClick={() => void save(true)}>
                保存并继续为该客户建单
              </Button>
            )}
            <Button type="button" disabled={busy} onClick={() => void save(false)}>
              <Check />
              {busy ? "保存中…" : order ? "保存修改" : "保存并接收"}
            </Button>
          </DialogFooter>
        </div>
        {picker && (
          <Picker
            kind={picker}
            close={() => setPicker(null)}
            choose={(value) => {
              setPicker(null);
              if (picker === "customer") {
                setD({ ...d, customer: value });
                return;
              }
              const sku = value as Sku;
              if (picker === "bag") updateBag({ ...d.bag, sku });
              else if (d.box) setD({ ...d, box: { ...d.box, sku } });
            }}
          />
        )}
        {decision && (
          <Dialog
            open
            onOpenChange={(v) => {
              if (!v) setDecision(null);
            }}
          >
            <DialogContent aria-describedby={undefined}>
              <DialogHeader>
                <DialogTitle>核对茶叶品种</DialogTitle>
              </DialogHeader>
              <p>
                当前手填「{d.tea}」。
                {decision.sku?.tea ? "新泡袋品种为「" + decision.sku.tea + "」。" : "新泡袋未确定品种。"}
              </p>
              <DialogFooter>
                <Button
                  variant="outline"
                  onClick={() => {
                    setD({ ...d, bag: decision });
                    setDecision(null);
                  }}
                >
                  保留手填品种
                </Button>
                <Button
                  onClick={() => {
                    setD({
                      ...d,
                      bag: decision,
                      tea: decision.sku?.tea || "",
                      tea_source: decision.sku?.tea ? "auto" : "manual",
                    });
                    setDecision(null);
                  }}
                >
                  {decision.sku?.tea ? "采用新泡袋品种" : "重新填写"}
                </Button>
              </DialogFooter>
            </DialogContent>
          </Dialog>
        )}
      </DialogContent>
    </Dialog>
  );
}
