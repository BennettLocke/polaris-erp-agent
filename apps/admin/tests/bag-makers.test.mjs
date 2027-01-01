import test from "node:test";
import assert from "node:assert/strict";
import { safeReturnTo } from "../src/lib/return-to.ts";
import { matches, pictureLabel } from "../src/lib/bag-queue.ts";

test("admin return targets", () => {
  for (const path of ["/admin/bag-makers", "/admin/products?q=bag#top"]) assert.equal(safeReturnTo(path), path);
  for (const path of [
    null,
    "/",
    "//example.org",
    "/admin//evil",
    "http://evil",
    "https://evil",
    "javascript:alert(1)",
    "/admin/https://evil",
    "/admin/\\evil",
    "/admin/%5cevil",
    "/admin/%252fevil",
    "/admin/../evil",
    "/admin/%2e%2e/evil",
    "/admin/login",
    "/admin/%0a",
    "/admin/%",
  ])
    assert.equal(safeReturnTo(path), "/admin");
});

test("queue filters", () => {
  const card = { listed: true, categories: [2], status: null, current_id: null };
  assert.ok(matches(card, "new", false, 2));
  assert.ok(!matches(card, "new", false, 3));
  assert.ok(!matches({ ...card, current_id: 7 }, "new", false, 0));
  assert.ok(!matches({ ...card, listed: false }, "all", false, 0));
  assert.ok(matches({ ...card, listed: false }, "all", true, 0));
  for (const status of ["pending", "tagged"]) {
    assert.ok(!matches({ ...card, status }, "new", false, 0));
    assert.ok(matches({ ...card, status }, status, false, 0));
  }
});

test("picture labels distinguish detail fallbacks from catalog covers", () => {
  assert.equal(pictureLabel("main"), "商品主图");
  assert.equal(pictureLabel("sku"), "规格图");
  assert.equal(pictureLabel("detail"), "详情图");
  assert.equal(pictureLabel(undefined), "商品图片");
});
