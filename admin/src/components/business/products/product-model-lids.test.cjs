const assert = require("node:assert/strict");
const {test} = require("node:test");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const ts = require("typescript");

function load(module,globals={}) {
  const exports = {};
  const source = fs.readFileSync(path.join(__dirname,module+".ts"),"utf8");
  const js = ts.transpileModule(source,{compilerOptions:{
    module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2020,
  }}).outputText;
  vm.runInNewContext(js,{exports, ...globals, require:id=>id==="@/api"?{request:globals.request}:id.startsWith(".")?load(id):require(id)});
  return exports;
}

const {identify,sampleLid,photoId,sampleImage,innerOverride} = load("product-model-lids");
const orange={name:"橙色",key:"o"}, yellow={name:"黄色",key:"y"};
const guides=[{row:orange,tone:"#F9680D"},{row:yellow,tone:"#EB9908"}];

test("automatic calibration skips open shots even when they are the only orange photos",async()=>{
  const bitmap={width:200,height:200,close(){}};
  const data=new Uint8ClampedArray(bitmap.width*bitmap.height*4);
  for(let i=0;i<data.length;i+=4)data.set([253,96,30,255],i);
  const context={drawImage(){},getImageData(){return {...bitmap,data}}};
  let requests=0;
  const {readLids}=load("product-model-lids",{
    crypto:require("node:crypto").webcrypto,TextEncoder,
    location:{href:"https://test.invalid/"},URL,AbortSignal,
    fetch:async src=>({ok:true,blob:async()=>src.pathname}),
    createImageBitmap:async name=>({...bitmap,name}),
    document:{createElement:()=>{let path;return {
      getContext:()=>({...context,drawImage:im=>{path=im.name;}}),toDataURL:()=>"data:,"+path
    };}},
    request:async(_,options)=>{
      requests++;
      const path=JSON.parse(options.body).jpeg;
      return {state:path==="/open"?"open":"closed",color:"橙色",center:path==="/edge"?[951,500]:[500,500]};
    }
  });
  const run=details=>readLids([orange],details,new AbortController().signal,()=>{});
  assert.equal((await run(["/open"])).size,0);
  const sample=(await run(["/open","/closed"])).get("o");
  assert.equal(sample.image,photoId("/closed"));
  assert.equal(sample.target,"#FD601E");
  await run(["/closed"]);
  assert.equal(requests,2);
  assert.equal((await run(["/edge"])).size,0);
  await readLids([orange],["/closed"],new AbortController().signal,()=>{},[orange,yellow]);
  assert.equal(requests,4);
});

test("the thumbnail follows the actual saved image, not SKU order or a fallback photo",()=>{
  const photos=["/open","/closed"];
  assert.equal(sampleImage(photos,photoId("/closed")),"/closed");
  assert.equal(sampleImage(photos.reverse(),photoId("/closed")),"/closed");
  assert.equal(sampleImage(["/open"],photoId("/closed")),undefined);
  assert.equal(sampleImage(photos,undefined),undefined);
});

test("only a separately configured inner material can retain a manual inner sample",()=>{
  const open={material:3,value:"#FF8822"};
  assert.equal(innerOverride(open,2,{}),undefined);
  assert.equal(innerOverride(open,2,{3:"#FF8822"}),open);
  assert.equal(innerOverride(open,3,{3:"#FF8822"}),undefined);
  assert.equal(innerOverride(open,2,{3:"#222222"}),undefined);
});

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
