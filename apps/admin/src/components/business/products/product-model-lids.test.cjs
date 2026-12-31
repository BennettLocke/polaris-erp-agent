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

const {sampleLid,photoId,sampleImage,innerOverride,selectedLid} = load("product-model-lids");
const {lightingId,signature,staleSamples} = load("product-model-sample-id");

test("lighting comparisons are independent of property order and reversible, including confirmed samples",()=>{
  const old=signature('{"exposure":0.7,"lights":[{"a":1,"b":2}]}');
  const current=lightingId({lights:[{b:2,a:1}],exposure:.75});
  assert.equal(lightingId({lights:[{b:2,a:1}],exposure:.7}),old);
  assert.equal(lightingId({lights:[{enabled:false,b:5},{enabled:true,b:2,a:1}],exposure:.7}),old);
  const closed={material:1,lighting:old,state:"confirmed",value:"#223344"};
  const open={...closed,material:2,value:"#556677",lighting:current};
  const config={version:2,material_indices:[1,2],sku_colors:{a:closed.value,b:"#333333",c:closed.value},
    material_colors:{a:{2:open.value}},samples:{a:{closed,open},b:{closed},c:{closed:{...closed,state:"manual"}}}};
  assert.equal(staleSamples(config,undefined).length,0);
  assert.equal(staleSamples(config,current).length,1);
  assert.equal(staleSamples(config,current)[0].pose,"closed");
  assert.equal(staleSamples(config,old).length,0);
  delete config.material_colors.a;
  assert.equal(staleSamples(config,old).length,0);
  assert.equal(staleSamples({...config,material_indices:[2]},current).length,0);
});
const orange={name:"橙色",key:"o"}, yellow={name:"黄色",key:"y"};
const box=[220,220,780,780];

function poster(rgb,open=false) {
  const width=180,height=280,data=new Uint8ClampedArray(width*height*4);
  for(let y=0;y<height;y++)for(let x=0;x<width;x++){
    const inside=open ? x>25&&x<150&&y>80&&y<170 : Math.abs(x-90)+1.4*Math.abs(y-140)<70;
    data.set([...(inside?rgb:[80,50,40]),255],4*(y*width+x));
  }
  return {width,height,data};
}

test("choosing one photo keeps its ID, measures pixels and never silently switches SKU or pose",()=>{
  const shot=poster([253,173,35]),lid={pose:"closed",box,color:"黄色",center:[500,500]};
  const s=selectedLid(shot,lid,"/7",yellow,"closed");
  assert.equal(s.image,photoId("/7"));
  assert.equal(s.target,"#FDAD23");
  assert.throws(()=>selectedLid(shot,lid,"/7",orange,"closed"),/缺闭盒/);
  assert.throws(()=>selectedLid(shot,{...lid,pose:"open"},"/7",yellow,"closed"),/闭盒/);
  assert.throws(()=>selectedLid(shot,{pose:"other"},"/7",yellow,"closed"),/缺闭盒/);
});

test("batch and single reject ambiguous shots even with identical layouts",async()=>{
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
      if(path==="/7")return {pose:"other"};
      if(path==="/11")throw Error("service unavailable");
      return {pose:"closed",box,color:path==="/black"?"黑色":"咖色",center:[500,500]};
    },
  });
  const signal=new AbortController().signal;
  const results=await readLids(palette,Object.keys(photos),signal,()=>{});
  assert.equal(results.has("y"),false);
  assert.equal(results.has("o"),false);
  assert.equal(results.size,2);
  await assert.rejects(sampleSelected("/7",yellow,"closed",palette,signal),/缺闭盒图/);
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
      return {box,pose:path==="/open"?"open":"closed",color:"橙色",center:path==="/edge"?[951,500]:[500,500]};
    }
  });
  const run=details=>readLids([orange],details,new AbortController().signal,()=>{});
  assert.equal((await run(["/open"])).size,0);
  const sample=(await run(["/open","/closed"])).get("o");
  assert.equal(sample.image,photoId("/closed"));
  assert.equal(sample.target,"#FD601E");
  await run(["/closed"]);
  assert.equal(requests,3);
  assert.equal((await run(["/edge"])).size,0);
  await readLids([orange],["/closed"],new AbortController().signal,()=>{},[orange,yellow]);
  assert.equal(requests,5);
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

