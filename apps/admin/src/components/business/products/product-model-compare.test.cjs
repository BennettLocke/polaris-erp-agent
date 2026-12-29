const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const ts = require("typescript");
const {Children, isValidElement} = require("react");

// Exercise the rendered handlers without WebGL or external photo services.
function render(state="matched", image="/red.jpg") {
  const applied=[], calls=[], slots=[];
  let index=0;
  const mocks={
    react:{
      useEffect(){},useRef:current=>({current}),
      useState(initial){
        const i=index++;
        if(!(i in slots))slots[i]=initial;
        return [slots[i],value=>{slots[i]=typeof value==="function"?value(slots[i]):value;}];
      },
    },
    "./product-model-material-selection":{productModelMaterialIndices:()=>[0]},
    "./product-model-gallery":{galleryPhotos:()=>({})},
    "./product-model-sample-view":{SampleView:"sample"},
    "./product-model-calibration":{
      currentSample:()=>undefined,
      calibratePoint(...args){calls.push(args[5]);return {sample:{state},error:state==="limit"?9:1};},
      withSample:config=>({...config,sku_colors:{red:"#994030"}}),
    },
    "./product-model-lids":{
      sampleSelected:async()=>({target:"#AA4030"}),
      readLids:async rows=>{calls.push(rows.map(r=>r.key));return new Map();},
    },
    "@/components/ui/button":{Button:"button"},
    "@/components/ui/dropdown-menu":{DropdownMenu:"menu",DropdownMenuItem:"item",DropdownMenuContent:"content",DropdownMenuTrigger:"trigger"},
  };
  const module={};
  const source=fs.readFileSync(__dirname+"/product-model-compare.tsx","utf8");
  const js=ts.transpileModule(source,{compilerOptions:{
    jsx:ts.JsxEmit.ReactJSX,module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022
  }}).outputText;
  new Function("exports","require",js)(module,id=>mocks[id]??(["lucide-react","react/jsx-runtime"].includes(id)?require(id):{}));
  const config={version:2,sku_colors:{blue:"#123456"}};
  function nodes(){
    index=0;
    const tree=module.PhotoCompare({config,ready:true,pose:"closed",published:"test",probe:{current:{}},
      comparison:{model:{},galleryUrls:["/red.jpg"],mainImages:[],detailImages:[],selectedKey:"red",
        colors:[{key:"red",name:"红",image},{key:"blue",name:"蓝"}],channel:"base",
        applyConfig:c=>applied.push(c),setMatching(){}}});
    const walk=node=>isValidElement(node)?[node,...Children.toArray(node.props.children).flatMap(walk)]:[];
    return walk(tree);
  }
  const button=label=>nodes().find(n=>n.type==="button" && Children.toArray(n.props.children).includes(label));
  return {config,applied,calls,nodes,button};
}

test("automatic action reads current image directly, undo restores it, and only three secondary actions remain",async()=>{
  const {nodes,button,config,calls,applied}=render();
  assert.deepEqual(nodes().filter(n=>n.type==="item").map(n=>n.props.children),
    ["重新识别全部基础色","按原目标批量重校","恢复原配色"]);
  button("自动取色").props.onClick();
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(calls[0].target,"#AA4030");
  assert.equal(applied[0].sku_colors.red,"#994030");
  button("撤销").props.onClick();
  assert.equal(applied[1],config);
});

test("without a current photo only empty base colors are requested",async()=>{
  const {button,calls}=render("matched","");
  button("自动取色").props.onClick();
  await new Promise(resolve=>setImmediate(resolve));
  assert.deepEqual(calls,[["red"]]);
});

test("a manual sample goes straight to preview and unreachable colors never overwrite the draft",()=>{
  for(const state of ["matched","limit"]){
    const {nodes,calls,applied}=render(state);
    const point={target:"#BB5533",center:[125,450]};
    nodes().find(n=>n.type==="sample").props.onMeasure(point);
    assert.equal(calls[0],point);
    assert.equal(applied.length,state==="limit"?0:1);
  }
});
