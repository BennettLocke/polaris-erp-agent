import assert from "node:assert/strict";
import test from "node:test";
import {initialOrderTab} from "../apps/admin/src/components/business/orders/progress.ts";

test("tea deep link only selects a permitted tab", () => {
  const tabs = [["uv"], ["tea"], ["bag"]];
  assert.equal(initialOrderTab("?line=tea", tabs), "tea");
  assert.equal(initialOrderTab("", tabs), "uv");
  assert.equal(initialOrderTab("?line=tea", [["bag"]]), "bag");
  assert.equal(initialOrderTab("?line=tea", []), undefined);
});
