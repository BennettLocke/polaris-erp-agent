import { test } from "node:test";
import assert from "node:assert/strict";
import { progressCard, jobView, productionFilters, actionRequest, productionLines } from "../src/pages/orderflow/queue.js";

test("UV production and delivery are separate states and actions", () => {
  const job = { id: 9, line: "uv", phase: "waiting" };
  assert.equal(jobView(job).action, "制作完成");
  assert.deepEqual(actionRequest(job).data, { field: "stage", value: 4 });
  job.phase = "printing";
  assert.equal(jobView(job).action, "配送完成");
  assert.deepEqual(actionRequest(job).data, { field: "stage", value: 5 });
  assert.equal(actionRequest({...job,phase:"done"}), null);
  assert.deepEqual(productionFilters("uv").slice(1,3).map(x=>x.label), ["待制作","待配送"]);
});
test("tea and bag use six fields, distinct keys and production-specific steps", () => {
  const bag = jobView({line:"bag",id:1,phase:"printing",plate_no:"A02",urgent:1});
  const tea = jobView({line:"tea",id:1,phase:"waiting",bag_name:"自带"});
  assert.notEqual(bag.key,tea.key);
  assert.equal(bag.fields[5].value,"A02");
  assert.equal(tea.fields[4].value,"自带");
  assert.equal(tea.fields.length,6);
  assert.deepEqual(bag.steps.map(x => x.label), ["已下单","待印刷","印刷中","已完成"]);
  assert.equal(tea.steps.length,4);
  assert.equal(bag.priority_text,"加急");
});
test("production cards map to existing UV and tea endpoints and versioned bag actions", () => {
  const job = { line: "bag", id: 42, revision: 3, phase: "waiting" };
  assert.equal(jobView(job).action, "丝印完成");
  assert.deepEqual(actionRequest(job), {
    url: "/api/bag-print-orders/42/action",
    data: { revision: 3, action: "complete" },
  });
  assert.equal(actionRequest({ ...job, line: "tea" }).data.action, "queue");
  assert.equal(actionRequest({ ...job, line: "uv", phase: "printing" }).data.value, 5);
  assert.equal(jobView({ ...job, phase: "done" }).action, "");
});

async function loadCard() {
  const { readFileSync } = await import("node:fs");
  const vue = readFileSync(new URL("../src/components/sj-order-card/sj-order-card.vue", import.meta.url), "utf8");
  const script = vue.split("<script>")[1].split("</script>")[0]
    .replace("../../utils/image.js", new URL("../src/utils/image.js", import.meta.url).href);
  const { default: card } = await import("data:text/javascript," + encodeURIComponent(script));
  return card;
}

test("shared card gives customers only preview and support, no urgency or workshop notes", async () => {
  const card = await loadCard();
  const order = jobView({ id: 1, line: "bag", phase: "waiting", urgent: 1, note: "内部" });
  const customer = {role:"customer", canEdit:true, designImageUrl:"art", order};
  assert.deepEqual(card.computed.actionItems.call(customer).map(item => item.label), ["查看设计稿","联系客服"]);
  assert.equal(card.computed.priorityText.call(customer), "");
  assert.equal(card.computed.remarkText.call(customer), "");
  const employee = {role:"employee", canEdit:true, order};
  assert.equal(card.computed.actionItems.call(employee)[0].label,"丝印完成");
  assert.equal(card.computed.canDeliveryDone.call({canEdit:true,flowLevel:2}), false);
});

test("card rejects internal UV hashes and UUIDs even when several aliases contain them", async () => {
  const { computed } = await loadCard();
  const display = row => computed.orderNo.call({ order: jobView({line:"uv",phase:"waiting", ...row}) });
  const hash = "6ef2ef852dcd7c596715dc4118b5bc408699bd37";
  for (const id of [hash, "A".repeat(24), "WF" + "a".repeat(64), "WF" + "b".repeat(32),
    "e3d068aa-1b2a-41a5-b372-04543f288705", "1234567890123"]) {
    assert.equal(display({id, order_no:id, orderNo:id, code:id}), "");
    assert.equal(display({id, order_no:id, code:"UV-261226-01"}), "UV-261226-01");
    assert.equal(display({id:562, order_no:id}), "562");
  }
  for (const code of ["TD-261226-01", "BC20261226ABCD123456", "123456789012"]) {
    assert.equal(display({order_no:code, id:562}), code);
  }
});

test("card removes decimal padding without rounding or dropping units", async () => {
  const { computed } = await loadCard();
  for (const [qty, expected] of [["10.000","10"],["10.500","10.5"],["0.025","0.025"],["10.5","10.5"],[0,"0"],["12盒","12盒"]]) {
    assert.equal(computed.orderQuantity.call({order:{qty}}), expected);
  }
});

