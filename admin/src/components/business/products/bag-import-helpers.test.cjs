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
  const limits={image_bytes:20,archive_bytes:100};
  assert.equal(bagImportFileError([{name:'a.png',size:20}],limits),'');
  assert.equal(bagImportFileError([{name:'a.zip',size:100}],limits),'');
  for(const files of [[{name:'a.png',size:21}],[{name:'a.zip',size:101}],Array.from({length:6},(_,i)=>({name:`${i}.png`,size:20})),Array.from({length:101},(_,i)=>({name:`${i}.png`,size:1})),[{name:'a.png',size:0}]]) {
    assert.ok(bagImportFileError(files,limits));
  }
  assert.ok(bagImportFileError([{name:'a.png',size:1}],null));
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
