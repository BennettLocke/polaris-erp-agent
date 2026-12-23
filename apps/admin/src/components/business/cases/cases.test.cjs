const assert = require("node:assert/strict");
const { test } = require("node:test");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const ts = require("typescript");

function load(file, globals = {}) {
  const source = fs.readFileSync(path.resolve(__dirname, file), "utf8");
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 }
  });
  const exports = {};
  vm.runInNewContext(outputText, { exports, Error, FormData, URLSearchParams, ...globals });
  return exports;
}

const { pickFiles, draftQueue, selectPage, runBatch } = load("case-helpers.ts");

test("file validation accepts the inclusive size limit and counts only valid files toward 50", () => {
  const max = 50 * 1024 * 1024;
  const files = ["JPG", "jpeg", "png", "webp", "EPS"].map(ext => ({ name: "样稿." + ext, size: max }));
  const result = pickFiles([
    { name: "a.gif", size: 1 }, { name: "b.eps", size: max + 1 }, { name: "c.png", size: 0 }, ...files
  ], 50);
  assert.deepEqual(Array.from(result.accepted), files);
  assert.equal(result.errors.length, 3);
  const overflow = pickFiles(Array(51).fill(files[0]), 50);
  assert.equal(overflow.accepted.length, 50);
  assert.equal(overflow.errors.length, 1);
  assert.equal(pickFiles(files, 1).accepted.length, 1);
});

function job(key, events) {
  return {
    key, file: key,
    start: () => events.push("start:" + key),
    ready: draft => events.push("ready:" + draft.draft_id),
    fail: msg => events.push(msg)
  };
}

test("queue runs one upload at a time, continues after failure and retries only the failed job", async () => {
  const events = [];
  let fail = true;
  const queue = draftQueue(async key => {
    if (key === 1 && fail) throw new Error("转换失败");
    return { draft_id: key };
  }, id => events.push("discard:" + id));
  const processing = queue.add(job(1, events));
  queue.add(job(2, events));
  assert.deepEqual(events, ["start:1"]);
  await processing;
  fail = false;
  await queue.add(job(1, events));
  queue.committed(2);
  queue.clear();
  queue.clear();
  assert.deepEqual(events, ["start:1", "转换失败", "start:2", "ready:2", "start:1", "ready:1", "discard:1"]);
});

test("cancel removes ready drafts, skips pending files and discards late results", async () => {
  const events = [];
  let finish;
  const queue = draftQueue(key => key === 1 ? Promise.resolve({ draft_id: 1 }) :
    new Promise(resolve => { finish = resolve; }), id => events.push("discard:" + id));
  await queue.add(job(1, events));
  const processing = queue.add(job(2, events));
  queue.add(job(3, events));
  queue.clear();
  finish({ draft_id: 2 });
  await processing;
  assert.deepEqual(events, ["start:1", "ready:1", "start:2", "discard:1", "discard:2"]);
});

test("removing a replacement ignores its late preview without losing its successor", async () => {
  const events = [];
  const queue = draftQueue(async key => ({ draft_id: key }), id => events.push("discard:" + id));
  const processing = queue.add(job(5, events));
  queue.remove(5);
  queue.add(job(6, events));
  await processing;
  assert.deepEqual(events, ["start:5", "discard:5", "start:6", "ready:6"]);
});

test("page selection deduplicates ids; partial saves retain only failures for retry", async () => {
  const [a, b, c] = [1, 2, 3].map(id => ({ id }));
  const selected = selectPage([a, b], [b, c], true);
  assert.deepEqual(Array.from(selected), [a, b, c]);
  assert.deepEqual(Array.from(selectPage(selected, [b, c], false)), [a]);
  const attempted = [];
  const failed = await runBatch(selected, async item => {
    attempted.push(item.id);
    if (item === b) throw new Error("保存失败");
  });
  await runBatch(failed, async ({ item }) => attempted.push(item.id));
  assert.deepEqual(attempted, [1, 2, 3, 2]);
  assert.equal(failed[0].error, "保存失败");
});

test("case requests use authenticated query, multipart drafts, JSON writes and explicit discard", async () => {
  const calls = [];
  const { caseApi } = load("../../../api.ts", { fetch: async (url, init) => {
    calls.push([init.method || "GET", url, init.body]);
    assert.equal(init.credentials, "include");
    return Response.json({ code: 0, data: { id: 1 } });
  } });
  await caseApi.categories();
  await caseApi.list("", "a & b", 2);
  const file = new File(["eps"], "sample.eps");
  await caseApi.upload(file);
  const values = { title: "案例", category_id: 4 };
  assert.equal((await caseApi.create({ ...values, draft_id: "a" })).id, 1);
  await caseApi.update(1, values);
  await caseApi.update(1, { ...values, draft_id: "b" });
  await caseApi.discard("c");
  await caseApi.delete(1);
  const category = { name: "分类", sort_order: 0, is_active: false };
  await caseApi.saveCategory(category);
  await caseApi.saveCategory(category, 4);
  await caseApi.deleteCategory(4);
  assert.deepEqual(calls.map(([method, url]) => method + " " + url), [
    "GET /api/cases/categories", "GET /api/cases?category_id=&keyword=a+%26+b&page=2&page_size=30",
    "POST /api/cases/drafts", "POST /api/cases", "PATCH /api/cases/1", "PATCH /api/cases/1",
    "DELETE /api/cases/drafts/c", "DELETE /api/cases/1", "POST /api/cases/categories",
    "PATCH /api/cases/categories/4", "DELETE /api/cases/categories/4"
  ]);
  assert.equal(calls[2][2].get("file"), file);
  assert.deepEqual(JSON.parse(calls[3][2]), { ...values, draft_id: "a" });
  assert.deepEqual(JSON.parse(calls[4][2]), values);
  assert.deepEqual(JSON.parse(calls[5][2]), { ...values, draft_id: "b" });
  assert.deepEqual(JSON.parse(calls[9][2]), category);
});

test("ZIP download sends numeric ids and rejects JSON errors even on HTTP 200", async () => {
  const { caseApi } = load("../../../api.ts", { fetch: async (url, init) => {
    assert.equal(url, "/api/cases/download");
    assert.equal(init.method, "POST");
    return JSON.parse(init.body).ids[0] === 1
      ? new Response("PK", { headers: { "Content-Type": "application/zip" } })
      : Response.json({ code: 5, msg: "无法下载" });
  } });
  assert.equal(await (await caseApi.download([1])).text(), "PK");
  await assert.rejects(caseApi.download([2]), /无法下载/);
});