test("A1 manual aperture retains the red center even at a one-pixel boundary",()=>{
  const {samplePoint,delta}=load("product-model-lids");
  const data=new Uint8ClampedArray(960*960*4);
  for(const h of [12,36,0]){
    for(let y=0;y<960;y++) {
      const color=Math.abs(y-480)<=h?[180,20,30,255]:[224,224,224,255];
      for(let x=0;x<960;x++)data.set(color,4*(y*960+x));
    }
    const s=samplePoint({data,width:960,height:960},[500,500],"a");
    assert.equal(s.central,"#B4141E");
    assert.ok(delta(s.target,"#B4141E")<2);
    assert.equal(s.target,"#B4141E");
    assert.equal(!!s.warning,h===0);
  }
  data[4*(480*960+480)+3]=0;
  assert.equal(samplePoint({data,width:960,height:960},[500,500],"a"),undefined);
});
test("B3 mixed names and pale brown can be confirmed even when heuristics disagree",()=>{
  for(const [name,color] of [["浅棕",[226,176,141]],["金黑",[32,32,32]]]){
    const sample=selectedLid(poster(color),{pose:"closed",box,color:name,center:[500,500]},"/7",{name,key:"7"},"closed");
    assert.ok(sample.warning);
  }
});

test("A5 Three ACES 0.75 attenuated texture has an attainable solution",()=>{
  const {optimize}=load("product-model-solver");
  const {rgb,hex}=load("product-model-sampling");
  const multiply=(rows,p)=>rows.map(row=>row.reduce((v,c,i)=>v+c*p[i],0));
  function render(input){
    const linear=rgb(input).map((n,i)=>{
      const x=n/255;
      return ((x<=.04045?x/12.92:((x+.055)/1.055)**2.4)*[.40,.08,.03][i]+.012)*.75/.6;
    });
    const fit=multiply([[.59719,.35458,.04823],[.076,.90834,.01566],[.0284,.13383,.83777]],linear)
      .map(x=>(x*(x+.0245786)-.000090537)/(x*(.983729*x+.432951)+.238081));
    return hex(multiply([[1.60475,-.53108,-.07367],[-.10208,1.10813,-.00605],[-.00327,-.07276,1.07602]],fit)
      .map(x=>255*(x<=.0031308?12.92*x:1.055*x**(1/2.4)-.055)));
  }
  assert.equal(render("#80FFFF"),"#444124");
  const match=optimize("#444124",render,"#305F24");
  const cold=optimize("#444124",render);
  assert.equal(cold.seen,"#444124");
  assert.ok(Math.abs(match.originalError-17.98)<.01);
  assert.ok(cold.error<.35);
  assert.ok(match.error<.35);
  assert.equal(match.limited,false);
  const limit=optimize("#FFFFFF",()=>"#646464","#123456");
  assert.equal(limit.limited,true);
  assert.equal(limit.value,"#123456");
  assert.equal(limit.error,limit.originalError);
});

test("A2/A3 independent materials, stale sources, lining and deselection keep their own records",()=>{
  const {currentSample,withSample,calibratePoint}=load("product-model-calibration");
  const {sampleSource}=load("product-model-sample-id");
  const {withProductModelMaterials}=load("product-model-material-selection");
  const {rgb}=load("product-model-sampling");
  const original={version:2,material_indices:[0,1,3],sku_colors:{a:"#AB1234"},
    material_colors:{a:{1:"#00CC00",3:"#123456"}},lining:{indices:[2],color:"#111111"}};
  let config=original;
  const ref={image:photoId("/old"),center:[500,500],radius:4,target:"#B4141E",quality:1};
  const probe=(draft,key,p,fn)=>fn((index,value,region)=>{
    assert.equal(key,"a");
    const width=region?.size??32;
    const data=new Uint8Array(width*width*4);
    const color=rgb(value);
    for(let i=0;i<data.length;i+=4)data.set([...color,255],i);
    return {width,height:width,data};
  });
  for(const [pose,channel,material] of [["closed","3",3],["closed","1",1]]){
    const {sample}=calibratePoint(probe,config,"a",pose,channel,ref,"00000000");
    assert.equal(sample.material,material);
    config=withSample(config,"a",pose,channel,sample);
    assert.equal(config.sku_colors.a,"#AB1234");
  }
  assert.equal(currentSample(config,"a","closed","3").target,ref.target);
  assert.equal(currentSample(config,"a","closed","1").material,1);
  assert.equal(currentSample(config,"a","closed","base"),undefined);
  assert.equal(config.lining.color,"#111111");
  assert.equal(original.lining.color,"#111111");
  assert.equal(original.material_colors.a[3],"#123456");
  assert.equal(staleSamples(config,"11111111").length,2);
  const cleaned=withProductModelMaterials(config,[0,1]);
  assert.equal(currentSample(cleaned,"a","closed","3"),undefined);
  assert.equal(staleSamples(cleaned,"11111111").length,1);
  const outer={...ref,material:0,value:"#AB1234",lighting:"00000000",seen:"#AB1234"};
  const openConfig={...original,material_indices:[0,3],samples:{a:{closed:outer}}};
  assert.throws(()=>calibratePoint(probe,openConfig,"a","open","base",ref,"11111111"),/闭盒/);
  const legacy={...ref,image:photoId("flat:a"+ref.target)};
  assert.equal(sampleSource("a",legacy),"flat");
  assert.equal(sampleSource("a",ref),"photo");
  const {sample}=calibratePoint(probe,config,"a","closed","base",{...legacy,source:"flat"},"11111111");
  assert.equal(sample.image,undefined);
  assert.equal(sample.material,0);
  const applied=withSample(config,"a","closed","base",sample);
  assert.deepEqual(applied.material_colors,config.material_colors);
  const job=staleSamples(applied,"22222222").find(j=>j.channel==="base");
  assert.equal(job.record.target,ref.target);
  assert.equal(job.record.source,"flat");
  assert.equal(calibratePoint(probe,applied,"a",job.pose,job.channel,{...job.record,quality:1},
    "22222222",job.record.material).sample.seen,ref.target);
});

