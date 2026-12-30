import assert from "node:assert/strict";
import test from "node:test";
import { subtotal, unpack, validCost, validQty } from "../apps/admin/src/components/business/inventory/gift-math.ts";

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
