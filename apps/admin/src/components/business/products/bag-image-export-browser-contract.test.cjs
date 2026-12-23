const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { test } = require('node:test');
const ts = require('typescript');
const flush = () => new Promise(resolve => setImmediate(resolve));
function deferred() { let resolve, reject; const promise = new Promise((a,b) => { resolve=a; reject=b; }); return {promise,resolve,reject}; }
function harness(filename, api, extra = {}) {
  const slots = [], pending = [];
  let cursor = 0;
  const react = {
    useState(initial) { const i=cursor++; if (!(i in slots)) slots[i]=typeof initial==='function'?initial():initial; return [slots[i],value=>{slots[i]=typeof value==='function'?value(slots[i]):value;}]; },
    useRef(initial) { const i=cursor++; return slots[i] ??= {current:initial}; },
    useEffect(fn,deps) { const i=cursor++; if (!slots[i] || deps.some((d,n)=>!Object.is(d,slots[i].deps[n]))) { pending.push(()=>{slots[i]?.cleanup?.(); slots[i]={deps,cleanup:fn()};}); } }
  };
  function load(file) {
    const exports={};
    vm.runInNewContext(ts.transpileModule(fs.readFileSync(file,'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2020,jsx:ts.JsxEmit.ReactJSX}}).outputText,{
      exports, crypto:{randomUUID:()=> 'a7f38c1e-7798-4bc1-9aef-914178ae03ff'},
      require(id) {
        if (id==='react') return react;
        if (id==='react/jsx-runtime') return {jsx:(type,props)=>({type,props}),jsxs:(type,props)=>({type,props})};
        if (id==='@/api') return {api,ApiError:class ApiError extends Error{}};
        if(id.endsWith('.css')) return {};
        if(id.startsWith('.')) return load(path.resolve(path.dirname(file),id+'.ts'));
        return new Proxy({}, {get:(_,name)=>name});
      }, ...extra
    }); return exports;
  }
  const module=load(path.join(__dirname,filename));
  return {render(name,props){cursor=0;const result=module[name](props);while(pending.length)pending.shift()();return result;},dispose(){for(const slot of slots)slot?.cleanup?.();}};
}
function nodes(tree) { if(!tree || typeof tree!=='object')return [];return [tree,...[tree.props?.children].flat(Infinity).flatMap(nodes)]; }
function button(tree,text) { return nodes(tree).find(node=>node.type==='Button' && [node.props.children].flat().includes(text)); }

test('batch selection caps at twenty and failed submit retries UUID without concurrent jobs', async () => {
  const calls = [];
  const submission = deferred();
  const h = harness('bag-image-export-batch-dialog.tsx', {
    bagImageExportBatchPreview: async ids => ({ products: ids.map(product_id => ({ product_id, image_count: 3 })), image_count: ids.length * 3, manifest_token: 'token', title: 'Batch' }),
    startBagImageExportBatch: payload => { calls.push(payload); return calls.length === 1 ? submission.promise : Promise.resolve({ job_id: 'bix-batch', product_id: 1 }); }
  });
  const started = [];
  const props = { products: Array.from({ length: 21 }, (_, i) => ({ id: i + 1, title: `Bag ${i}` })), onClose() {}, onStarted: (...args) => started.push(args) };
  const render = () => h.render('BagImageExportBatchDialog', props);
  let tree = render();
  nodes(tree).find(n => n.type === 'Checkbox').props.onCheckedChange(true);
  tree = render();
  await flush();
  tree = render();
  const checks = nodes(tree).filter(n => n.type === 'Checkbox');
  assert.equal(checks.slice(1).filter(n => n.props.checked === true).length, 20);
  assert.equal(checks.at(-1).props.disabled, true);
  const start = button(tree, '开始导出');
  const pending = start.props.onClick();
  start.props.onClick();
  assert.equal(calls.length, 1);
  submission.reject(new Error('network'));
  await pending;
  await flush();
  tree = render();
  await button(tree, '重试提交').props.onClick();
  await flush();
  assert.equal(calls.length, 2);
  assert.equal(calls[0].request_id, calls[1].request_id);
  assert.equal(calls[0].product_ids.length, 20);
  assert.equal(started.length, 1);
  h.dispose();
});
const preview={product_id:12,spu_id:3,title:'Bag',manifest_token:'manifest',image_count:3,groups:[{key:'main',label:'主图',images:[{url:'/main',name:'main'}]},{key:'color',label:'颜色图',images:[{url:'/color',name:'color'}]},{key:'detail',label:'详情图',images:[{url:'/detail',name:'detail'}]}]};
test('dialog browser contract: ordered thumbnails, loading/error gate, stable UUID retry and single-flight submit',async()=>{
  const pre=deferred(),first=deferred(), calls=[],started=[];
  const h=harness('bag-image-export-dialog.tsx',{bagImageExportPreview:()=>pre.promise,startBagImageExport:(id,payload)=>{calls.push([id,payload]);return calls.length===1?first.promise:Promise.resolve({job_id:'bix-ok'});}});
  const props={skuId:12,onClose:()=>{},onStarted:(...args)=>started.push(args)};
  let tree=h.render('BagImageExportDialog',props);
  assert.equal(button(tree,'开始导出').props.disabled,true);
  pre.resolve(preview);await flush();tree=h.render('BagImageExportDialog',props);
  assert.deepEqual(nodes(tree).filter(n=>n.type==='img').map(n=>n.props.src),['/main','/color','/detail']);
  assert.equal(nodes(tree).some(n=>n.type==='input'||n.type==='Switch'||n.type==='Checkbox'),false);
  const start=button(tree,'开始导出').props.onClick; start();start();assert.equal(calls.length,1);
  first.reject(new Error('network'));await flush();tree=h.render('BagImageExportDialog',props);
  assert.equal(button(tree,'开始导出').props.disabled,true);
  button(tree,'重试提交').props.onClick();await flush();
  assert.equal(calls.length,2);assert.equal(calls[0][1].request_id,calls[1][1].request_id);
  assert.equal(calls[1][1].manifest_token,'manifest');assert.equal(started.length,1);h.dispose();
});
test('preview rejection disables export',async()=>{
  const pre=deferred(); const h=harness('bag-image-export-dialog.tsx',{bagImageExportPreview:()=>pre.promise});
  const props={skuId:12,onClose:()=>{},onStarted:()=>{}};
  h.render('BagImageExportDialog',props);pre.reject(new Error('缺少主图'));await flush();
  const tree=h.render('BagImageExportDialog',props);
  assert.equal(button(tree,'开始导出').props.disabled,true);assert.ok(nodes(tree).some(n=>n.props?.role==='alert'));
  h.dispose();
});
test('closing cancels late preview updates',async()=>{
  const pre=deferred();const h=harness('bag-image-export-dialog.tsx',{bagImageExportPreview:()=>pre.promise});
  const props={skuId:12,onClose:()=>{},onStarted:()=>{}};
  h.render('BagImageExportDialog',props);h.dispose();pre.resolve(preview);await flush();
  assert.equal(nodes(h.render('BagImageExportDialog',props)).filter(n=>n.type==='img').length,0);
});
test('bag hook polls bag API only, keeps snapshots on failure, persists in account namespace, never auto-downloads',async()=>{
  const timers=[], storage=new Map(), poll=deferred();let downloads=0;
  const job={job_id:'bix-one',product_id:12,status:'running',progress:20,steps:[],include_main_image:true};
  const h=harness('use-bag-image-export.ts',{
    me:async()=>({user:{id:42}}),bagImageExportJobs:()=>poll.promise,downloadBagImageExportJob:()=>{downloads++;}
  },{window:{localStorage:{getItem:k=>storage.get(k),setItem:(k,v)=>storage.set(k,v)},setInterval:fn=>{timers.push(fn);return 1;},clearInterval:()=>{}}});
  let state=h.render('useBagImageExport');await flush();state=h.render('useBagImageExport');
  state.add(job,'Bag');state=h.render('useBagImageExport');poll.reject(new Error('offline'));await flush();state=h.render('useBagImageExport');
  assert.equal(state.tasks[0].job.progress,20);assert.equal(downloads,0);assert.equal(timers.length,1);
  assert.ok(storage.has('sjagent:bag-image-export-tasks:v1:42'));assert.equal(storage.has('sjagent:taobao-export-tasks'),false);
  state.remove('bix-one');state=h.render('useBagImageExport');assert.equal(state.tasks.length,0);h.dispose();
});
test('restored completed tasks are checked for expiration without downloading',async()=>{
  const saved={kind:'bag-images',job:{job_id:'bix-old',product_id:12,status:'completed',steps:[]},productName:'Old bag',productId:12,createdAt:1,includeMainImage:true};
  const calls=[];
  const h=harness('use-bag-image-export.ts',{
    me:async()=>({user:{id:42}}),bagImageExportJobs:async ids=>{calls.push(ids);return {list:[]};}
  },{window:{localStorage:{getItem:()=>JSON.stringify([saved]),setItem:()=>{}},setInterval:()=>1,clearInterval:()=>{}}});
  h.render('useBagImageExport');await flush();await flush();
  const state=h.render('useBagImageExport');
  assert.equal(calls.length,1);assert.equal(state.tasks[0].expired,true);h.dispose();
});
