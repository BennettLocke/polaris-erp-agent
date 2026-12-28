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

import {groupProjects} from "../apps/admin/src/components/business/products/making-groups.ts";

test("both service pickers group legacy API order into five fixed categories", () => {
  const projects = ["pouch_hotstamp_small", "pouch_hotstamp_factory", "tea_packing_machine",
    "tea_packing_manual", "shrink_wrap", "bag_uv", "label_print", "pouch_uv", "pouch_hotstamp_small_batch"]
    .map(code=>({code}));
  const groups = groupProjects(projects);
  assert.deepEqual(groups.map(g=>g.name), ["泡袋","包茶","烫膜","提袋UV","标签"]);
  assert.deepEqual(groups[0].projects, [projects[0],projects[7],projects[8],projects[1]]);
  assert.deepEqual(groups[1].projects, projects.slice(2,4));
  assert.equal(groupProjects(projects.slice(2,4))[0].projects.length, 0);
});
