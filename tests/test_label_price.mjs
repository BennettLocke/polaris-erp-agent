import assert from "node:assert/strict";
import test from "node:test";
import {editLabelPrice, labelPrice, validLabelPrice} from "../apps/admin/src/components/business/sales-create/label-price.ts";

test("quantity changes only drive the label price in tier mode", () => {
  for (const tier of [5, 4]) {
    assert.equal(labelPrice(undefined, null, tier).value, tier.toFixed(2));
    assert.equal(labelPrice(undefined, 3.5, tier).value, "3.50");
    assert.equal(labelPrice({manual:"2.75"}, 3.5, tier).value, "2.75");
    assert.equal(labelPrice("tier", 3.5, tier).value, tier.toFixed(2));
    assert.equal(labelPrice({manual:""}, 3.5, tier).value, "");
  }
});

test("label price requires positive cents", () => {
  for (const value of ["", "0", "-1", "3.001", "1e3", "Infinity", "abc"]) assert.equal(validLabelPrice(value), false);
  for (const value of ["0.01", "3.5", "3.50", "4"]) assert.equal(validLabelPrice(value), true);
});

test("inline label edits keep the submitted price, amount and service metadata in sync", () => {
  const making = {project_code:"label_print", qty:25, unit:"张", note:"圆形"};
  const line = {making, product_id:0, price_source:"making", buy_number:25, price:4, making_total:100};
  assert.deepEqual(editLabelPrice(line, 3.51), {...line, price:3.51, making_total:87.75, making:{...making,unit_price:3.51}});
  const tea = {...line, making:{...making,project_code:"tea_packing_machine"}};
  assert.equal(editLabelPrice(tea, 1), tea);
});
