import assert from "node:assert/strict";
import test from "node:test";

import { createSalesDraftSession, salesDraftStorageKey } from "../apps/admin/src/components/business/sales-create/sales-draft-state.ts";

function memoryStorage() {
  const values = new Map();
  return {
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => values.set(key, value),
    removeItem: (key) => values.delete(key)
  };
}

const defaults = () => ({
  selectedCustomer: null, customerKeyword: "", productKeyword: "", lines: [],
  defaultWarehouseId: 2, lineQty: 1, createTime: "2026-10-27T10:00",
  payStatus: "paid", payType: "wechat"
});
const line = { product_id: 1046, spu_id: 100, unit_id: 1, title: "喜悦半斤", spec: "红色", buy_number: 24, price: 20, warehouse_id: 1, price_source: "manual_override" };
const session = (storage, account = 7) => createSalesDraftSession(account, defaults, () => storage);

test("restores customer, lines, manual prices, warehouse and payment after refresh", () => {
  const storage = memoryStorage();
  const first = session(storage);
  first.setField("selectedCustomer", { id: 3, name: "齐唯" });
  first.setField("customerKeyword", "齐唯");
  first.setField("lines", [line, { ...line, product_id: 1047, spec: "黄色", buy_number: 6 }]);
  first.setField("productKeyword", "喜悦");
  first.setField("defaultWarehouseId", 1);
  first.setField("lineQty", 2.5);
  first.setField("payStatus", "monthly");
  first.setField("payType", "monthly");
  assert.deepEqual(session(storage).getSnapshot().draft, first.getSnapshot().draft);
  assert.equal(session(storage).getSnapshot().hasDraft, true);
});

test("a saved draft and user edits win over late default customer and warehouse responses", () => {
  const storage = memoryStorage();
  const first = session(storage);
  const revision = first.getRevision();
  first.setField("lines", [line]);
  first.setField("selectedCustomer", { id: 3, name: "齐唯" });
  first.initialize({ selectedCustomer: { id: 1, name: "散客" }, defaultWarehouseId: 2 }, revision);
  const restored = session(storage);
  restored.initialize({ defaultWarehouseId: 2 }, restored.getRevision());
  assert.equal(restored.getSnapshot().draft.selectedCustomer.id, 3);
  assert.equal(restored.getSnapshot().draft.lines[0].price, 20);
  assert.equal(restored.getSnapshot().draft.lines[0].warehouse_id, 1);
});

test("defaults do not create a persisted draft; clear invalidates in-flight defaults", () => {
  const storage = memoryStorage();
  const current = session(storage);
  current.initialize({ defaultWarehouseId: 1 }, current.getRevision());
  assert.equal(storage.getItem(salesDraftStorageKey(7)), null);
  const oldRevision = current.getRevision();
  current.reset();
  current.initialize({ selectedCustomer: { id: 1, name: "散客" } }, oldRevision);
  assert.equal(current.getSnapshot().draft.selectedCustomer, null);
});

test("submission failure keeps the draft; successful reset clears it even while page is away", () => {
  const storage = memoryStorage();
  const current = session(storage);
  current.setField("lines", [line]);
  current.setSubmitting(true);
  current.setSubmitting(false);
  assert.equal(session(storage).getSnapshot().draft.lines.length, 1);
  current.setSubmitting(true);
  current.reset({ ...current.getSnapshot().draft, lines: [] });
  current.setSubmitting(false);
  assert.equal(storage.getItem(salesDraftStorageKey(7)), null);
  assert.equal(session(storage).getSnapshot().draft.lines.length, 0);
});

test("submitting locks edits so an old request cannot clear newer form contents", () => {
  const current = session(memoryStorage());
  current.setField("lines", [line]);
  current.setSubmitting(true);
  current.setField("lines", []);
  assert.equal(current.getSnapshot().draft.lines.length, 1);
  assert.equal(current.getSnapshot().submitting, true);
});

