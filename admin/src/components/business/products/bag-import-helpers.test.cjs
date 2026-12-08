const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { test } = require('node:test');
const ts = require('typescript');

function load(file, globals = {}) {
  assert.ok(fs.existsSync(file), `Missing implementation: ${file}`);
  const exports = {};
  vm.runInNewContext(ts.transpileModule(fs.readFileSync(file, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 }
  }).outputText, { exports, require: id => id.startsWith('.') ? load(path.resolve(path.dirname(file), `${id}.ts`)) : require(id), ...globals });
  return exports;
}
const helpers = () => load(path.join(__dirname, 'bag-import-helpers.ts'));
const item = (extra = {}) => ({ id:'one', revision:3, generated_revision:3, status:'ready',
  expires_at:'2099-01-01T00:00:00Z', preview_stale:false, ...extra });

const automaticQuad = [{x:.1,y:.2},{x:.8,y:.1},{x:.9,y:.9},{x:.2,y:.8}];
const plain = value => JSON.parse(JSON.stringify(value));

test('physical dimensions keep legacy template defaults, explicit mode and strict numeric drafts', () => {
  const {bagDefaultDimensions,bagDimensionsDraft,parseBagDimensions}=helpers();
  assert.deepEqual(plain(bagDefaultDimensions('岩茶')),{width:55,height:150});
  assert.deepEqual(plain(bagDefaultDimensions('红茶')),{width:52,height:110});
  assert.deepEqual(plain(bagDefaultDimensions('宽版')),{width:65,height:130});
  assert.deepEqual(plain(bagDimensionsDraft({bag_type:'宽版'})),{width:'65',height:'130',custom:false});
  assert.deepEqual(plain(bagDimensionsDraft({bag_type:'宽版',dimensions_mm:{width:70,height:140},dimensions_custom:true})),{width:'70',height:'140',custom:true});
  assert.deepEqual(plain(bagDimensionsDraft({bag_type:'岩茶'})),{width:'55',height:'150',custom:false});
  assert.deepEqual(plain(bagDimensionsDraft({bag_type:'红茶',dimensions_mm:{width:65.5,height:160},dimensions_custom:true})),{width:'65.5',height:'160',custom:true});
  assert.deepEqual(plain(parseBagDimensions('65.5','160')),{width:65.5,height:160});
  assert.deepEqual(plain(parseBagDimensions('10.05','100.5')),{width:10.05,height:100.5});
  assert.deepEqual(plain(parseBagDimensions('23.13','231.3')),{width:23.13,height:231.3});
  assert.deepEqual(plain(parseBagDimensions('60.06','30.03')),{width:60.06,height:30.03});
  for(const [w,h] of [['','150'],['NaN','150'],['Infinity','150'],['0','150'],['-55','150'],['55.555','150'],['301','150'],['55','501'],['300','30'],['10','500']]) {
    assert.equal(parseBagDimensions(w,h),null,`${w} x ${h}`);
  }
});

test('dimension changes compare actual sizes, not custom mode or numeric formatting', () => {
  const {bagDimensionsChanged}=helpers();
  assert.equal(typeof bagDimensionsChanged,'function');
  const legacy={bag_type:'岩茶'};
  assert.equal(bagDimensionsChanged(legacy,{width:55,height:150}),false);
  assert.equal(bagDimensionsChanged(legacy,{width:Number('55.00'),height:Number('150.0')}),false);
  assert.equal(bagDimensionsChanged(legacy,{width:55.01,height:150}),true);
  assert.equal(bagDimensionsChanged(legacy,{width:55,height:150.01}),true);
  assert.equal(bagDimensionsChanged(legacy,{width:52,height:110}),true,'default template change');
  const custom={bag_type:'岩茶',dimensions_mm:{width:60,height:160},dimensions_custom:true};
  assert.equal(bagDimensionsChanged(custom,{width:60,height:160}),false);
  assert.equal(bagDimensionsChanged(custom,{width:55,height:150}),true,'reset to template dimensions');
  assert.equal(bagDimensionsChanged({...custom,dimensions_mm:{width:55,height:150}},{width:55,height:150}),false,'resetting mode alone does not queue');
});

test('successful size PATCH owns generation even when the worker finishes or fails before the response', () => {
  const {bagSaveNeedsGeneration}=helpers();
  assert.equal(typeof bagSaveNeedsGeneration,'function');
  for(const status of ['queued','preparing','generating','ready','failed']) {
    assert.equal(bagSaveNeedsGeneration(item({status}),true),false,status);
  }
  for(const status of ['queued','preparing','generating']) {
    assert.equal(bagSaveNeedsGeneration(item({status}),false),false,status);
  }
  for(const status of ['ready','failed']) {
    assert.equal(bagSaveNeedsGeneration(item({status}),false),true,`${status} still supports explicit generation/retry`);
  }
});