test("A4 static background, clipped specular regions and dark shadows cannot win",()=>{
  const {panel}=load("product-model-calibration");
  function frame(values){
    const data=new Uint8Array(100*30*4);
    for(let i=0;i<3000;i++){
      const v=values[Math.floor((i%100)/25)];
      data.set([v,v,v,255],4*i);
    }
    return {width:100,height:30,data};
  }
  const patch=panel(frame([90,160,0,12]),frame([90,255,100,235]),frame([90,240,5,118]),false);
  assert.ok(patch.region.x>=75);
  assert.equal(panel(frame([90,160,0,12]),frame([90,255,100,235]),frame([90,240,5,255]),false),undefined);
});

test("series targets precede own shots, then only matching borrowed closed images are sampled",async()=>{
  const rows=["红色","黑色","橙色","蓝色"].map((name,i)=>({key:String(i+1),name}));
  const source=(path,id=4)=>({source_image_url:path,source_spu_id:id,source_size_label:"半斤"});
  const colors=rows.map(({name},i)=>({color_name:name,sku_ids:[i+1],images:[],candidates:[]}));
  colors[0].calibration={...source("/cached"),target_srgb:"#AF2020",sample_meta_json:"{}"};
  colors[0].images.push(source("/unused"));
  rows.push({key:"5",name:"黑色"},{key:"6",name:"黑色"});
  colors[1].sku_ids.push(5);
  colors[1].images.push(source("/black",2));
  colors[1].candidates.push(source("/unused2"));
  colors[2].images.push(source("/open",2));
  colors[2].candidates.push(source("/orange"));
  const paths=[];
  const {readLids}=load("product-model-lids",{
    location:{href:"https://test.invalid/"},URL,AbortSignal,
    fetch:async src=>({ok:true,blob:async()=>src.pathname}),
    request:async(path,opts)=>{
      if(path.includes("series-calibration"))return {colors};
      const {jpeg}=JSON.parse(opts.body);
      paths.push(jpeg);
      return {box,center:[500,500],color:jpeg==="/black"?"黑色":"橙色",pose:jpeg==="/open"?"open":"closed"};
    },
  });
  const worker=()=>({close(){},photo:async jpeg=>({jpeg,data:poster(jpeg==="/black"?[21,22,23]:[253,96,30])})});
  const result=await readLids(rows,[],new AbortController().signal,()=>{},rows,worker,2);
  assert.equal(result.get("1").target,"#AF2020");
  assert.equal(result.get("1").origin.kind,"series");
  assert.equal(result.get("2").origin.kind,"own");
  assert.equal(result.get("5").origin.kind,"own");
  assert.equal(result.has("6"),false);
  assert.equal(result.get("3").origin.kind,"borrowed");
  assert.equal(result.get("3").origin.source_spu_id,4);
  assert.equal(result.has("4"),false);
  assert.deepEqual(paths,["/black","/open","/orange"]);
});

test("median discards central foil, shadow and highlight and dark tint retains paper modulation",()=>{
  const shot=poster([21,22,23]);
  for(let x=84;x<=96;x++)for(let y=136;y<=144;y++){
    shot.data.set(x<88?[0,0,0,255]:x>92?[255,255,255,255]:[230,181,45,255],(y*180+x)*4);
  }
  assert.equal(sampleLid(shot,{box,center:[500,500]},"photo").target,"#151617");
  const {optimize}=load("product-model-solver");
  const attempts=[];
  const best=optimize("#000000",v=>{attempts.push(v);return v;},undefined,[.2,.3,.4]);
  assert.equal(best.value,"#0C0C0C");
  assert.ok(!attempts.includes("#000000"));
});