test("only employees see a one-step undo for each active and completed job", async () => {
  const { computed } = await loadCard();
  for (const [line, label, back, reopen] of [
    ["uv", "取消制作完成", 2, 4], ["tea", "取消接收", "unqueue", "reopen"],
  ]) {
    assert.equal(actionRequest({ line, phase: "waiting" }, true), null);
    for (const phase of ["printing", "done"]) {
      const order = jobView({ id: 3, revision: 9, line, phase });
      const buttons = role => computed.actionItems.call({ role, order, canEdit: true });
      assert.equal(buttons("employee")[0].label, phase === "done" ? "取消完成" : label);
      assert.deepEqual(buttons("customer").map(x => x.event), ["detail", "contact"]);
      const { data } = actionRequest(order, true);
      assert.equal(data.value ?? data.action, phase === "done" ? reopen : back);
      if (line !== "uv") assert.equal(data.revision, 9);
    }
  }
});

test("rollback requires scope and confirmation before posting, then refreshes counts", async () => {
  const { readFileSync } = await import("node:fs");
  const vue = readFileSync(new URL("../src/pages/orderflow/index.vue", import.meta.url), "utf8");
  const methods = vue.slice(vue.indexOf("    rollback(job)"), vue.indexOf("    async loadProduction"));
  const events = [];
  const page = Function("actionRequest", "request", "uni", "return ({" + methods + "})")(
    actionRequest, url => events.push(url), { showToast() {}, showModal: () => ({ confirm: page.accept }) }
  );
  page.reload = n => events.push(n);
  const job = jobView({ id: 1, line: "uv", phase: "done" });
  page.workCenter = { scopes: ["tea"] };
  page.accept = true;
  await page.rollback(job);
  page.workCenter.scopes = ["uv"];
  page.accept = false;
  await page.rollback(job);
  assert.deepEqual(events, []);
  page.accept = true;
  await page.rollback(job);
  assert.deepEqual(events, ["/api/workflow/orders/1/status", 1]);
});

test("screen print goes directly to done and back, with printing preserved", async () => {
  const { computed } = await loadCard();
  for (const phase of ["waiting", "printing", "done"]) {
    const order = jobView({id:1, line:"bag", phase, revision:8});
    const done = phase === "done";
    const buttons = computed.actionItems.call({role:"employee", canEdit:true, order});
    assert.deepEqual(buttons.map(x => x.label), phase === "printing" ? ["撤回印刷","丝印完成"] : [done ? "取消完成" : "丝印完成"]);
    assert.equal(order.progress_level, done ? 4 : phase === "printing" ? 3 : 2);
    assert.deepEqual(actionRequest(order, done).data, {revision:8, action:done ? "withdraw" : "complete"});
  }
  assert.deepEqual(productionFilters("bag").map(x => x.label), ["全部", "待印刷", "印刷中", "加急", "已完成"]);
});

test("line tabs have labels only and single-line roles skip them", async () => {
  const tabs = productionLines(["uv","tea","bag"]);
  assert.deepEqual(tabs.map(x => x.label), ["全部","礼盒UV","提袋丝印","包茶"]);
  assert.ok(tabs.every(tab => !("badge" in tab)));
  assert.deepEqual(productionLines(["bag"]), []);
  const { readFileSync } = await import("node:fs");
  const template = readFileSync(new URL("../src/components/sj-order-page/sj-order-page.vue", import.meta.url), "utf8");
  assert.doesNotMatch(template, /line-count|item\.badge/);
});

test("initial production load and each line switch request all, even after history", async () => {
  const { readFileSync } = await import("node:fs");
  const vue = readFileSync(new URL("../src/pages/orderflow/index.vue", import.meta.url), "utf8");
  const methods = vue.slice(vue.indexOf("    async loadIdentity()"), vue.indexOf("    updatePermissions()"))
    + vue.slice(vue.indexOf("    changeLine(line)"), vue.indexOf("    loadMore()"));
  const scopes = ["uv", "tea", "bag"];
  const page = Function("getAuthState", "request", "productionCenter", "return ({" + methods + "})")(
    () => ({token:"test"}), async () => ({role:"designer"}), () => ({ scopes })
  );
  Object.assign(page, {
    loadVersion:0, clearOrders(){}, clearInventory(){}, updatePermissions(){},
    applyStoredKeyword:()=>false, reload:()=>[page.line,page.activeStatus],
  });
  assert.deepEqual(await page.loadIdentity(), ["all","all"]);
  for (const line of [...scopes, "all"]) {
    page.activeStatus = "done";
    assert.deepEqual(page.changeLine(line), [line,"all"]);
  }
});

