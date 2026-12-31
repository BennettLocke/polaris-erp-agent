import assert from "node:assert/strict";
import test from "node:test";
import {
  aggregateStock,
  designStatus,
  groupKey,
  selectDesigns,
} from "../apps/admin/src/components/business/sales-create/design-state.ts";
import { createSalesDraftSession } from "../apps/admin/src/components/business/sales-create/sales-draft-state.ts";

test("sum design and regular demand per warehouse without changing the sales lines", () => {
  const base = { product_id: 6, unit_id: 1, warehouse_id: 2, buy_number: 60, price: 22, title: "礼盒", spec: "绿" };
  const lines = [
    base,
    { ...base, design: { version_id: "v2" } },
    { ...base, warehouse_id: 3 },
    { ...base, is_stock_item: 0 },
  ];
  assert.deepEqual(
    aggregateStock(lines, 2).map((l) => l.buy_number),
    [120, 60],
  );
  assert.equal(base.buy_number, 60);
});

test("version labels and batch keys cannot merge customers or ungrouped orders", () => {
  const item = { customer_id: 1, order_id: "a", seq: 2, previous: { seq: 1 } };
  assert.equal(designStatus(item), "V1 已开 · V2 未开");
  assert.equal(designStatus({ ...item, sales_no: "SO42" }), "已开单 · SO42");
  assert.notEqual(groupKey(item), groupKey({ ...item, order_id: "b" }));
  assert.notEqual(
    groupKey({ ...item, publish_group_id: "x" }),
    groupKey({ ...item, publish_group_id: "x", customer_id: 2 }),
  );
});

test("import persists atomically and rejects a draft changed during prefill", () => {
  const storage = new Map();
  const init = () => ({
    customerKeyword: "",
    selectedCustomer: null,
    lines: [],
    defaultWarehouseId: 2,
    lineQty: 1,
    productKeyword: "",
    createTime: "",
    payType: "wechat",
    payStatus: "paid",
  });
  const start = () =>
    createSalesDraftSession(7, init, () => ({
      getItem: (k) => storage.get(k) ?? null,
      setItem: (k, v) => storage.set(k, v),
      removeItem: (k) => storage.delete(k),
    }));
  const session = start();
  session.setField("note", "保留");
  assert.equal(session.importDesigns(init(), 0), false);
  assert.equal(session.getSnapshot().draft.note, "保留");
  const design = { order_id: "order", version_id: "version", publish_group_id: "batch" };
  const next = {
    ...init(), designRequestId: "req", selectedCustomer: { id: 6 }, confirmNewVersion: true,
    pendingDesigns: [design], note: "客户 A",
    lines: [{ product_id: 6, unit_id: 1, warehouse_id: 2, buy_number: 60, price: 22, title: "礼盒", spec: "绿", design }],
  };
  assert.ok(session.importDesigns(next, session.getRevision()));
  assert.deepEqual(start().getSnapshot().draft, next);
  const generation = session.getGeneration();
  session.reset();
  assert.equal(session.isCurrent(generation), false);
  assert.equal(storage.size, 0);
  assert.deepEqual(start().getSnapshot().draft, init());
  session.setField("selectedCustomer", { id: 7 });
  assert.deepEqual(start().getSnapshot().draft, { ...init(), selectedCustomer: { id: 7 } });
});

test("batch toggles preserve unrelated same-customer selections and replace other customers", () => {
  const [a, b, c, single] = [1, 2, 3, 4].map((version_id) => ({ customer_id: 1, version_id }));
  const other = { customer_id: 2, version_id: 5 };
  const batch = [a, b, c];
  const all = selectDesigns([single, b], batch, true);
  assert.deepEqual(all, [single, ...batch]);
  assert.deepEqual(selectDesigns(all, batch, false), [single]);
  assert.deepEqual(selectDesigns(all, [other], true), [other]);
  assert.deepEqual(selectDesigns([other], batch, true), batch);
});

test('lightbox orders members without mixing customers or changing gallery order', async () => {
  const { previewMembers } = await import('../apps/admin/src/components/business/sales-create/design-state.ts');
  const base = {customer_id:1, publish_group_id:'group'};
  const rows = [2,0,1,0].map((product_rank,i) => ({...base, product_rank, order_id:i}));
  const group = previewMembers([...rows, {...base, customer_id:2}], rows[0]);
  assert.deepEqual(group.map(d => d.order_id), [1,3,2,0]);
  assert.equal(rows[0].order_id, 0);
});
