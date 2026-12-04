const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { test } = require('node:test');
const ts = require('typescript');

// Exercise the viewer's hooks and event handlers without replacing its focus math.
function viewerHarness(extra = {}) {
  const slots=[], effects=[], changes=[];
  let index=0, dirty=false, tree, resize;
  const listeners={};
  const jsx=(type,props)=>({type,props:props || {}});
  const nodes={viewport:{focus(){},setPointerCapture(){},hasPointerCapture(){return false;},
    addEventListener(name,callback){listeners[name]=callback;},removeEventListener(name){delete listeners[name];},getBoundingClientRect:()=>({left:0,top:0,width:800,height:600})},
    frame:{getBoundingClientRect:()=>{
      const s=find(n=>n.props.className==='bag-import-crop-frame').props.style;
      const x=Number(s.left.match(/\+ ([-\d.e+]+)px/)[1]), y=Number(s.top.match(/\+ ([-\d.e+]+)px/)[1]);
      return {left:400+x-s.width/2,top:300+y-s.height/2,right:400+x+s.width/2,bottom:300+y+s.height/2,width:s.width,height:s.height};
    }}};
  const react={
    useRef(value){const i=index++;return slots[i] ||= {current:value};},
    useState(value){const i=index++;if(!(i in slots)) slots[i]=value;
      return [slots[i],next=>{const value=typeof next==='function'?next(slots[i]):next;if(!Object.is(value,slots[i])){slots[i]=value;dirty=true;}}];},
    useEffect(fn,deps){const i=index++,old=slots[i];
      if(!old || deps.some((d,j)=>!Object.is(d,old.deps[j]))) effects.push(()=>{old?.cleanup?.();slots[i]={deps,cleanup:fn()};});}
  };
  function load(file) {
    const exports={};
    vm.runInNewContext(ts.transpileModule(fs.readFileSync(file,'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,
      target:ts.ScriptTarget.ES2020,jsx:ts.JsxEmit.ReactJSX}}).outputText,{exports,
      ResizeObserver:class {constructor(callback){resize=callback;}observe(){resize([{contentRect:{width:800,height:600}}]);}disconnect(){}},
      require:id=>id==='react'?react:id==='react/jsx-runtime'?{jsx,jsxs:jsx}:id==='lucide-react'?new Proxy({},{get:(_,name)=>name}):
        id.startsWith('@/components/')?new Proxy({},{get:(_,name)=>name}):id.startsWith('.')?load(path.resolve(path.dirname(file),`${id}.ts`)):require(id)});
    return exports;
  }
  const {BagImportCropViewer}=load(path.join(__dirname,'bag-import-crop.tsx'));
  let props={source:'source-a',rotation:0,crop:{x:.6,y:.3,width:.2,height:.4},selecting:true,onChange:g=>changes.push(g),...extra};
  function walk(n,fn){if(!n || typeof n!=='object')return;if(Array.isArray(n)){n.forEach(v=>walk(v,fn));return;}fn(n);walk(n.props?.children,fn);}
  function find(predicate){let result;walk(tree,n=>{if(predicate(n))result=n;});assert.ok(result,'expected viewer node');return result;}
  function render(next={}){props={...props,...next};let loops=0;
    do {assert.ok(++loops<20,'effects settle');dirty=false;index=0;tree=BagImportCropViewer(props);
      walk(tree,n=>{if(n.props?.ref)n.props.ref.current=n.props.className==='bag-import-source-viewport'?nodes.viewport:nodes.frame;});
      while(effects.length)effects.shift()();
    } while(dirty);return tree;}
  function event(extra={}){return {button:0,pointerId:1,clientX:450,clientY:250,preventDefault(){},stopPropagation(){},currentTarget:nodes.viewport,...extra};}
  render();
  return {render,find,event,changes,load(){find(n=>n.type==='img').props.onLoad({currentTarget:{naturalWidth:1600,naturalHeight:800}});render();},
    style:()=>({...find(n=>n.props.className==='bag-import-crop-frame').props.style}),
    tool:label=>find(n=>n.type==='Button' && n.props['aria-label']===label),
    viewport:()=>find(n=>n.props.className==='bag-import-source-viewport'),listeners,
    resize:()=>{resize([{contentRect:{width:800,height:600}}]);render();}};
}

const quad=[{x:-.03,y:.2},{x:.3,y:.2},{x:.3,y:.8},{x:-.03,y:.8}];

test('viewer retains legacy whole-image fit and exposes a load-guarded focus action',()=>{
  const h=viewerHarness();
  assert.equal(h.tool('聚焦泡袋').props.disabled,true);
  h.load();
  assert.equal(h.style().width,752);
  assert.equal(h.tool('聚焦泡袋').props.disabled,false);
  h.tool('聚焦泡袋').props.onClick();h.render();
  assert.ok(h.style().width>752);
  h.tool('适应窗口').props.onClick();h.render();
  assert.equal(h.style().width,752);
  assert.equal(h.style().left,'calc(50% + 0px)');
  assert.equal(h.changes.length,0);
});

