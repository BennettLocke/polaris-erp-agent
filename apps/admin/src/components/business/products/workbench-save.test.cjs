const assert = require("node:assert/strict");
const { test } = require("node:test");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const ts = require("typescript");

const initial = {proof:{assetId:18, revision:5, sha256:"abc", spuId:22, visible:true, enabled:false},
  config:{sku_colors:{"5":"#FF1100"}}, skuKeys:["5"]};

function load(request) {
  const source = fs.readFileSync(path.join(__dirname,"workbench-save.ts"),"utf8");
  const code = ts.transpileModule(source, {compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2020}}).outputText;
  const exports = {};
  vm.runInNewContext(code,{exports,require:()=>({request})});
  return exports.persistWorkbench;
}

test("bag-only save leaves other drafts and their palette baseline alone", async () => {
  const bag={margins:[25,20,35,45]};
  const updated={...initial, proof:{...initial.proof,revision:6,bag}};
  const calls=[];
  const persist=load(async (url,init)=>{
    assert.equal(url,"/api/product/models/18/workbench");
    calls.push(init);
    return init.method==="POST"?updated:{...updated,config:null};
  });
  const result=await persist(initial,{bag});
  assert.deepEqual(JSON.parse(calls[0].body),{assetId:18,revision:5,sha256:"abc",spuId:22,bag});
  assert.equal(calls[1].cache,"no-store");
  assert.equal(result.proof.revision,6);
  assert.equal(result.config,initial.config);
});

test("a stale echo, conflicting readback or unavailable server cannot confirm a save",async()=>{
  const saved={...initial,proof:{...initial.proof,visible:false,revision:6}};
  await assert.rejects(load(async()=>initial)(initial,{visible:false}),/回读/);
  await assert.rejects(load(async(_,i)=>i.method?saved:initial)(initial,{visible:false}),/回读/);
  await assert.rejects(load(async(_,i)=>{if(i.method)return saved;throw Error("offline");})(initial,{visible:false}),/回读/);
});

test("save all submits a single guarded write and verifies colors as well as settings",async()=>{
  const config={sku_colors:{"5":"#442808"}};
  const updated={...initial,proof:{...initial.proof,visible:false,revision:6},config};
  let writes=0;
  const persist=load(async (_,init)=>{
    if(!init.method)return {...updated,config:initial.config};
    writes++;
    const body=JSON.parse(init.body);
    assert.equal(body.visible,false);
    assert.deepEqual(body.config,config);
    assert.deepEqual(body.previousConfig,initial.config);
    assert.deepEqual(body.skuKeys,initial.skuKeys);
    return updated;
  });
  await assert.rejects(persist(initial,{visible:false},config),/回读/);
  assert.equal(writes,1);
});