test("an uncertain purchase or sale locks the draft until explicitly reviewed, including after refresh", () => {
  const storage = memoryStorage();
  const current = session(storage);
  current.setField("lines", [line]);
  current.setSubmitting(true);
  current.requireSubmissionReview();
  current.setSubmitting(false);
  current.setField("lines", []);
  assert.equal(current.getSnapshot().needsSubmissionReview, true);
  assert.equal(current.getSnapshot().draft.lines.length, 1);
  const restored = session(storage);
  assert.equal(restored.getSnapshot().needsSubmissionReview, true);
  restored.acknowledgeSubmissionReview();
  restored.setField("lines", []);
  assert.equal(restored.getSnapshot().draft.lines.length, 0);
  current.endSession();
  current.requireSubmissionReview();
  assert.equal(storage.getItem(salesDraftStorageKey(7)), null);
});

test("different accounts and different tab storage do not overwrite each other", () => {
  const tab = memoryStorage();
  session(tab, 7).setField("lines", [line]);
  assert.equal(session(tab, 8).getSnapshot().draft.lines.length, 0);
  assert.equal(session(memoryStorage(), 7).getSnapshot().draft.lines.length, 0);
  session(tab, 8).setField("productKeyword", "墨香");
  session(tab, 7).reset();
  assert.equal(session(tab, 8).getSnapshot().draft.productKeyword, "墨香");
});

test("corrupt, mismatched account, obsolete version and invalid numeric data reset safely", () => {
  for (const corrupt of ["{broken", "null", JSON.stringify({ version: 99 }),
    JSON.stringify({ version: 1, accountId: 8, draft: defaults() }),
    JSON.stringify({ version: 1, accountId: 7, draft: { ...defaults(), lines: [{ ...line, buy_number: -1 }] } })]) {
    const storage = memoryStorage();
    storage.setItem(salesDraftStorageKey(7), corrupt);
    assert.deepEqual(session(storage).getSnapshot().draft, defaults());
    assert.equal(storage.getItem(salesDraftStorageKey(7)), null);
  }
});

test("blocked storage keeps a working in-memory draft and exposes a warning", () => {
  const current = createSalesDraftSession(7, defaults, () => { throw new Error("blocked"); });
  current.setField("lines", [line]);
  assert.equal(current.getSnapshot().draft.lines.length, 1);
  assert.equal(current.getSnapshot().storageAvailable, false);
  assert.doesNotThrow(() => current.reset());
});

test("quota failures do not break editing or overwrite the latest valid quantity", () => {
  const storage = memoryStorage();
  storage.setItem = () => { throw new Error("quota"); };
  const current = session(storage);
  current.setField("lines", [line]);
  current.setField("lineQty", 24);
  assert.equal(current.getSnapshot().draft.lineQty, 24);
  assert.equal(current.getSnapshot().storageAvailable, false);
});

test("subscriptions see the latest snapshot and can unsubscribe", () => {
  const current = session(memoryStorage());
  let changes = 0;
  const stop = current.subscribe(() => changes++);
  current.setField("lines", [line]);
  stop();
  current.setField("lineQty", 2);
  assert.equal(changes, 1);
  assert.equal(current.getSnapshot().draft.lineQty, 2);
});

test("logout clears only this account and late callbacks cannot rewrite a new login's draft", () => {
  const storage = memoryStorage();
  const old = session(storage);
  old.setField("lines", [line]);
  old.endSession();
  assert.equal(storage.getItem(salesDraftStorageKey(7)), null);
  const nextLogin = session(storage);
  nextLogin.setField("productKeyword", "墨香");
  old.setField("lines", [line]);
  old.reset();
  old.initialize({ selectedCustomer: { id: 1, name: "散客" } }, old.getRevision());
  assert.equal(session(storage).getSnapshot().draft.productKeyword, "墨香");
  assert.equal(session(storage).getSnapshot().draft.lines.length, 0);
});

