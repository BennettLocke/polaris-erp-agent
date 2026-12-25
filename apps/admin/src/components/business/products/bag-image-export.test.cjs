const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { test } = require('node:test');
const ts = require('typescript');
const { execFileSync } = require('node:child_process');
function load(file, globals = {}) {
  const exports = {};
  vm.runInNewContext(ts.transpileModule(fs.readFileSync(file, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 }
  }).outputText, { exports, ...globals });
  return exports;
}
const helpers = () => load(path.join(__dirname, 'bag-image-export-helpers.ts'));
const job = (extra = {}) => ({ job_id:'bix-one', product_id:12, status:'running', progress:10, steps:[], include_main_image:true, ...extra });
const task = (extra = {}) => ({ kind:'bag-images', job:job(), productName:'Bag', productId:12, createdAt:1, includeMainImage:true, ...extra });
test('bag routing is exact and legacy product types stay on legacy path', () => {
  for (const type of ['bag','bubble_bag']) assert.equal(helpers().isBagImageProduct({product_type:type}), true);
  for (const type of ['gift_box','box','',undefined,'accessory']) assert.equal(helpers().isBagImageProduct({product_type:type}), false);
});
test('bag storage is isolated and rejects legacy or malformed jobs', () => {
  const h = helpers();
  assert.notEqual(h.bagImageStorageKey(), 'sjagent:taobao-export-tasks');
  const result = h.parseBagImageTasks(JSON.stringify([task(),task({job:job({job_id:'legacy'})}),null]));
  assert.equal(result.length,1);
  assert.equal(result[0].kind,'bag-images');
  assert.equal(h.parseBagImageTasks('{bad').length,0);
});
test('poll reconciliation preserves unrequested tasks and expires missing or expired snapshots', () => {
  const h = helpers();
  const original = task();
  assert.equal(h.reconcileBagImageTasks([original],[],[])[0],original);
  assert.equal(h.reconcileBagImageTasks([original],['bix-one'],[])[0].expired,true);
  assert.equal(h.reconcileBagImageTasks([original],['bix-one'],[job({status:'expired'})])[0].job.status,'failed');
  assert.equal(h.reconcileBagImageTasks([original],['bix-one'],[job({status:'completed',progress:100})])[0].job.progress,100);
});
test('bag HTTP contract uses only bag endpoints, JSON manifest/UUID and blob download', async () => {
  const calls = [];
  const { api } = load(path.join(__dirname,'../../../api.ts'), { fetch:async (url,init) => {
    calls.push({url,init});
    return {ok:true,status:200,headers:{get:()=>null},json:async()=>({code:0,data:{list:[]}}),blob:async()=>new Blob(['zip'])};
  }, Blob });
  await api.bagImageExportPreview(12);
  await api.startBagImageExport(12,{manifest_token:'token',request_id:'uuid'});
  await api.bagImageExportJobs(['bix-one']);
  await api.downloadBagImageExportJob('bix-one');
  assert.deepEqual(calls.map(c=>c.url),['/api/product/12/bag-image-export/preview','/api/product/12/bag-image-export/jobs','/api/product/bag-image-export/jobs?ids=bix-one','/api/product/bag-image-export/jobs/bix-one/download']);
  assert.deepEqual(JSON.parse(calls[1].init.body),{manifest_token:'token',request_id:'uuid'});
  assert.equal(calls[1].init.method,'POST');
});
test('protected giftbox functions remain byte-for-byte identical to HEAD', () => {
  for (const file of ['admin/src/api.ts','admin/src/components/business/products/products-page.tsx']) {
    const current = fs.readFileSync(path.join(__dirname,'../../../../..',file),'utf8');
    const baseline = execFileSync('git',['show',`HEAD:apps/${file}`],{cwd:__dirname,encoding:'utf8'});
    const names = file.endsWith('api.ts') ? ['exportProductTaobaoDetail','startProductTaobaoDetailExport','productTaobaoDetailExportJob','productTaobaoDetailExportJobs','downloadProductTaobaoDetailExportJob'] : ['normalizeTaobaoJob','loadTaobaoExportTasks','saveTaobaoExportTasks','expiredTaobaoTask','TaobaoExportDialog','exportProductTaobaoDetail','downloadTaobaoExportTask','removeTaobaoExportTask'];
    function snippets(source) {
      const tree = ts.createSourceFile(file,source.replace(/\r\n/g,'\n'),ts.ScriptTarget.Latest,true,ts.ScriptKind.TSX);
      const found = {};
      function visit(node) { if(node.name && names.includes(node.name.getText(tree))) found[node.name.getText(tree)] = node.getText(tree); ts.forEachChild(node,visit); }
      visit(tree); return found;
    }
    assert.deepEqual(snippets(current),snippets(baseline));
  }
});

test('batch bag contract sends selected IDs and stable request data to independent endpoints', async () => {
  const calls = [];
  const { api } = load(path.join(__dirname, '../../../api.ts'), { fetch: async (url, init) => {
    calls.push({ url, init });
    return { ok: true, status: 200, json: async () => ({ code: 0, data: {} }) };
  } });
  await api.bagImageExportBatchPreview([12, 13]);
  await api.startBagImageExportBatch({ product_ids: [12, 13], manifest_token: 'batch-token', request_id: 'uuid' });
  assert.deepEqual(calls.map(call => call.url), ['/api/product/bag-image-export/batch/preview', '/api/product/bag-image-export/batch/jobs']);
  assert.ok(calls.every(call => call.init.method === 'POST'));
  assert.deepEqual(JSON.parse(calls[0].init.body), { product_ids: [12, 13] });
  assert.deepEqual(JSON.parse(calls[1].init.body), { product_ids: [12, 13], manifest_token: 'batch-token', request_id: 'uuid' });
});
