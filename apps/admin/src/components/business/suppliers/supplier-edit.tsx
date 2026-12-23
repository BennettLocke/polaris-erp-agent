import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogTitle, DialogDescription } from "@/components/ui/dialog";
import { money, number, type Accounts, type Product, type Line } from "./accounts";

export type Edit =
  | { products: Product[] }
  | { lines: Line[]; action: "confirm" | "exclude" | "restore" };
type Props = { edit: Edit; data: Accounts; close: () => void; save: (body: object) => Promise<void> };
const valid = (value: string) => /^\d{1,8}(?:\.\d{1,4})?$/.test(value) && Number(value) > 0;

export function SupplierEdit({ edit, data, close, save }: Props) {
  const products = "products" in edit ? edit.products : [];
  const lines = "lines" in edit ? edit.lines : [];
  const action = "action" in edit ? edit.action : "configure";
  const first = products.length === 1 ? products[0] : undefined;
  const [party, choose] = useState("");
  const [price, setPrice] = useState("");
  const [accepted, accept] = useState(false);
  const [error, warn] = useState("");
  const [busy, lock] = useState(false);
  const groupKeys = new Set(products.map((p) => p.key));
  const group = data.products.filter((p) => groupKeys.has(p.key));
  const changing = !!party && group.some((p) => p.conflict || (p.supplier && p.supplier !== Number(party)));
  const conflict = lines.some((r) => r.conflict);
  const posted = lines.some((r) => r.state === "posted");
  const suggestion = (r: Line) => r.unit_cost || r.suggested_price;
  const title =
    action === "configure"
      ? "绑定固定供货商"
      : action === "exclude"
          ? "排除非采购记录"
          : action === "restore"
            ? "恢复对账记录"
            : posted
              ? "调整本次进货价"
              : "确认进货明细";
  const requiresCheck = changing || (action === "confirm" && (posted || conflict));
  const invalid =
    action === "configure"
      ? !party
      : action === "confirm" &&
        (lines.some((r) => !r.supplier || !valid(price || String(suggestion(r) ?? ""))) ||
          (conflict && lines.length > 1) ||
          (posted && !price));
  async function submit() {
    lock(true);
    warn("");
    try {
      if (action === "configure") {
        await save({
          action,
          items: products.map(({ spu, unit_id }) => ({ spu, unit_id })),
          supplier: Number(party),
        });
      } else {
        await save({
          action,
          items: lines.map((r) => ({
            id: r.id,
            revision: r.revision,
            ...(action === "confirm" ? { price: price || suggestion(r) } : {}),
          })),
          confirm_conflict: accepted,
        });
      }
    } catch (e) {
      warn(e instanceof Error ? e.message : "保存失败");
      lock(false);
    }
  }
  return (
    <Dialog
      open
      onOpenChange={(v) => {
        if (!v && !busy) close();
      }}
    >
      <DialogContent className="sa-dialog">
        <DialogTitle>{title}</DialogTitle>
        <DialogDescription>
          {products.length
            ? first?.title || "已选 " + products.length + " 款"
            : data.month + " · " + lines.length + " 条明细"}
        </DialogDescription>
        {products.length > 0 ? (
          <div className="sa-form">
            <label>
              固定供货商
              <select
                value={party}
                onChange={(e) => {
                  choose(e.target.value);
                  accept(false);
                }}
              >
                <option value="">
                  请选择厂家
                  {first?.supplier ? " · " + data.suppliers.find((s) => s.id === first.supplier)?.name : ""}
                </option>
                {data.suppliers
                  .filter((s) => s.status === "active")
                  .map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.name}
                    </option>
                  ))}
              </select>
            </label>
            {party && (
              <p>
                厂家同步至 {group.length} 款：
                {group
                  .slice(0, 6)
                  .map((p) => p.title)
                  .join("、")}
                {group.length > 6 ? "…" : ""}
              </p>
            )}
            {changing && <p className="sa-warn">更换厂家不改商品成本价，已核价账目不变。</p>}
          </div>
        ) : (
          <>
            {lines.length === 1 && (
              <div className="sa-meta">
                <strong>
                  {lines[0].title}　{lines[0].color}
                </strong>
                <p>
                  {lines[0].doc_no}　{lines[0].confirmed_at}
                </p>
                <p>
                  {lines[0].warehouse}　{lines[0].operator || "未记录操作人"}
                </p>
                {lines[0].note && <p>内部备注：{lines[0].note}</p>}
              </div>
            )}
            {action === "confirm" ? (
              <>
                <label>
                  本次进货单价（元）
                  <input
                    inputMode="decimal"
                    value={price}
                    onChange={(e) => setPrice(e.target.value)}
                    placeholder={
                      posted
                        ? "填写修正后的价格"
                        : lines.length === 1
                          ? lines[0].suggested_price
                            ? (lines[0].price_source === "cost" ? "商品成本价 " : "原单价 ") +
                              money(suggestion(lines[0]))
                            : "填写本次进货价"
                          : "留空使用各行建议价"
                    }
                  />
                </label>
                {lines.some((r) => !r.supplier) && (
                  <p className="sa-warn">存在未分配厂家的商品，请先在商品与厂家中绑定。</p>
                )}
                {conflict && <p className="sa-warn">原单厂家与绑定不一致，请核实后逐条确认。</p>}
                <p>只影响本次进货，不修改商品成本价。</p>
              </>
            ) : (
              <p>
                {action === "exclude"
                  ? "本批明细不再计入供货商对账，库存不变，可恢复。"
                  : "恢复到排除前的核价状态，库存不变。"}
              </p>
            )}
            <div className="sa-scroll sa-small">
              <table>
                <thead>
                  <tr>
                    <th>供货商</th>
                    <th>商品 / 颜色</th>
                    <th>数量</th>
                    <th>单价</th>
                  </tr>
                </thead>
                <tbody>
                  {lines.map((r) => (
                    <tr key={r.id}>
                      <td>{data.suppliers.find((s) => s.id === r.supplier)?.name || "未指定"}</td>
                      <td>
                        {r.title} {r.color}
                        <small>{r.doc_no}</small>
                      </td>
                      <td data-label="数量">
                        {number(r.quantity)} {r.unit}
                      </td>
                      <td data-label="单价">{money(price && valid(price) ? price : suggestion(r))}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </>
        )}
        {requiresCheck && (
          <label className="sa-check">
            <input type="checkbox" checked={accepted} onChange={(e) => accept(e.target.checked)} />
            已核对，确认修改
          </label>
        )}
        {price && !valid(price) && <p className="sa-warn">请输入正数，最多四位小数</p>}
        {error && (
          <p className="sa-warn" role="alert">
            {error}
          </p>
        )}
        <div className="sa-actions">
          <Button disabled={busy} variant="outline" onClick={close}>
            取消
          </Button>
          <Button disabled={busy || invalid || (requiresCheck && !accepted)} onClick={submit}>
            {busy ? "保存中" : "确认保存"}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