test("clearing or logout invalidates asynchronous work from the old draft", () => {
  const current = session(memoryStorage());
  const before = current.getGeneration();
  assert.equal(current.isCurrent(before), true);
  current.reset();
  assert.equal(current.isCurrent(before), false);
  const afterClear = current.getGeneration();
  current.endSession();
  assert.equal(current.isCurrent(afterClear), false);
});

test("refresh during submission requires review instead of silently enabling another order", () => {
  const storage = memoryStorage();
  const current = session(storage);
  current.setField("lines", [line]);
  current.setSubmitting(true);
  const refreshed = session(storage);
  assert.equal(refreshed.getSnapshot().submitting, false);
  assert.equal(refreshed.getSnapshot().needsSubmissionReview, true);
  refreshed.setField("lines", []);
  assert.equal(refreshed.getSnapshot().draft.lines.length, 1);
  refreshed.acknowledgeSubmissionReview();
  refreshed.setField("lineQty", 2);
  assert.equal(session(storage).getSnapshot().needsSubmissionReview, false);
  assert.equal(session(storage).getSnapshot().draft.lineQty, 2);
});

test("restores mixed goods and factory lines including plate fee without a stock SKU", () => {
  const storage = memoryStorage();
  const factory = {product_id:0, unit_id:1, warehouse_id:2, title:"厂家烫金泡袋", spec:"松针绿",
    making:{project_code:"pouch_hotstamp_factory",bag_style:"side_seal",color_name:"松针绿",qty:5000,sides:2},
    buy_number:5000, price:.28, making_total:1600};
  session(storage).setField("lines", [line, factory]);
  assert.deepEqual(session(storage).getSnapshot().draft.lines,[line, factory]);
});


test("restores inclusive making prices with independent stock and pricing SKUs", () => {
  const storage = memoryStorage();
  const small = {product_id:6, is_stock_item:1, unit_id:1, warehouse_id:2, title:"小机器烫金泡袋", spec:"朱红",
    making:{project_code:"pouch_hotstamp_small",bag_style:"center_seal",color_name:"朱红",qty:500,sides:2},
    buy_number:500, price:.75, making_total:375};
  const factory = {product_id:788, is_stock_item:0, unit_id:1, warehouse_id:2, title:"厂里烫金泡袋", spec:"松针绿",
    making:{project_code:"pouch_hotstamp_factory",bag_style:"side_seal",color_name:"松针绿",qty:5000,sides:2},
    buy_number:5000, price:.36, making_total:1800};
  session(storage).setField("lines", [line, small, factory]);
  assert.deepEqual(session(storage).getSnapshot().draft.lines,[line, small, factory]);
});

test("restores fractional tea quantities and notes without a product", () => {
  const storage = memoryStorage();
  const tea = {product_id:0, unit_id:1, unit_name:"斤", warehouse_id:2, title:"包茶", spec:"分装",
    making:{project_code:"tea_packing_machine", unit:"斤", note:"分装", qty:0.5},
    buy_number:0.5, price:3, making_total:1.5, is_stock_item:0};
  session(storage).setField("lines", [tea]);
  assert.deepEqual(session(storage).getSnapshot().draft.lines, [tea]);
});

test("pouch drafts restore both original 15cm keys alongside the four new service styles", () => {
  const storage = memoryStorage();
  const codes = ["center_seal","side_seal","center_seal_11cm","side_seal_11cm","center_seal_13cm_wide","side_seal_13cm_wide"];
  const lines = codes.map(bag_style => ({
    ...line, product_id:0, spec:bag_style, price_source:"making", making_total:560, buy_number:1000, price:0.56,
    making:{ project_code:"pouch_hotstamp_factory", bag_style, sides:2, qty:1000, color_name:"" }
  }));
  session(storage).setField("lines", lines);
  assert.deepEqual(session(storage).getSnapshot().draft.lines, lines);
});
