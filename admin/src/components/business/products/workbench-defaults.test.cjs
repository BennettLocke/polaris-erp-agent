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

test("new front, back and inner boards inset 3 mm and keep tiny boards valid",()=>{
  for(const [i,key] of ["front","back","inner1","inner2"].entries()){
    const f=face(key,80,100);
    assert.deepEqual(layout.initialCut(f,fresh,i).box,[3,3,74,94]);
  }
  assert.deepEqual(layout.initialCut(face("inner1",5,7),fresh,2).box,[2,3,1,1]);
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
