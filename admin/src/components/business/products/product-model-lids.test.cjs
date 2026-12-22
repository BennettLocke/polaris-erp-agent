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

const {identify,sampleLid,photoId,sampleImage,innerOverride,selectedLid,matchLayout,layout} = load("product-model-lids");
const {lightingId,signature,staleSamples} = load("product-model-sample-id");

test("lighting comparisons are independent of property order and reversible, including confirmed samples",()=>{
  const old=signature('{"exposure":0.7,"lights":[{"a":1,"b":2}]}');
  const current=lightingId({lights:[{b:2,a:1}],exposure:.75});
  assert.equal(lightingId({lights:[{b:2,a:1}],exposure:.7}),old);
  const closed={material:1,lighting:old,state:"confirmed",value:"#223344"};
  const open={...closed,material:2,value:"#556677",lighting:current};
  const config={version:2,material_indices:[1,2],sku_colors:{a:closed.value,b:"#333333",c:closed.value},
    material_colors:{a:{2:open.value}},samples:{a:{closed,open},b:{closed},c:{closed:{...closed,state:"manual"}}}};
  assert.equal(staleSamples(config,undefined).length,0);
  assert.equal(staleSamples(config,current).length,1);
  assert.equal(staleSamples(config,current)[0].pose,"closed");
  assert.equal(staleSamples(config,old)[0].pose,"open");
  delete config.material_colors.a;
  assert.equal(staleSamples(config,old).length,0);
  assert.equal(staleSamples({...config,material_indices:[2]},current).length,0);
});
const orange={name:"橙色",key:"o"}, yellow={name:"黄色",key:"y"};
const guides=[{row:orange,tone:"#F9680D"},{row:yellow,tone:"#EB9908"}];

function poster(rgb,open=false) {
  const width=180,height=280,data=new Uint8ClampedArray(width*height*4);
  for(let y=0;y<height;y++)for(let x=0;x<width;x++){
    const inside=open ? x>25&&x<150&&y>80&&y<170 : Math.abs(x-90)+1.4*Math.abs(y-140)<70;
    data.set([...(inside?rgb:[80,50,40]),255],4*(y*width+x));
  }
  return {width,height,data};
}

test("choosing one photo keeps its ID, measures pixels and never silently switches SKU or pose",()=>{
  const shot=poster([253,173,35]),lid={state:"closed",color:"黄色",center:[500,500]};
  const s=selectedLid(shot,lid,"/7",yellow,"closed");
  assert.equal(s.image,photoId("/7"));
  assert.equal(s.target,"#FDAD23");
  assert.throws(()=>selectedLid(shot,lid,"/7",orange,"closed"),/颜色/);
  assert.throws(()=>selectedLid(shot,{...lid,state:"open"},"/7",yellow,"closed"),/闭盒/);
  assert.throws(()=>selectedLid(shot,{state:"other"},"/7",yellow,"closed"),/采样/);
});

test("two agreeing closed outlines recover a missed lid across pigments but reject a different layout",()=>{
  const shots=[[20,25,26],[115,70,50]].map((rgb,i)=>({data:poster(rgb),center:[500+i,500]}));
  const target=poster([253,173,35]);
  const refs=shots.map(s=>({outline:layout(s.data),sample:{center:s.center}}));
  assert.ok(matchLayout(target,refs));
  assert.equal(matchLayout(target,refs.slice(1)),undefined);
  assert.equal(matchLayout(poster([253,173,35],true),refs),undefined);
  refs[0].sample.center=[200,300];
  assert.equal(matchLayout(target,refs),undefined);
});

test("batch and chosen-photo fallback both require a distinct SKU match and keep the actual image",async()=>{
  const photos={
    "/black":poster([20,25,26]),"/brown":poster([115,70,50]),
    "/7":poster([253,173,35]),"/11":poster([254,101,30]),
  };
  const palette=[{...orange,image:"/11"},{...yellow,image:"/7"},{key:"k",name:"黑色"},{key:"b",name:"咖色"}];
  const {readLids,sampleSelected}=load("product-model-lids",{
    location:{href:"https://test.invalid/"},URL,AbortSignal,
    fetch:async src=>({ok:true,blob:async()=>src.pathname}),
    createImageBitmap:async name=>({...photos[name],name,close(){}}),
    document:{createElement:()=>{let path;return {
      getContext:()=>({drawImage:im=>{path=im.name;},getImageData:()=>photos[path]}),
      toDataURL:()=>"data:,"+path
    };}},
    request:async(_,options)=>{
      const path=JSON.parse(options.body).jpeg;
      if(path==="/7")return {state:"other"};
      if(path==="/11")throw Error("service unavailable");
      return {state:"closed",color:path==="/black"?"黑色":"咖色",center:[500,500]};
    },
  });
  const signal=new AbortController().signal;
  const results=await readLids(palette,Object.keys(photos),signal,()=>{});
  assert.equal(results.get("y")?.target,"#FDAD23");
  assert.equal(results.get("o")?.target,"#FE651E");
  const refs=["/black","/brown"].map(url=>({url,sample:{center:[500,500]}}));
  const pick=row=>sampleSelected("/7",row,"closed",palette,signal,refs);
  const chosen=await pick(yellow);
  assert.equal(chosen.image,photoId("/7"));
  assert.equal(chosen.quality,0);
  await assert.rejects(pick(orange),/颜色/);
});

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
