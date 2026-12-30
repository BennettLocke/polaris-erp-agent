import assert from "node:assert/strict";
import test from "node:test";
import { orderNote, salesNoteFields } from "../apps/admin/src/components/business/sales-note.ts";

test("create submits the multiline draft and price edit restores it", () => {
  const note = "礼卡 <>&\"'\n送仓库";
  assert.deepEqual(salesNoteFields(note), { note });
  assert.equal(orderNote({ note }), note);
  assert.equal(orderNote(null), "");
});

test("price-only saves omit note, edits include it and clearing is explicit", () => {
  assert.deepEqual(salesNoteFields("原备注", "原备注"), {});
  assert.deepEqual(salesNoteFields("", ""), {});
  assert.deepEqual(salesNoteFields("新备注", "原备注"), { note: "新备注" });
  assert.deepEqual(salesNoteFields("", "原备注"), { note: "" });
});
