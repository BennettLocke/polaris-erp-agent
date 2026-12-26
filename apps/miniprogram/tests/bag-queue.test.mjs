import { test } from "node:test";
import assert from "node:assert/strict";
import { jobView, productionFilters, actionRequest } from "../src/pages/orderflow/queue.js";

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
test("tea and bag use six fields, distinct keys and four steps", () => {
  const bag = jobView({line:"bag",id:1,phase:"printing",plate_no:"A02",urgent:1});
  const tea = jobView({line:"tea",id:1,phase:"waiting",bag_name:"自带"});
  assert.notEqual(bag.key,tea.key);
  assert.equal(bag.fields[5].value,"A02");
  assert.equal(tea.fields[4].value,"自带");
  assert.equal(tea.fields.length,6);
  assert.equal(bag.steps.length,4);
  assert.equal(bag.priority_text,"加急");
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

async function loadCard() {
  const { readFileSync } = await import("node:fs");
  const vue = readFileSync(new URL("../src/components/sj-order-card/sj-order-card.vue", import.meta.url), "utf8");
  const script = vue.split("<script>")[1].split("</script>")[0];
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
  assert.equal(card.computed.actionItems.call(employee)[0].label,"开始印刷");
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
    ["uv", "取消制作完成", 2, 4], ["tea", "取消接收", "unqueue", "reopen"], ["bag", "取消开始", "withdraw", "withdraw"],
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
