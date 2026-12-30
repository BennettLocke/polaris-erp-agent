// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { GiftPurchasePage } from "../src/components/business/inventory/gift-purchase-page";
import { SalesProductSearch } from "../src/components/business/sales-create/sales-product-search";

let host, root;
beforeEach(() => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  delete globalThis.IS_REACT_ACT_ENVIRONMENT;
});

const find = selector => host.querySelector(selector);
const all = selector => [...host.querySelectorAll(selector)];
const click = node => act(() => node.click());
function fill(label, value) {
  const input = find(`input[aria-label="${label}"]`);
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

test("礼盒连续选色保留搜索、仓库和已编辑行，只显示进货价并阻止重复加入", () => {
  const client = new QueryClient({ defaultOptions: { queries: { enabled: false } } });
  const base = { spu_id: 1, title: "山岚", size_label: "半斤", pack: "24", unit: "套",
    supplier_id: 7, stock: "35", inventory_policy: "strict", price: "999" };
  client.setQueryData(["gift-purchases"], {
    warehouses: [{ id: 2, name: "百鑫仓库" }], suppliers: [{ id: 7, name: "包装厂" }], recent: [],
    products: [
      { ...base, id: 1, sku_no: "A01", color: "红", cost_price: "12.5" },
      { ...base, id: 2, sku_no: "A02", color: "蓝", cost_price: "0" },
      { ...base, id: 3, sku_no: "A03", color: "白", cost_price: null },
    ],
  });
  act(() => root.render(<QueryClientProvider client={client}><GiftPurchasePage canEdit /></QueryClientProvider>));
  fill("搜索礼盒", "山岚");
  const cards = all(".sales-create-variant");
  expect(cards[0].textContent).toContain("进货价 ¥12.50");
  expect(cards[0].textContent).toContain("百鑫库存 35套 · 24套/件");
  expect(host.textContent).not.toContain("999");
  for (const card of cards.slice(1)) expect(card.textContent).toContain("缺进货价");
  click(cards[0]);
  fill("件数", "2");
  fill("进货价", "11.22");
  click(find(".gp-cost button"));
  click(cards[1]);
  click(cards[0]);
  expect(find('[aria-label="搜索礼盒"]').value).toBe("山岚");
  expect(all(".sales-create-variant-added").map(el => el.textContent)).toEqual(["已选", "已选"]);
  expect(cards[0].disabled).toBe(true);
  expect(all(".gp-line")).toHaveLength(2);
  click(all(".gp-remove")[1]);
  expect(cards[1].disabled).toBe(false);
  expect(find('[aria-label="入库仓库"]').textContent).toContain("百鑫仓库");
  expect(find('[aria-label="件数"]').value).toBe("2");
  expect(find('[aria-label="入库数量"]').value).toBe("48");
  expect(find('[aria-label="进货价"]').value).toBe("11.22");
  expect(find(".gp-cost button").getAttribute("aria-checked")).toBe("true");
  click(find(".gp-search-bar [aria-expanded]"));
  expect(find(".sales-create-product-results")).toBeNull();
  fill("搜索礼盒", "A02");
  expect(all(".sales-create-variant")).toHaveLength(1);
  click(find('[aria-label="清空搜索"]'));
  expect(find(".sales-create-product-results")).toBeNull();
});

test("开单仍显示销售价和已加入，允许再次点选并保留加工服务入口", () => {
  const product = { id: 1, title: "山岚", price: 88, cost_price: 12, color: "红" };
  const selected = [];
  act(() => root.render(<SalesProductSearch productKeyword="" productResults={[product]}
    addedProductIds={[1]} lineQty={1} onAddLine={(_, sku) => selected.push(sku.id)} />));
  const card = find(".sales-create-variant");
  expect(card.textContent).toContain("已加入");
  expect(find(".sales-create-product-price").textContent).toBe("¥88.00");
  expect(find(".sale-add-project").textContent).toContain("添加加工服务");
  click(card);
  expect(selected).toEqual([1]);
});

test("最近进货默认折叠，行和按钮可切换，撤销对话框独立于明细", () => {
  const client = new QueryClient({ defaultOptions: { queries: { enabled: false } } });
  const items = Array.from({ length: 13 }, (_, i) => ({
    title: i < 6 ? "【好茶】半斤" : "【好茶】三小盒", color: "色" + i,
    quantity: "18", unit_cost: "15", posted: "270", stock: "18",
  }));
  const receipt = { id: 1, doc_no: "GP-1", status: "confirmed", items, total_amount: "3510", total_quantity: "234" };
  client.setQueryData(["gift-purchases"], {
    warehouses: [], suppliers: [], products: [], recent: [receipt, {
      ...receipt, id: 2, doc_no: "GP-2", status: "cancelled", cancel_reason: "重复录入",
      items: [{ ...items[0], posted: "0" }],
    }],
  });
  act(() => root.render(<QueryClientProvider client={client}><GiftPurchasePage canEdit /></QueryClientProvider>));
  const [first, cancelled] = all(".gp-recent");
  const toggle = first.querySelector("[aria-expanded]");
  expect(first.textContent).toContain("【好茶】半斤（6色）、【好茶】三小盒（7色）共 13 款");
  expect(find(".gp-receipt table")).toBeNull();
  click(first);
  expect(all(".gp-receipt tbody tr")).toHaveLength(13);
  expect(toggle.getAttribute("aria-expanded")).toBe("true");
  click(toggle);
  expect(find(".gp-receipt table")).toBeNull();
  click(toggle);
  click(first);
  expect(toggle.getAttribute("aria-expanded")).toBe("false");
  click(cancelled);
  expect(cancelled.textContent).toContain("重复录入");
  expect(find(".gp-cancelled tbody").textContent).toContain("¥0.00");
  click(all(".gp-recent button").find(b => b.textContent === "撤销"));
  expect(document.querySelector('[role="dialog"]')).toBeTruthy();
  expect(toggle.getAttribute("aria-expanded")).toBe("false");
});
