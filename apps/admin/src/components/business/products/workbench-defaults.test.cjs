const {test}=require("node:test");
const assert=require("node:assert/strict");
const ts=require("typescript");
const source=require("node:fs").readFileSync(__dirname+"/workbench-layout.ts","utf8");
const layout={};
const code=ts.transpileModule(source,{compilerOptions:{
  target:ts.ScriptTarget.ES2020,module:ts.ModuleKind.CommonJS,esModuleInterop:true
}}).outputText;
new Function("exports","require",code)(layout,require);

const fresh={boards:[],margins:[0,0,0,0]};
function face(key,w,h){
  return {key,board:[w,h],outline:layout.rectangle([0,0,w,h])};
}

test("new front, back and inner boards use face defaults and keep tiny boards valid",()=>{
  for(const [i,key] of ["front","back","inner1","inner2"].entries()){
    const f=face(key,80,100);
    const expected=i<2?[2,2,76,96]:[1.5,1.5,77,97];
    assert.deepEqual(layout.initialCut(f,fresh,i).box,expected);
    assert.deepEqual(layout.boxCut(f).box,expected);
  }
  assert.deepEqual(layout.initialCut(face("inner1",2,3),fresh,2).box,[.5,1,1,1]);
});

test("saved cuts and legacy zero or custom margins take precedence",()=>{
  const f=face("front",80,100);
  const legacy={...fresh,boards:[f.board]};
  assert.equal(layout.initialCut(f,legacy,0).kind,"auto");
  assert.deepEqual(layout.initialCut(f,{...legacy,margins:[1,2,3,4]},0).box,[4,1,74,96]);
  const cut=layout.defaultCut(f,[5,5,5,5]);
  assert.equal(layout.initialCut(f,{...legacy,layout:{surfaces:[{id:"front",cut}]}},0),cut);
});

test("woven handle mesh rises with box size and honors saved strap lengths",async()=>{
  const {bagDimensions,defaultStrap,createPaperBag,BAG_ALLOWANCE}=await import("./carry-bag/paper-bag.js");
  assert.deepEqual(BAG_ALLOWANCE,{width:15,height:30,depth:10});
  function rise(d,strap){
    const mesh=createPaperBag(d,BAG_ALLOWANCE,{strap}).group.children.find(m=>m.name==="内扣织带");
    mesh.geometry.computeBoundingBox();
    return mesh.geometry.boundingBox.max.y;
  }
  let previous=0;
  for(const [length,width,height] of [[130,90,40],[180,120,50],[300,220,80],[460,340,100]]){
    const d=bagDimensions({length,width,height}),strap=defaultStrap(d);
    assert.equal(strap.width,20);
    assert.ok(strap.length>=240 && strap.length<=720);
    const y=rise(d);
    assert.ok(y>previous && y>=80 && y<210);
    assert.equal(y,rise(d,strap));
    assert.ok(rise(d,{...strap,width:22,length:550})>rise(d,{...strap,width:22,length:450}));
    previous=y;
  }
});


test("flat boards generate in mm and only matching faces beyond 1 mm are proposed",()=>{
  const flat={};
  const source=require("node:fs").readFileSync(__dirname+"/flat-design.ts","utf8");
  new Function("exports",ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2020}}).outputText)(flat);
  const faces=flat.defaults(["28","20.5","4.6"]);
  assert.deepEqual(faces.map(f=>f.width),[280,280,295,295]);
  assert.deepEqual(flat.defaults(["36","23",""]).map(f=>f.id),["front","back","bagFront","bagBack"]);
  assert.deepEqual(flat.defaults(["36","","5"]),[]);
  assert.deepEqual(faces.map(f=>f.id),["front","back","bagFront","bagBack"]);
  for (const label of ["3小盒","三小盒","6小盒","六小盒","10小盒","十小盒"]) {
    for (const labels of [["【喜悦】"+label], ["礼盒",label], ["礼盒",undefined,label,label]]) {
      const generated=flat.defaults(["36","23","5"],...labels);
      assert.deepEqual(generated.map(f=>f.id),["front","back","inner1","bagFront","bagBack"]);
      assert.deepEqual(generated[2],{id:"inner1",name:"小盒正面",width:64,height:150});
    }
  }
  for (const label of ["半斤","二三两"]) {
    assert.deepEqual(flat.defaults(["28","20.5","4.6"],"【大吉】"+label),faces);
  }
  const next=flat.calibration(faces,{front:[281,205],bagFront:[151.1,204]});
  assert.equal(next[0],faces[0]);
  assert.equal(next[2].width,151.1);
  assert.equal(faces[2].width,295);
  assert.equal(next[3],faces[3]);
});

test("tote defaults clamp each axis independently and leave one millimetre",()=>{
  for(const id of ["bag","bagFront","bagBack"])
    assert.deepEqual(layout.boxCut(face(id,295,235)).box,[50,50,195,135]);
  assert.deepEqual(layout.boxCut(face("inner1",64,150)).box,[1.5,1.5,61,147]);
  assert.deepEqual(layout.designMargins(295,235,50),[50,50,50,50]);
  assert.deepEqual(layout.designMargins(90,100,50),[49.5,44.5,49.5,44.5]);
  assert.deepEqual(layout.designMargins(1,110,50),[50,0,50,0]);
});