test('bag focus centers the actual quad bounding box with room for every handle', () => {
  const { bagFocusTransform } = helpers();
  assert.equal(typeof bagFocusTransform, 'function');
  const viewport={width:800,height:600}, frame={width:752,height:376};
  const points=[{x:.62,y:.31},{x:.82,y:.29},{x:.85,y:.71},{x:.6,y:.69}];
  const before=JSON.stringify(points);
  const result=bagFocusTransform(viewport,frame,{crop:null,quad_points:points});
  assert.ok(result.zoom>1 && result.zoom<=8);
  const screen=p=>({x:400+result.pan.x+(p.x-.5)*frame.width*result.zoom,
    y:300+result.pan.y+(p.y-.5)*frame.height*result.zoom});
  for(const p of points) {
    const s=screen(p);
    assert.ok(s.x>=24 && s.x<=776 && s.y>=24 && s.y<=576);
  }
  assert.ok(Math.abs(screen({x:.725,y:.5}).x-400)<1e-9);
  assert.ok(Math.abs(screen({x:.725,y:.5}).y-300)<1e-9);
  assert.equal(JSON.stringify(points),before,'focus never rewrites detector points');
});

test('bag focus uses rectangle bounds and inverts zoom/pan without changing coordinates', () => {
  const { bagFocusTransform, normalizedBagPoint } = helpers();
  assert.equal(typeof bagFocusTransform, 'function');
  for(const frame of [{width:752,height:376},{width:276,height:552}]) {
    const crop={x:.1,y:.2,width:.2,height:.5};
    const result=bagFocusTransform({width:800,height:600},frame,{crop,quad_points:null});
    const rect={left:400+result.pan.x-frame.width*result.zoom/2,
      top:300+result.pan.y-frame.height*result.zoom/2,width:frame.width*result.zoom,height:frame.height*result.zoom};
    const point=normalizedBagPoint({x:rect.left+.17*rect.width,y:rect.top+.44*rect.height},rect);
    assert.ok(Math.abs(point.x-.17)<1e-9 && Math.abs(point.y-.44)<1e-9);
    assert.deepEqual(crop,{x:.1,y:.2,width:.2,height:.5});
  }
});

test('bag focus preserves extreme out-of-bounds points and can zoom below the manual zoom floor', () => {
  const { bagFocusTransform } = helpers();
  assert.equal(typeof bagFocusTransform, 'function');
  const points=[{x:-4,y:-2},{x:6,y:-2},{x:6,y:3},{x:-4,y:3}];
  const result=bagFocusTransform({width:320,height:240},{width:272,height:136},{crop:null,quad_points:points});
  assert.ok(result.zoom>0 && result.zoom<.25);
  for(const p of points) {
    const x=160+result.pan.x+(p.x-.5)*272*result.zoom;
    const y=120+result.pan.y+(p.y-.5)*136*result.zoom;
    assert.ok(x>=24 && x<=296 && y>=24 && y<=216);
  }
  assert.equal(points[0].x,-4);
});

test('bag focus rejects unavailable or invalid geometry and caps tiny valid targets', () => {
  const { bagFocusTransform } = helpers();
  assert.equal(typeof bagFocusTransform, 'function');
  const viewport={width:800,height:600}, frame={width:752,height:376};
  for(const geometry of [{crop:null,quad_points:null},{crop:null,quad_points:automaticQuad.slice(0,3)},
    {crop:null,quad_points:[{x:NaN,y:0},...automaticQuad.slice(1)]},
    {crop:{x:0,y:0,width:0,height:1},quad_points:null},
    {crop:{x:0,y:0,width:Infinity,height:1},quad_points:null},
    {crop:null,quad_points:Array.from({length:4},()=>({x:.5,y:.5}))}]) {
    assert.equal(bagFocusTransform(viewport,frame,geometry),null);
  }
  const geometry={crop:{x:.4,y:.4,width:.001,height:.001},quad_points:null};
  assert.equal(bagFocusTransform(viewport,frame,geometry).zoom,8);
  for(const size of [{width:0,height:600},{width:NaN,height:600}]) {
    assert.equal(bagFocusTransform(size,frame,geometry),null);
    assert.equal(bagFocusTransform(viewport,size,geometry),null);
  }
});

