const assert = require("node:assert/strict");
const { test } = require("node:test");
const fs = require("node:fs");
const vm = require("node:vm");
const ts = require("typescript");

function setup() {
  const timers = new Map();
  const exports = {};
  const source = fs.readFileSync(require.resolve("./gift-progress.ts"), "utf8");
  vm.runInNewContext(ts.transpileModule(source, {
    compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2020},
  }).outputText, {
    exports, document:{hidden:false}, AbortController,
    setTimeout(fn,delay){timers.set(delay,fn);return delay},
    clearTimeout(delay){timers.delete(delay)},
  });
  return {...exports,timers};
}

test("slow GET completes before the next 3.5 second interval starts", async()=>{
  const {taskPoller,timers}=setup();
  const pending=[], applied=[];
  const poller=taskPoller(()=>new Promise(resolve=>pending.push(resolve)),v=>applied.push(v),assert.fail);
  const first=poller.refresh();
  assert.equal(poller.refresh(),first);
  assert.equal(pending.length,1);
  assert.equal(timers.has(3500),false);
  pending[0]("slow");
  await first;
  assert.deepEqual(applied,["slow"]);
  timers.get(3500)();
  assert.equal(pending.length,2);
  const second=poller.refresh();
  poller.stop();
  pending[1]("late");
  await second;
  assert.deepEqual(applied,["slow"]);
  assert.equal(timers.size,0);
});

test("post-change refresh queues one fresh GET and ignores the stale response",async()=>{
  const {taskPoller}=setup();
  const pending=[], applied=[];
  const poller=taskPoller(()=>new Promise(resolve=>pending.push(resolve)),v=>applied.push(v),assert.fail);
  poller.refresh();
  const changed=poller.refresh(true);
  assert.equal(pending.length,1);
  pending[0]("stale");
  await new Promise(setImmediate);
  pending[1]("published");
  await changed;
  assert.deepEqual(applied,["published"]);
  poller.stop();
});

test("task and card labels distinguish queue, partial progress, errors and verification",()=>{
  const {taskStatus,photoStatus}=setup();
  const data={photos:[],progress:{done:7,total:24}};
  assert.equal(taskStatus({status:"reading",data}),"识别中 7/24");
  assert.equal(taskStatus({status:"checking",data}),"复核中 7/24");
  assert.equal(taskStatus({status:"publishing",data}),"发布中");
  assert.equal(photoStatus("queued",{}),"排队中");
  assert.equal(photoStatus("reading",{}),"识别中");
  assert.equal(photoStatus("reading",{state:"打开",raw:{颜色:"红"}}),"打开 · 红");
  assert.equal(photoStatus("failed",{}),"已失败");
  assert.match(photoStatus("review",{error:"请求超时"}),/识别失败.*请求超时/);
});