test("combined cards dispatch the child id and revision, while customer tracks are read only", () => {
  const row = {line:'uv', id:8, phase:'partial', overall_status:'partial', lines:[
    {line:'uv', id:8, phase:'done'}, {line:'bag', id:16, revision:4, phase:'printing'},
  ]};
  const [uv, bag] = progressCard(row, true).tracks;
  assert.equal(actionRequest(uv, true).data.value, 4);
  assert.deepEqual(actionRequest(bag), {url:'/api/bag-print-orders/16/action',data:{revision:4, action:'complete'}});
  assert.equal(actionRequest(bag, true).data.action, 'withdraw');
  const customer = progressCard(row);
  assert.equal(customer.tracks[1].steps.find(x=>x.current).label, '印刷中');
  assert.ok(customer.tracks.every(x=>!x.action && !x.rollback));
  row.lines[1] = {line:'bag', phase:'missing', id:null};
  const missing = progressCard(row, true).tracks[1];
  assert.equal(missing.steps[0].label, '待核');
  assert.equal(actionRequest(missing), null);
});

test("standalone bags and tea remain labeled and tea actions preserve revision", () => {
  assert.equal(progressCard({line:'bag', standalone:true, phase:'waiting'},true).lineLabel,'纯丝印单');
  for (const [phase,next,back] of [['waiting','queue'],['printing','complete','unqueue'],['done',null,'reopen']]) {
    const card = progressCard({line:'tea',id:5,revision:7,phase}, true);
    assert.equal(card.lineLabel,'包茶工单');
    const job = card.tracks[0];
    for (const [undo, action] of [[false,next],[true,back]]) {
      const request = actionRequest(job, undo);
      if (!action) assert.equal(request,null);
      else {
        assert.equal(request.url,'/api/tea-orders/5/action');
        assert.equal(request.data.revision,7);
        assert.equal(request.data.action,action);
      }
    }
  }
});

test("delivered UV cannot mark a customer order complete while printing continues", async () => {
  const {normalizeOrderFlow, filterWorkflowOrdersByStatus} = await import('../src/utils/order.js');
  const raw = {id:4, is_delivered:1, overall_status:'partial', overall_label:'部分完成 1/2',
    lines:[{line:'uv', phase:'done'}, {line:'bag', phase:'printing'}]};
  const {workflows} = normalizeOrderFlow({workflows:[raw], workflow_total:31});
  assert.equal(filterWorkflowOrdersByStatus(workflows, 'done').length, 0);
  assert.equal(progressCard(workflows[0]).tracks[1].steps[1].current, true);
});

test("full-width artwork uses an OSS thumbnail and opens the unmodified original", async () => {
  const { computed, methods } = await loadCard();
  const original = "https://img.513sjbz.com/design.png?v=2#front";
  const thumbnail = designImageUrl => computed.designThumbnail.call({ designImageUrl });
  assert.equal(thumbnail(original), "https://img.513sjbz.com/design.png?v=2&x-oss-process=image/resize,w_800/quality,q_85/format,webp#front");
  for (const url of [thumbnail(original), "https://img.513sjbz.com.evil.test/a.png",
    "https://img.513sjbz.com/a.png?Signature=abc", "/static/art.png"]) {
    assert.equal(thumbnail(url), url);
  }
  const calls = [];
  const previous = globalThis.uni;
  globalThis.uni = { previewImage: options => calls.push(options) };
  try {
    methods.previewDesign.call({designImageUrl: original});
    methods.previewDesign.call({designImageUrl: ""});
    assert.deepEqual(calls, [{urls:[original], current:original}]);
  } finally {
    globalThis.uni = previous;
  }
});

test("only orders with artwork reserve a full-width aspectFit panel above the tracks", async () => {
  const { readFileSync } = await import("node:fs");
  const vue = readFileSync(new URL("../src/components/sj-order-card/sj-order-card.vue", import.meta.url), "utf8");
  const { computed } = await loadCard();
  for (const line of ["tea", "uv", "bag"]) {
    const order = progressCard({line, id:1, phase:"waiting"}, true);
    assert.equal(computed.designImageUrl.call({order}), "");
  }
  assert.match(vue, /v-if="designImageUrl" class="work-art" @tap.stop="previewDesign"[\s\S]*?:src="designThumbnail" mode="aspectFit"[\s\S]*?设计稿[\s\S]*?track in order.tracks/);
  assert.match(vue, /\.work-art \{[^}]*width: 100%;[^}]*height: 320rpx;/);
});