test('automatic points preserve four finite current-source corners exactly, including out-of-bounds or crossed points', () => {
  const { bagAutomaticPoints } = helpers();
  assert.equal(typeof bagAutomaticPoints, 'function');
  const current = item({rotation:0,auto_quad_points:automaticQuad});
  assert.deepEqual(plain(bagAutomaticPoints(current,0)),automaticQuad);
  for(const auto_quad_points of [undefined,null,[],automaticQuad.slice(0,3),
    [{x:Infinity,y:0},...automaticQuad.slice(1)]]) {
    assert.equal(bagAutomaticPoints({...current,auto_quad_points},0),null);
  }
  for(const auto_quad_points of [[{x:-.023,y:.1},{x:1.023,y:.1},{x:1.023,y:.9},{x:-.023,y:.9}],
    [automaticQuad[0],automaticQuad[2],automaticQuad[1],automaticQuad[3]]]) {
    assert.deepEqual(plain(bagAutomaticPoints({...current,auto_quad_points},0)),auto_quad_points);
    assert.equal(helpers().validBagGeometry(null,auto_quad_points),false,'displayable does not mean saveable');
  }
  assert.equal(bagAutomaticPoints(current,90),null,'unsaved rotation invalidates auto points');
  assert.equal(bagAutomaticPoints(current,0,true),null,'rotation round trip or source replacement stays invalidated');
});

test('automatic preview geometry is cloned, display-only and subordinate to manual points or crop', () => {
  const { bagGeometryWithAutomaticPoints } = helpers();
  assert.equal(typeof bagGeometryWithAutomaticPoints, 'function');
  const draft={crop:null,quad_points:null};
  const preview=bagGeometryWithAutomaticPoints(draft,automaticQuad);
  assert.deepEqual(plain(preview),{crop:null,quad_points:automaticQuad});
  preview.quad_points[0].x=.3;
  assert.equal(automaticQuad[0].x,.1);
  assert.deepEqual(draft,{crop:null,quad_points:null},'preview never promotes automatic points into the save draft');
  const manual=automaticQuad.map(p=>({x:p.x*.9,y:p.y*.9}));
  assert.deepEqual(plain(bagGeometryWithAutomaticPoints({crop:null,quad_points:manual},automaticQuad)),{crop:null,quad_points:manual});
  const crop={x:.2,y:.2,width:.4,height:.5};
  assert.deepEqual(plain(bagGeometryWithAutomaticPoints({crop,quad_points:null},automaticQuad)),{crop,quad_points:null});
  assert.deepEqual(plain(bagGeometryWithAutomaticPoints(draft,null)),draft);
});

test('only current, unexpired ready previews can be individually selected', () => {
  const { canSelectBagItem } = helpers();
  assert.equal(canSelectBagItem(item()), true);
  for (const status of ['queued','preparing','generating','failed','committing','committed','removed','expired']) {
    assert.equal(canSelectBagItem(item({status})), false);
  }
  for (const extra of [{preview_stale:true},{generated_revision:2},{generated_revision:null},{expires_at:'2000-01-01'}]) {
    assert.equal(canSelectBagItem(item(extra)), false);
  }
});
test('selection is never automatic and cannot survive a changed revision or failed preview', () => {
  const { selectedBagItems } = helpers();
  assert.equal(selectedBagItems([item()], {}).length, 0);
  assert.equal(selectedBagItems([item()], {one:3}).length, 1);
  assert.equal(selectedBagItems([item({revision:4,generated_revision:4})], {one:3}).length, 0);
  assert.equal(selectedBagItems([item({preview_stale:true})], {one:3}).length, 0);
});
test('invalidated selections are permanently pruned before a same-revision retry becomes ready', () => {
  const { pruneBagSelection } = helpers();
  assert.equal(typeof pruneBagSelection,'function');
  const selection=pruneBagSelection([item({status:'generating'})],{one:3});
  assert.equal(Object.keys(selection).length,0);
  assert.equal(helpers().selectedBagItems([item()],selection).length,0);
});
test('upload accepts multiple PNG or one ZIP and rejects mixed, empty or other files', () => {
  const { bagUploadError, bagDefaults } = helpers();
  for (const names of [['a.png','B.PNG'],['all.zip']]) assert.equal(bagUploadError(names.map(name=>({name}))), '');
  for (const names of [[],['a.png','all.zip'],['a.zip','b.zip'],['a.jpg']]) assert.ok(bagUploadError(names.map(name=>({name}))));
  for (const [type,price] of [['岩茶',18],['红茶',10],['宽版',18]]) {
    assert.equal(bagDefaults(type).price, price);
    assert.equal(bagDefaults(type).is_listed, true);
  }
});
test('upload limits reject oversize PNG/ZIP, total archive budget and more than 100 PNGs', () => {
  const { bagImportFileError } = helpers();
  assert.equal(typeof bagImportFileError,'function');
  const limits={image_bytes:20,archive_bytes:100,batch_bytes:100,image_pixels:100000000,max_files:100};
  assert.equal(bagImportFileError([{name:'a.png',size:20}],limits),'');
  assert.equal(bagImportFileError([{name:'a.zip',size:100}],limits),'');
  for(const files of [[{name:'a.png',size:21}],[{name:'a.zip',size:101}],Array.from({length:6},(_,i)=>({name:`${i}.png`,size:20})),Array.from({length:101},(_,i)=>({name:`${i}.png`,size:1})),[{name:'a.png',size:0}]]) {
    assert.ok(bagImportFileError(files,limits));
  }
  assert.ok(bagImportFileError([{name:'a.png',size:1}],null));
});

