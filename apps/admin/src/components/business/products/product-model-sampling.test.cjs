const assert = require("node:assert/strict");
const { test } = require("node:test");
const fs = require("node:fs");
const ts = require("typescript");
const path = require("node:path");
const vm = require("node:vm");
const lib = {};
vm.runInNewContext(ts.transpileModule(fs.readFileSync(path.join(__dirname,"product-model-sampling.ts"),"utf8"), {
  compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2020}
}).outputText,{exports:lib});

function photo(pixel) {
  const data = new Uint8ClampedArray(100*100*4);
  for (let y=0;y<100;y++) for(let x=0;x<100;x++) data.set([...pixel(x,y),255],(100*y+x)*4);
  return {data,width:100,height:100};
}
test("coffee lid is measured separately from a dark coffee background",()=>{
  const sample=photo((x,y)=>x>18 && x<84 && y>16 && y<68?[110,84,77]:[86,51,41]);
  const result=lib.extract(sample,"咖色");
  assert.equal(result.main,"#6E544D");
  assert.equal(result.uncertain,false);
});
test("second box touching two edges does not make the body a background",()=>{
  const sample=photo((x,y)=>(x>18 && x<84 && y>26 && y<70 || x>75 && y<20)?[246,175,34]:[86,51,41]);
  assert.equal(lib.extract(sample,"黄色").main,"#F6AF22");
  assert.throws(()=>lib.extract(sample,"蓝色"));
});
test("eyedropper averages clipped neighborhoods and rejects transparent pixels",()=>{
  const sample=photo(()=>[120,88,54]);
  sample.data[0]=136;
  assert.equal(lib.samplePoint(sample,0,0),"#795836");
  sample.data.fill(0);
  assert.throws(()=>lib.samplePoint(sample,50,50));
});
test("irrelevant background and lining pixels cannot affect the rendering solver",()=>{
  const frame = color => {
    const buffer = new Uint8Array(4000).fill(180);
    const channels=lib.rgb(color).map(v=>Math.round(v*.75));
    for(let i=0;i<400;i+=4) buffer.set(channels,i);
    return buffer;
  };
  const mask=lib.calibrationMask(frame("#000000"),frame("#ffffff"));
  assert.ok(mask.length && mask.every(i=>i<400));
  const best=lib.matchRender("#904830",mask,frame);
  assert.ok(best.error<3);
  assert.notEqual(best.value,"#904830");
  assert.throws(()=>lib.calibrationMask(frame("#000000"),frame("#000000")));
});
test("unreachable main tone considers only similar photo colors, never distant highlights",()=>{
  const tried=[];
  const result=lib.matchPhoto({main:"#F3AC1D",light:"#FAC22F",dark:"#8A4000"},target=>{
    tried.push(target);return {value:target,error:target==="#F3AC1D"?34:22};
  });
  assert.deepEqual(tried,["#F3AC1D","#FAC22F"]);
  assert.equal(result.target,"#FAC22F");
});
test("a target outside the renderable range keeps its smallest measured error",()=>{
  const frame = () => new Uint8Array(4).fill(50);
  const best=lib.matchRender("#FFFFFF",[0],frame);
  assert.ok(best.error>32);
  assert.equal(best.value,"#FFFFFF");
});

test("flat preview contrast follows the actual SKU color",()=>{
  for(const tone of ["#8F142B","#151515","#58372C","#14483C"])
    assert.equal(lib.previewInk(tone),"#FFFFFF");
  for(const tone of ["#FFE590","#F7F3E8"])
    assert.equal(lib.previewInk(tone),"#000000");
});