test('automatic focus waits for load, runs once, and refocuses only for an explicit key or new source',()=>{
  const h=viewerHarness({focusOnLoad:true,crop:null,quad_points:quad});
  h.load();const first=h.style();
  assert.ok(first.width>752);
  h.render({quad_points:quad.map(p=>({...p,x:p.x+.15}))});
  assert.deepEqual(h.style(),first,'a drag must not recenter');
  h.tool('适应窗口').props.onClick();h.render();h.resize();
  assert.equal(h.style().width,752,'fit remains in effect across rerenders and resize');
  h.render({focusKey:'second-detection'});assert.ok(h.style().width>752);
  h.render({source:'source-b'});assert.equal(h.style().visibility,'hidden');
  h.load();assert.ok(h.style().width>752);
  assert.equal(h.changes.length,0);
});

test('missing load geometry does not trigger surprise focus on a later manual selection',()=>{
  const h=viewerHarness({focusOnLoad:true,crop:null});h.load();
  h.render({quad_points:quad});assert.equal(h.style().width,752);
  h.render({focusKey:1});assert.ok(h.style().width>752);
});

test('returning to a source after an unloaded replacement still focuses on its new load',()=>{
  const h=viewerHarness({focusOnLoad:true});h.load();
  h.render({source:'unloaded-replacement'});h.render({source:'source-a'});h.load();
  assert.ok(h.style().width>752);
  h.render({rotation:90});
  assert.ok(h.style().height>552,'rotation frames geometry using the rotated aspect ratio');
});

test('non-selecting source previews can focus without exposing geometry controls',()=>{
  const h=viewerHarness({selecting:false,focusOnLoad:true,crop:null,quad_points:quad});h.load();
  assert.ok(h.style().width>800);
  const handle=h.find(n=>n.props.className==='bag-import-quad-handle');
  assert.equal(handle.props.disabled,true);
  handle.props.onKeyDown(h.event({key:'ArrowRight'}));
  h.viewport().props.onPointerDown(h.event());h.viewport().props.onPointerUp(h.event());
  assert.equal(h.changes.length,0);
  assert.equal(h.listeners.wheel,undefined);
});

test('zoom and touch pan change only the view, and touch dragging still uses normalized frame bounds',()=>{
  const h=viewerHarness({focusOnLoad:true,crop:null,quad_points:quad});h.load();
  const initial=h.style();
  h.listeners.wheel(h.event({deltaY:-100}));h.render();
  assert.ok(h.style().width>initial.width);
  h.tool('抓手平移').props.onClick();h.render();
  h.viewport().props.onPointerDown(h.event({pointerType:'touch'}));
  h.viewport().props.onPointerMove(h.event({pointerType:'touch',clientX:500,clientY:280}));h.render();
  h.viewport().props.onPointerUp(h.event({pointerType:'touch'}));
  assert.equal(h.changes.length,0,'navigation never emits geometry');
  h.tool('抓手平移').props.onClick();h.render();
  const s=h.style(), rect={left:400+Number(s.left.match(/\+ ([-\d.e+]+)px/)[1])-s.width/2,
    top:300+Number(s.top.match(/\+ ([-\d.e+]+)px/)[1])-s.height/2};
  h.find(n=>n.props.className==='bag-import-quad-handle' && n.props.children===2).props.onPointerDown(h.event({pointerType:'touch'}));
  h.viewport().props.onPointerMove(h.event({pointerType:'touch',clientX:rect.left+.25*s.width,clientY:rect.top+.75*s.height}));
  assert.equal(h.changes.length,1);
  assert.ok(Math.abs(h.changes[0].quad_points[1].x-.25)<1e-9);
  assert.ok(Math.abs(h.changes[0].quad_points[1].y-.75)<1e-9);
  assert.equal(h.changes[0].quad_points[0],quad[0]);
});

test('readOnly keeps navigation but blocks reset, pointer and keyboard geometry changes',()=>{
  const h=viewerHarness({readOnly:true,crop:null,quad_points:quad});h.load();
  assert.equal(h.tool('重置定位').props.disabled,true);
  const handle=h.find(n=>n.props.className==='bag-import-quad-handle');
  assert.equal(handle.props.disabled,true);
  handle.props.onKeyDown(h.event({key:'ArrowRight'}));
  handle.props.onPointerDown(h.event());
  h.viewport().props.onPointerDown(h.event());h.viewport().props.onPointerUp(h.event());
  assert.equal(h.changes.length,0);
  h.tool('聚焦泡袋').props.onClick();h.render();assert.ok(h.style().width>752);
});

test('disabled viewer blocks controls and cancels an in-flight geometry gesture',()=>{
  const h=viewerHarness({crop:null,quad_points:quad});h.load();
  h.find(n=>n.props.className==='bag-import-quad-handle').props.onPointerDown(h.event());
  h.render({disabled:true});
  assert.equal(h.tool('聚焦泡袋').props.disabled,true);
  h.viewport().props.onPointerMove(h.event({clientX:700}));h.viewport().props.onPointerUp(h.event());
  assert.equal(h.changes.length,0);
});

test('editable handles preserve raw sibling points and existing keyboard clamp behavior after focus',()=>{
  const h=viewerHarness({focusOnLoad:true,crop:null,quad_points:quad});h.load();
  const handle=h.find(n=>n.props.className==='bag-import-quad-handle' && n.props.children===2);
  assert.equal(handle.props.disabled,false);
  handle.props.onKeyDown(h.event({key:'ArrowRight'}));
  assert.equal(h.changes.length,1);
  assert.equal(h.changes[0].quad_points[0],quad[0]);
  assert.equal(h.changes[0].quad_points[0].x,-.03);
  assert.equal(h.changes[0].quad_points[1].x,.301);
});