test('bag-specific limits honor independent batch and file caps and fail closed', () => {
  const { bagImportFileError } = helpers();
  const limits={image_bytes:100,archive_bytes:500,batch_bytes:120,image_pixels:100000000,max_files:2};
  assert.ok(bagImportFileError([{name:'a.png',size:70},{name:'b.png',size:70}],limits));
  assert.ok(bagImportFileError(Array.from({length:3},(_,i)=>({name:`${i}.png`,size:1})),limits));
  assert.ok(bagImportFileError([{name:'a.png',size:1}],{image_bytes:100,archive_bytes:500}));
});

test('source preview prefers bounded editor URL and never falls back when explicitly preparing', () => {
  const { bagEditorSource } = helpers();
  assert.equal(typeof bagEditorSource,'function');
  assert.equal(bagEditorSource({source_url:'original'}),'original');
  assert.equal(bagEditorSource({source_url:'original',editor_url:'preview'}),'preview');
  assert.equal(bagEditorSource({source_url:'original',editor_url:null}),null);
});

test('normalized points invert the transformed rotated image bounds and clamp dragging', () => {
  const { normalizedBagPoint } = helpers();
  assert.equal(typeof normalizedBagPoint,'function');
  const rect={left:-130,top:45,width:1800,height:900};
  assert.equal(JSON.stringify(normalizedBagPoint({x:320,y:720},rect)),JSON.stringify({x:.25,y:.75}));
  assert.equal(JSON.stringify(normalizedBagPoint({x:-300,y:2000},rect)),JSON.stringify({x:0,y:1}));
  assert.equal(normalizedBagPoint({x:1,y:2},{...rect,width:0}),null);
});

test('geometry allows cleared or complete bounded clockwise quads, never partial or conflicting shapes', () => {
  const { validBagGeometry } = helpers();
  assert.equal(typeof validBagGeometry,'function');
  const quad=[{x:.1,y:.2},{x:.8,y:.1},{x:.9,y:.9},{x:.2,y:.8}];
  assert.equal(validBagGeometry(null,null),true);
  assert.equal(validBagGeometry(null,[]),true);
  assert.equal(validBagGeometry(null,quad),true);
  for(let count=1;count<4;count++) assert.equal(validBagGeometry(null,quad.slice(0,count)),false);
  assert.equal(validBagGeometry({x:0,y:0,width:1,height:1},quad),false);
  assert.equal(validBagGeometry(null,[quad[0],quad[2],quad[1],quad[3]]),false);
  assert.equal(validBagGeometry(null,[{x:NaN,y:0},...quad.slice(1)]),false);
  assert.equal(validBagGeometry(null,[{x:-.1,y:0},...quad.slice(1)]),false);
});
test('crop rectangle clamps both directions to normalized rotated-image bounds', () => {
  const { normalizedBagCrop } = helpers();
  const crop = normalizedBagCrop({x:120,y:90},{x:20,y:10},{left:20,top:10,width:100,height:80});
  assert.equal(JSON.stringify(crop), JSON.stringify({x:0,y:0,width:1,height:1}));
  assert.equal(normalizedBagCrop({x:10,y:10},{x:10,y:10},{left:0,top:0,width:100,height:100}), null);
});
test('polling is active only for unexpired queue and commit states', () => {
  const { hasActiveBagItems } = helpers();
  for (const status of ['queued','preparing','generating','committing']) assert.equal(hasActiveBagItems([item({status})]), true);
  for (const status of ['ready','failed','committed','removed','expired']) assert.equal(hasActiveBagItems([item({status})]), false);
  assert.equal(hasActiveBagItems([item({status:'queued',expires_at:'2000-01-01'})]), false);
  assert.equal(hasActiveBagItems([item({status:'failed',editor_pending:true})]),true);
  assert.equal(hasActiveBagItems([item({status:'failed',editor_pending:false})]),false);
});
test('timezone-less server ISO timestamps are interpreted as UTC, explicit offsets preserved', () => {
  const { bagTimestamp } = helpers();
  assert.equal(typeof bagTimestamp,'function');
  assert.equal(bagTimestamp('2026-12-03T10:00:00'),Date.parse('2026-12-03T10:00:00Z'));
  assert.equal(bagTimestamp('2026-12-03T18:00:00+08:00'),Date.parse('2026-12-03T10:00:00Z'));
});
test('both forms share the established strictly positive two-decimal bag price contract', () => {
  const { isValidBagPrice } = helpers();
  assert.equal(typeof isValidBagPrice,'function');
  for(const price of ['0.01','18','10.25','9999999999.99']) assert.equal(isValidBagPrice(price),true,price);
  for(const price of ['0','0.00','-1','1.234','10000000000','1e2','',' 18 ']) assert.equal(isValidBagPrice(price),false,price);
});
test('listing uses square checkboxes and unsaved navigation uses an app dialog', () => {
  const dialog=fs.readFileSync(path.join(__dirname,'bag-import-dialog.tsx'),'utf8');
  const editor=fs.readFileSync(path.join(__dirname,'bag-import-editor.tsx'),'utf8');
  assert.doesNotMatch(dialog+editor,/\bSwitch\b|window\.confirm/);
  assert.match(dialog,/pendingNavigation/);
  assert.match(dialog,/isValidBagPrice/);
  assert.match(editor,/isValidBagPrice/);
});
function apiHarness() {
  const requests = [];
  class FormData { entries=[]; append(...entry) {this.entries.push(entry);} }
  const {api} = load(path.join(__dirname,'../../../api.ts'), { FormData,
    fetch:async (url,init) => { requests.push({url,init}); return {ok:true,status:200,json:async()=>({code:0,data:{id:'batch',batches:[]}})}; }
  });
  return {api,requests};
}

