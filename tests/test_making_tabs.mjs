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

import {factoryColors, factoryPriceWarning} from "../apps/admin/src/components/business/products/pouch-print.ts";

test("factory quotes require a positive price for the selected ink count", () => {
  const legacy = {min_qty:1000, unit_price:.56};
  const [single, double, triple] = factoryColors;
  assert.equal(factoryPriceWarning(legacy, single), "");
  for (const option of [double, triple]) {
    for (const price of [undefined, 0, -1]) {
      assert.ok(factoryPriceWarning({...legacy, [option.field]:price}, option).includes(option.label));
    }
  }
  assert.equal(factoryPriceWarning({...legacy, triple_color_price:.72}, triple), "");
  assert.match(factoryPriceWarning({...legacy, triple_color_price:.72}, double), /双色/);
});

import {matchesBlank, styleLabels} from "../apps/admin/src/components/business/products/pouch-print.ts";

test("settings keep both historical choices and show all bound models including disabled styles", () => {
  const labels = styleLabels({pouch_spu_29:{label:"18CM 中封泡袋"},pouch_spu_39:{label:"四边封泡袋"}});
  assert.deepEqual(labels, {center_seal:"15CM 中封泡袋",side_seal:"15CM 侧封泡袋",
    pouch_spu_29:"18CM 中封泡袋",pouch_spu_39:"四边封泡袋"});
});

test("generic blanks work for both seals while model bindings stay specific", () => {
  const skus = [{id:401, bag_style:""}, {id:6, bag_style:"center_seal"}];
  for (const style of ["center_seal", "side_seal"]) {
    assert.equal(matchesBlank(skus, 401, style), true);
    assert.equal(matchesBlank(skus, 6, style), style === "center_seal");
    assert.equal(matchesBlank(skus, 999, style), false);
  }
});

test("six pouch choices retain historical keys and model dimensions independently of object key order", () => {
  const models = Object.fromEntries(["side_seal_13cm_wide","center_seal_13cm_wide","side_seal_11cm","center_seal_11cm"]
    .map((key,i)=>[key,{label:"model "+i,dimensions_mm:[52,20,i<2?130:110],seal_style:key.split("_")[0]+"_seal"}]));
  assert.deepEqual(Object.keys(styleLabels(models)),["center_seal","side_seal","center_seal_11cm","side_seal_11cm",
    "center_seal_13cm_wide","side_seal_13cm_wide"]);
});

test("pouch choices preserve configured order and labels, including a historical selection", () => {
  const models = {center_seal:{label:"新名称", sort_order:2}, custom:{label:"四边封", sort_order:1}};
  const labels = styleLabels(models);
  assert.deepEqual(Object.keys(labels).slice(0,2), ["custom","center_seal"]);
  assert.equal(labels.center_seal, "新名称");
});
