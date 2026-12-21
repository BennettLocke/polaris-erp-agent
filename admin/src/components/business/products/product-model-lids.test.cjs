const assert = require("node:assert/strict");
const {test} = require("node:test");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const ts = require("typescript");

function load(module) {
  const exports = {};
  const source = fs.readFileSync(path.join(__dirname,module+".ts"),"utf8");
  const js = ts.transpileModule(source,{compilerOptions:{
    module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2020,
  }}).outputText;
  vm.runInNewContext(js,{exports, require:id=>id==="@/api"?{}:id.startsWith(".")?load(id):require(id)});
  return exports;
}

const {identify,sampleLid,photoId} = load("product-model-lids");
const orange={name:"橙色",key:"o"}, yellow={name:"黄色",key:"y"};
const guides=[{row:orange,tone:"#F9680D"},{row:yellow,tone:"#EB9908"}];

test("a yellow lid labelled orange cannot displace the real orange lid in either pose",()=>{
  for(const target of ["#FD601E","#F75610"])assert.equal(identify(target,orange,guides),orange);
  for(const target of ["#F2AB23","#F3A60C"])assert.equal(identify(target,orange,guides),yellow);
});

test("a missed pose requires corroboration; ambiguous references cannot override a label",()=>{
  assert.equal(identify("#F2AB23",undefined,guides.slice(1)),undefined);
  assert.equal(identify("#F2AB23",orange,[{row:orange,tone:"#F3A60C"},{row:yellow,tone:"#F2AB23"}]),undefined);
  const blue={key:"b",name:"蓝色"};
  assert.equal(identify("#368A8F",undefined,[...guides,{row:blue,tone:"#235A5A"}]),blue);
});

test("sample coordinates are saveable and use the short dimension of a non-square image",()=>{
  const data = new Uint8ClampedArray(240*120*4);
  for(let y=0;y<120;y++)for(let x=0;x<240;x++){
    data.set(Math.hypot(x-60,y-60)<=10?[253,96,30,255]:[242,171,35,255],(240*y+x)*4);
  }
  const id=photoId("/gallery/lid.jpg");
  const s=sampleLid({data,width:240,height:120},{center:[249.8,500.1]},id);
  assert.equal(s.target,"#FD601E");
  assert.equal(s.image,id);
  assert.deepEqual([...s.center],[250,500]);
  assert.equal(s.radius,87);
  assert.notEqual(id,photoId("/gallery/other.jpg"));
});