test('bag import limits use the dedicated API without changing general upload limits', async () => {
  const {api,requests}=apiHarness();
  assert.equal(typeof api.bagImportLimits,'function');
  await api.bagImportLimits();
  assert.equal(requests[0].url,'/api/product/bag-import/limits');
  await api.agentUploadLimits();
  assert.equal(requests[1].url,'/api/images/upload-limits');
});
test('bag import API uses fixed multipart names, credentials and request UUID without chat', async () => {
  const {api,requests} = apiHarness();
  assert.equal(typeof api.createBagImportBatch, 'function');
  await api.createBagImportBatch([{name:'a.png'},{name:'b.png'}], {request_id:'uuid',bag_type:'岩茶',price:18,is_listed:true});
  assert.equal(requests[0].url,'/api/product/bag-import/batches');
  assert.equal(requests[0].init.credentials,'include');
  assert.equal(requests[0].init.headers,undefined);
  assert.equal(JSON.stringify(requests[0].init.body.entries.map(e=>e[0])),JSON.stringify(['files','files','request_id','bag_type','price','is_listed']));
  await api.createBagImportBatch([{name:'all.zip'}], {request_id:'uuid',bag_type:'红茶',price:10,is_listed:false});
  assert.equal(requests[1].init.body.entries[0][0],'archive');
  assert.equal(requests[1].init.body.entries.at(-1)[1],'0');
});
test('bag import API preserves revisions, abort signal and async commit payload', async () => {
  const {api,requests} = apiHarness();
  assert.equal(typeof api.bagImportBatches,'function');
  const signal = {};
  await api.bagImportBatches({signal});
  await api.bagImportBatch('a/b',{signal});
  await api.patchBagImportItem('one',{revision:3,title:'new',crop:null});
  await api.replaceBagImportSource('one',{name:'new.png'},4);
  await api.generateBagImportItem('one',5);
  await api.removeBagImportItem('one',6);
  await api.commitBagImportBatch('batch',[{id:'one',revision:7}],true);
  assert.equal(requests[0].init.signal,signal);
  assert.equal(requests[1].url,'/api/product/bag-import/batches/a%2Fb');
  assert.equal(requests[2].init.method,'PATCH');
  assert.equal(JSON.parse(requests[2].init.body).revision,3);
  assert.equal(requests[3].init.body.entries[1][1],'4');
  assert.equal(JSON.parse(requests[4].init.body).revision,5);
  assert.equal(requests[5].init.method,'DELETE');
  assert.equal(requests[6].url,'/api/product/bag-import/batches/batch/commit');
  assert.equal(requests[6].init.body,JSON.stringify({items:[{id:'one',revision:7}],confirm_updates:true}));
});
