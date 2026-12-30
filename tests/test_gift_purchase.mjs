import assert from "node:assert/strict";
import test from "node:test";
import { receiptSummary, subtotal, unpack, validCost, validQty } from "../apps/admin/src/components/business/inventory/gift-math.ts";

test("gift purchase rounds each receipt line half up to cents", () => {
  assert.equal(subtotal("1", "1.005"), 101);
  assert.equal(subtotal("48", "11.1234"), 53392);
  assert.equal(subtotal("", "2"), 0);
  assert.equal(validCost("0"), false);
  assert.equal(validCost("1.23456"), false);
  assert.equal(validCost("2.3125"), true);
});
test("only positive whole cases and sets", () => {
  assert.equal(unpack("2", "24.000"), "48");
  assert.equal(unpack("", "24"), "");
  assert.equal(validQty("1.5"), false);
  assert.equal(validQty("-1"), false);
  assert.equal(validQty("0"), false);
});

test("recent receipt groups 13 variants in purchase order", () => {
  const items = Array.from({ length: 13 }, (_, i) => ({
    title: i < 6 ? "【好茶】半斤" : "【好茶】三小盒", color: String(i),
  }));
  assert.equal(receiptSummary(items), "【好茶】半斤（6色）、【好茶】三小盒（7色）");
});

test("short receipts retain colors and long receipts limit styles", () => {
  const red = { title: "【春山】半斤", color: "红色" };
  assert.equal(receiptSummary([red]), "【春山】半斤 红色");
  assert.equal(receiptSummary([red, { ...red, color: "黑色" }]), "【春山】半斤 红色、黑色");
  assert.equal(receiptSummary([red, { title: "云起", color: "蓝" }]), "【春山】半斤 红色、云起 蓝");
  for (const length of [15, 30]) {
    const items = Array.from({ length }, (_, i) => ({ title: "礼盒" + i, color: "红" }));
    assert.equal(receiptSummary(items), "礼盒0（1色）、礼盒1（1色）等");
  }
});
