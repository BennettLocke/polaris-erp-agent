import { test } from "node:test";
import assert from "node:assert/strict";
import { jobView, queueTiles, actionRequest } from "../src/pages/orderflow/queue.js";

test("queue includes empty lines and urgent total", () => {
  const tiles = queueTiles([
    { line: "bag", pending: 3, urgent: 2 },
    { line: "tea", pending: 1, urgent: 0 },
  ]);
  assert.deepEqual(
    tiles.map((x) => x.pending),
    [4, 0, 1, 3],
  );
  assert.equal(tiles[0].urgent, true);
});
test("production cards map to existing UV and tea endpoints and versioned bag actions", () => {
  const job = { line: "bag", id: 42, revision: 3, phase: "waiting" };
  assert.equal(jobView(job).action, "开始印刷");
  assert.deepEqual(actionRequest(job), {
    url: "/api/bag-print-orders/42/action",
    data: { revision: 3, action: "start" },
  });
  assert.equal(actionRequest({ ...job, line: "tea" }).data.action, "queue");
  assert.equal(actionRequest({ ...job, line: "uv", phase: "printing" }).data.value, 5);
  assert.equal(jobView({ ...job, phase: "done" }).action, "");
});
