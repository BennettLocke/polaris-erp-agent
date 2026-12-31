const assert = require('node:assert/strict');
const { test } = require('node:test');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');

function functions(file, names, context = {}) {
  const filename = path.join(__dirname, file);
  const source = ts.createSourceFile(filename, fs.readFileSync(filename, 'utf8'), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const declarations = new Map();
  function visit(node) {
    if (ts.isFunctionDeclaration(node) && node.name) declarations.set(node.name.text, node);
    ts.forEachChild(node, visit);
  }
  visit(source);
  const printer = ts.createPrinter();
  const code = names.map((name) => {
    assert.ok(declarations.has(name), `${name} is missing`);
    return printer.printNode(ts.EmitHint.Unspecified, declarations.get(name), source).replace(/^export /, '');
  }).join('\n');
  const exports = {};
  vm.runInNewContext(ts.transpileModule(`${code}\nObject.assign(exports, { ${names.join(',')} });`, {
    fileName: 'editor-test.tsx',
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, jsx: ts.JsxEmit.ReactJSX },
  }).outputText, { exports, ...context });
  return exports;
}

const editorFunctions = ['isProductModelHex', 'reconcileProductModelConfig', 'replaceProductModelConfig', 'updateProductModelColor', 'isProductModelConfigValid'];
const selection = () => functions('product-model-material-selection.ts', ['productModelMaterialIndices', 'withProductModelMaterials']);
const editor = () => functions('product-model-editor.tsx', editorFunctions, selection());
const config = (patch = {}) => ({ version: 1, asset_id: 9, material_index: 3, sku_colors: { '10': '#AABBCC', new_1: '#123456' }, default_sku_key: '10', camera_direction: [1, 0, 0], default_pose: 'open', ...patch });
const plain = (value) => JSON.parse(JSON.stringify(value));

test('sample records follow selected materials, SKU edits and model replacement', () => {
  const { reconcileProductModelConfig: reconcile, replaceProductModelConfig: replace } = editor();
  const c = {version:2,asset_id:5,material_indices:[2,3],sku_colors:{s:'#F34400'},
    material_colors:{s:{3:'#F54700'}},samples:{s:{closed:{value:'#F34400',material:2},open:{value:'#F54700',material:3}}}};
  assert.deepEqual(plain(reconcile(c,[{key:'s'}]).samples),c.samples);
  assert.deepEqual(plain(reconcile(c,[]).samples),{});
  assert.deepEqual(plain(reconcile({...c,sku_colors:{s:'#AAAAAA'}},[{key:'s'}]).samples),{s:{open:c.samples.s.open}});
  assert.deepEqual(plain(reconcile({...c,material_indices:[2]},[{key:'s'}]).samples),{s:{closed:c.samples.s.closed}});
  assert.equal(replace(c,11).samples,undefined);
});

test('model replacement retains SKU colors but resets asset-specific calibration and target', () => {
  const original = config();
  const next = editor().replaceProductModelConfig(original, 22);
  const { material_index, ...common } = original;
  assert.deepEqual(plain(next), { ...common, version: 2, asset_id: 22, material_indices: [], camera_direction: null });
  assert.notEqual(next.sku_colors, original.sku_colors);
  assert.deepEqual(plain(editor().replaceProductModelConfig(null, 22).sku_colors), {});
});

test('reconciliation prunes deleted SKUs and defaults only to configured valid colors', () => {
  const { reconcileProductModelConfig } = editor();
  const choices = [{ key: 'new_1', name: 'Renamed' }, { key: 'new_2', name: 'Unset' }];
  const next = reconcileProductModelConfig(config(), choices);
  assert.deepEqual(plain(next.sku_colors), { new_1: '#123456' });
  assert.equal(next.default_sku_key, 'new_1');
  assert.equal(reconcileProductModelConfig(config({ sku_colors: { new_1: '#12' } }), choices).default_sku_key, null);
  assert.equal(reconcileProductModelConfig(null, choices), null);
});

test('partial HEX stays in the draft and blocks saving instead of retaining a stale color', () => {
  const { updateProductModelColor, isProductModelConfigValid } = editor();
  const next = updateProductModelColor(config(), '10', '#AA');
  assert.equal(next.sku_colors['10'], '#AA');
  assert.equal(isProductModelConfigValid(next), false);
  assert.equal(isProductModelConfigValid(updateProductModelColor(next, '10', '#abcdef')), true);
  assert.equal(isProductModelConfigValid(config({ material_index: null })), false);
  assert.equal(isProductModelConfigValid(null), true);
});

test('clearing a color leaves it unset and chooses the next configured default', () => {
  const next = editor().updateProductModelColor(config(), '10', '');
  assert.equal(Object.hasOwn(next.sku_colors, '10'), false);
  assert.equal(next.default_sku_key, 'new_1');
  const empty = editor().updateProductModelColor(next, 'new_1', '');
  assert.deepEqual(plain(empty.sku_colors), {});
  assert.equal(empty.default_sku_key, null);
});

test('default color fallback follows current SKU order rather than numeric object key order', () => {
  const choices = [{ key: '99', name: 'First' }, { key: '10', name: 'Second' }];
  const next = editor().updateProductModelColor(config({ sku_colors: { '99': '#999999', '10': '#111111', '1': '#000000' }, default_sku_key: '1' }), '1', '', choices);
  assert.equal(next.default_sku_key, '99');
});

test('finishing an upload preserves the latest SKU draft rather than the upload-start snapshot', async () => {
  let emitted;
  const current = config({ sku_colors: { '10': '#12' }, default_sku_key: null });
  const { upload } = functions('product-model-editor.tsx', ['upload'], {
    ...editor(), file: undefined, disabled: false, uploadLock: { current: false }, active: { current: true },
    MAX_MODEL_BYTES: 50 * 1024 * 1024, config: config(), colors: [{ key: '10', name: 'Old' }, { key: 'new_1', name: 'Deleted' }],
    latestDraft: { current: { config: current, colors: [{ key: '10', name: 'Renamed' }] } },
    preflight:{current:null}, AbortController, analyzer:()=>undefined, setPreview(){},
    openLocal(){}, task:{current:null}, setPending(){},setDraft(){},setStatus(){},setMissing(){},
    chooseMaterials:()=>[],preview:null,local:null,setUploadError(){},
    onMeasured: undefined, onBusyChange() {}, setUploading() {}, setProgress() {}, setError() {}, onUploaded() {}, onChange() {},
    onConfigChange: (value) => { emitted = value; }, api: { uploadProductModel: async () => ({ id: 22 }) },
  });
  await upload({ name: 'replacement.glb', size: 1024 });
  assert.deepEqual(plain(emitted.sku_colors), { '10': '#12' });
  assert.deepEqual(plain(emitted.material_indices), []);
});

test('regions, gold, linings and stitches are excluded from the Yanwei finish',()=>{
  const {chooseMaterials,chooseLiningMaterials}=functions("product-model-material-selection.ts",["chooseMaterials","chooseLiningMaterials"]);
  const names=["盒身 · 内盒包纸","盒盖 · 哑光布纹","侧面 · 三角凹凸压纹","黑卡 · 哑光内衬","内托 · 香槟金卡","小盒内衬 · 柔金卡","标志 · 亮金烫箔","烫印底 · 铜金","小盒面纸 · 布纹外套","盒盖设计区域","侧面缝线"];
  assert.deepEqual(plain(chooseMaterials(names.map((name,index)=>({name,index})))),[0,1,2,8]);
  assert.deepEqual(plain(chooseLiningMaterials(names.map((name,index)=>({name,index})))),[4]);
  assert.deepEqual(plain(chooseLiningMaterials([{index:3,name:"内衬设计区域"},{index:7,name:"内衬"}])),[7]);
});

test('shared lining stays separate on select all, remap, reset and replacement',()=>{
  const {withProductModelMaterials}=selection();
  const draft={...withProductModelMaterials(config(),[1]),lining:{indices:[4],color:'#C09A63'}};
  const all=withProductModelMaterials(draft,[0,1,2,3,4,5]);
  assert.deepEqual(plain(all.material_indices),[0,1,2,3,5]);
  assert.ok(editor().isProductModelConfigValid(all));
  assert.equal(editor().isProductModelConfigValid({...all,lining:{indices:[1],color:'#C09A63'}}),false);
  assert.equal(editor().isProductModelConfigValid({...all,lining:{indices:[4],color:'#FFF'}}),false);
  const next=page().productModelConfigForSave(draft,[{id:'',model_key:'new_1',spec:'Orange'}]);
  assert.deepEqual(plain(next.lining),draft.lining);
  assert.equal(editor().replaceProductModelConfig(next,88).lining,undefined);
  let reset;
  const nodes=renderEditor({model:{id:9,materials:[{index:1,name:'盒盖'},{index:4,name:'内托'}]},
    config:draft,colors:[],onDraft:v=>{reset=v;}});
  nodes.find(n=>n.type==='ProductModelLining').props.onChange(undefined);
  assert.equal(Object.hasOwn(reset,'lining'),false);
  assert.deepEqual(plain(reset.sku_colors),draft.sku_colors);
});

test('HEX validation accepts only complete six-digit colors, with no color guessing', () => {
  const { isProductModelHex } = editor();
  for (const value of ['#000000', '#abcdef', '#ABC123']) assert.equal(isProductModelHex(value), true);
  for (const value of ['', '#FFF', 'red', 'ABCDEF', '#12345G', '#12345678']) assert.equal(isProductModelHex(value), false);
});

function page(context = {}) {
  return functions('products-page.tsx', ['productModelColorChoices', 'productModelConfigForSave'], { ...editor(), ...context });
}

test('unsaved SKU identity survives rename, delete and reorder while save keys match base indices', () => {
  const { productModelColorChoices, productModelConfigForSave } = page();
  const first = { id: '', model_key: 'new_0', spec: 'First' };
  const second = { id: '', model_key: 'new_1', spec: 'Second' };
  const third = { id: '99', spec: '' };
  const reordered = [third, { ...second, spec: 'Renamed' }];
  assert.deepEqual(plain(productModelColorChoices([first, second])), [{ key: 'new_0', name: 'First' }, { key: 'new_1', name: 'Second' }]);
  assert.deepEqual(plain(productModelColorChoices(reordered)), [{ key: '99', name: '默认颜色' }, { key: 'new_1', name: 'Renamed' }]);
  const draft = config({ sku_colors: { new_0: '#111111', new_1: '#222222', '99': '#999999' }, default_sku_key: 'new_1' });
  const submitted = productModelConfigForSave(draft, [second, third]);
  assert.deepEqual(plain(submitted.sku_colors), { new_0: '#222222', '99': '#999999' });
  assert.equal(submitted.default_sku_key, 'new_0');
  assert.equal(draft.sku_colors.new_1, '#222222');
});

test('material overrides follow draft keys and are not reused across assets', () => {
  const {productModelConfigForSave}=page();
  const draft=selection().withProductModelMaterials(config(), [2,3]);
  draft.material_colors={'10':{'2':'#DDAA33'},new_1:{'3':'#001122'}};
  const next=productModelConfigForSave(draft,[{id:'',model_key:'new_1',spec:'Orange'}]);
  assert.deepEqual(plain(next.material_colors),{new_0:{'3':'#001122'}});
  assert.equal(editor().replaceProductModelConfig(next,11).material_colors,undefined);
  assert.deepEqual(plain(selection().withProductModelMaterials(next,[2]).material_colors.new_0),{});
});

test('product payload includes config-only edits atomically and omits untouched config', () => {
  const ctx = {
    isBag:false, pouch:false, flatChanged:false, specs: [], effectiveStockItem: true, proof:undefined, modelChanged: false, model: { id: 9 }, modelConfig: config(), modelConfigChanged: true,
    isCreate: false, productId: 7, title: 'Product', productType: 'gift_box', categoryIds: [1], manufacturerId: '0', status: 0,
    oneCase: false, casePackQty: '', detailImages: [], mainImages: [], detailImagesToHtml: () => '', ...page(),
  };
  ctx.initialDims = {current: ['', '', '']};
  ctx.dims = ['35', '22.3', '7.2'];
  const build = () => functions('products-page.tsx', ['buildPayload'], ctx).buildPayload();
  assert.equal(Object.hasOwn(build(), 'flat_design'), false);
  ctx.flatChanged=true;
  ctx.flat={revision:1,faces:[{id:"front",name:"正面",width:100,height:80}]};
  assert.deepEqual(build().flat_design,ctx.flat);
  ctx.isBag = true;
  assert.equal(Object.hasOwn(build(), 'flat_design'), false);
  ctx.isBag = false;
  ctx.specs=[{model_key:"new_2",spec:"咖色"},{id:7,spec:"黑色"}];
  ctx.flat={...ctx.flat, automatic:true, sku_colors:{new_2:"#634538",7:"#171717",8:"#FFFFFF"}};
  assert.deepEqual(plain(build().flat_design),{revision:1,faces:[],sku_colors:{new_0:"#634538",7:"#171717"}});
  ctx.specs=[];
  ctx.flatChanged=false;
  assert.deepEqual(Array.from(build().dimensions_mm), [350,223,72]);
  ctx.initialDims.current = [...ctx.dims];
  assert.equal(Object.hasOwn(build(), 'dimensions_mm'), false);
  ctx.dims = ['', '', ''];
  assert.equal(build().dimensions_mm, null);
  const dirty = build();
  assert.ok(Object.hasOwn(dirty, 'model_config'));
  assert.equal(Object.hasOwn(dirty, 'model_asset_id'), false);
  ctx.modelConfigChanged = false;
  assert.equal(Object.hasOwn(build(), 'model_config'), false);
  ctx.proof = {assetId:9,revision:2,visible:false};
  assert.deepEqual(build().model_proof,ctx.proof);
  assert.equal(Object.hasOwn(build(), 'model_config'), false);
  ctx.proof = undefined;
  ctx.modelConfigChanged = true; ctx.modelChanged = true; ctx.model = null; ctx.modelConfig = null;
  assert.equal(build().model_config, null);
  assert.equal(build().model_asset_id, null);
});

test('blank pouch selection overrides a stale product type on create and edit', () => {
  const categories = [{id:9, product_type:'bag', name:'空白泡袋'}, {id:8, product_type:'gift_box', name:'礼盒'}];
  let categoryIds = [], type;
  const ctx = {categories, categoryIds, setCategoryIds:ids => {categoryIds = ids;}, setProductType:t => {type=t;}};
  const load = () => functions('products-page.tsx', ['createProductDraft','categoryProductType','toggleCategory'], {...ctx, categoryIds});
  assert.equal(load().createProductDraft(categories,'other',9).product_type, 'bag');
  load().toggleCategory(8);
  load().toggleCategory(9);
  assert.equal(type,'gift_box');
  load().toggleCategory(8);
  assert.equal(type,'bag');
});

test('save rejects incomplete HEX before calling the product API', async () => {
  let saves = 0, message = '';
  const { save } = functions('products-page.tsx', ['save'], {
    isBag:false, pouch:false, flatChanged:false, ...editor(), modelConfig: config({ sku_colors: { '10': '#12' } }), modelUploading: false, saving: false, loading: false,
    title: 'Product', categoryIds: [1], productType: 'gift_box', dims: ['', '', ''], setError: (value) => { message = value; },
    setSaving: () => {}, api: { saveProduct: async () => { saves++; } }, buildPayload: () => ({}),
    releaseStagedModels: () => {}, model: null, queryClient: { invalidateQueries() {} }, queryKeys: { products: { root: [] } },
    onSaved() {}, onClose() {}, isCreate: false,
  });
  await save();
  assert.equal(saves, 0);
  assert.ok(message);
});

function renderEditor(props, open = true) {
  let draftHook = true;
  const context = { require, ...selection(), ProductModelLining:'ProductModelLining', MAX_MODEL_BYTES: 50 * 1024 * 1024, useEffect() {}, useState(value) {
    if (value === null && draftHook) {
      draftHook = false;
      return [open ? props.config : null, (next) => { if (next) props.onDraft?.(next); }];
    }
    return [value, () => {}];
  }, useRef: (value) => ({ current: value }) };
  let id = 0;
  Object.assign(context, functions("product-model-sample-id.ts", ["staleSamples"]));
  context.useId = () => `field-${id++}`;
  for (const name of ['AlertDialog','AlertDialogContent','AlertDialogHeader','AlertDialogTitle','AlertDialogDescription','AlertDialogFooter','AlertDialogCancel','AlertDialogAction','Skeleton', 'Checkbox', 'FieldSet', 'FieldLegend', 'Box', 'Palette', 'Loader2', 'Pipette', 'Trash2', 'Upload', 'X', 'Badge', 'Button', 'Empty', 'EmptyContent', 'EmptyHeader', 'EmptyTitle', 'Field', 'FieldGroup', 'FieldLabel', 'Input', 'Select', 'SelectContent', 'SelectGroup', 'SelectItem', 'SelectTrigger', 'SelectValue', 'Suspense', 'ProductModelPreview']) context[name] = name;
  const loaded = functions('product-model-editor.tsx', [...editorFunctions, 'ModelSkuColor', 'ProductModelEditor'], context);
  const tree = loaded.ProductModelEditor({proof:{enabled:false,boards:[]},...props});
  const nodes = [];
  function visit(value) {
    if (Array.isArray(value)) return value.forEach(visit);
    if (!value || typeof value !== 'object') return;
    if (typeof value.type === 'function') return visit(value.type(value.props));
    nodes.push(value);
    visit(value.props?.children);
  }
  visit(tree);
  return nodes;
}

test('settings only mount in the preview, and completion applies the draft', () => {
  const changes = [];
  const props = {
    model: {id:9,file_name:'box.glb',byte_size:1024,animation_count:0,materials:[{index:3,name:'Body'}]},
    config:config(), colors:[{key:'10',name:'红色'}], disabled:false,
    onCommit:next=>changes.push(next)
  };
  const closed = renderEditor(props, false);
  assert.ok(closed.some(n=>n.type==='Button' && n.props.children.includes('进入工作台')));
  assert.ok(!closed.some(n=>['Checkbox','ProductModelPreview','Input'].includes(n.type)));
  const nodes = renderEditor(props);
  assert.equal(nodes.find(n=>n.type==='ProductModelPreview').props.activeColor,'#AABBCC');
  nodes.find(n=>n.type==='ProductModelPreview').props.onOpenChange(false);
  assert.equal(changes.length,0);
  nodes.find(n=>n.type==='ProductModelPreview').props.onSave(undefined,false);
  assert.equal(changes.length,1);
  assert.equal(changes[0],undefined); // Untouched colors must not overwrite a newer change.
});

test('editor controls keep original material indices and expose associated select labels', () => {
  const nodes = renderEditor({
    model: { id: 9, file_name: 'box.glb', byte_size: 1024, animation_count: 0, materials: [{ index: 4, name: '' }, { index: 7, name: 'Body' }, { index: 12, name: 'Body' }] },
    config: config(), colors: [{ key: '10', name: '红色' }, { key: 'new_1', name: '蓝色' }, { key: 'new_2', name: 'Unset' }], disabled: false,
    onChange() {}, onUploaded() {}, onBusyChange() {}, onConfigChange() {},
  });
  const labels = nodes.filter((node) => node.type === 'FieldLabel');
  for (const name of ['默认颜色']) {
    const label = labels.find((node) => node.props.children === name);
    assert.ok(label?.props.htmlFor);
    assert.ok(nodes.some((node) => node.type === 'SelectTrigger' && node.props.id === label.props.htmlFor));
  }
  const options = nodes.filter((node) => node.type === 'SelectItem');
  for (const index of [4, 7, 12]) {
    const option = nodes.find((node) => node.type === 'Checkbox' && node.props.id.endsWith(`-${index}`));
    assert.ok(option);
    assert.ok(labels.some(label => label.props.htmlFor === option.props.id));
  }
  assert.equal(options.filter((node) => node.props.value === 'new_2').length, 0);
  assert.equal(nodes.find((node) => node.props?.['aria-label'] === '红色 HEX 色值').props.value, '#AABBCC');
  assert.ok(nodes.find((node) => node.type === 'Button' && node.props['aria-label'] === '红色模型颜色'));
  assert.equal(nodes.find((node) => node.props?.['aria-label'] === 'Unset HEX 色值').props.value, '');
});

test('multi-select stages selection, restores legacy targets and permits clearing without deleting colors', () => {
  let emitted;
  const original = config({material_index:4});
  const props = {model:{id:9,file_name:'box.glb',byte_size:1024,animation_count:0,materials:[{index:4,name:'Body'},{index:7,name:'Body'}]},
    config:original,colors:[],disabled:false,onDraft:value=>{emitted=value;},onChange(){},onUploaded(){},onBusyChange(){}};
  let nodes = renderEditor(props);
  assert.equal(nodes.find(node=>node.type==='Checkbox' && node.props.id.endsWith('-4')).props.checked,true);
  nodes.find(node=>node.type==='Checkbox' && node.props.id.endsWith('-7')).props.onCheckedChange(true);
  assert.deepEqual(plain(emitted.material_indices),[4,7]);
  assert.equal(emitted.version,2);
  assert.equal(Object.hasOwn(emitted,'material_index'),false);
  assert.deepEqual(plain(emitted.camera_direction),original.camera_direction);
  nodes = renderEditor({...props,config:emitted});
  nodes.find(node=>node.type==='Checkbox' && node.props.id.endsWith('-4')).props.onCheckedChange(false);
  assert.deepEqual(plain(emitted.material_indices),[7]);
  nodes = renderEditor({...props,config:emitted});
  nodes.find(node=>node.type==='Button' && node.props.children==='全选').props.onClick();
  assert.deepEqual(plain(emitted.material_indices),[4,7]);
  nodes = renderEditor({...props,config:emitted});
  nodes.find(node=>node.type==='Button' && node.props.children==='清空').props.onClick();
  assert.deepEqual(plain(emitted.material_indices),[]);
  assert.equal(editor().isProductModelConfigValid(emitted),true);
  assert.deepEqual(plain(emitted.sku_colors),original.sku_colors);
  assert.equal(original.material_index,4);
});

test('typing incomplete HEX emits the partial draft and unbinding clears config', () => {
  let draft, model;
  const nodes = renderEditor({
    model: { id: 9, file_name: 'box.glb', byte_size: 1024, animation_count: 0, materials: [] }, config: config(),
    colors: [{ key: '10', name: '红色' }, { key: 'new_1', name: '蓝色' }], disabled: false,
    onChange: (value) => { model = value; }, onDraft: (value) => { draft = value; }, onConfigChange: (value) => { draft = value; }, onUploaded() {}, onBusyChange() {},
  });
  nodes.find((node) => node.props?.['aria-label'] === '红色 HEX 色值').props.onChange({ currentTarget: { value: '#12' } });
  assert.equal(draft.sku_colors['10'], '#12');
  assert.equal(editor().isProductModelConfigValid(draft), false);
  const unbind = nodes.find((node) => node.type === 'Button' && JSON.stringify(node.props.children).includes('解除绑定'));
  unbind.props.onClick();
  assert.equal(model, undefined, 'clicking unlink must first ask for confirmation');
  nodes.find(node=>node.type==='AlertDialogAction').props.onClick();
  assert.equal(model, null);
  assert.equal(draft, null);
});

test('unloaded model metadata shows skeletons rather than claiming no model is bound', () => {
  const nodes = renderEditor({model:null,config:null,colors:[],loading:true,disabled:true,onChange(){},onConfigChange(){},onUploaded(){},onBusyChange(){}});
  assert.ok(nodes.some(node=>node.props?.['aria-label']==='正在加载模型资料'));
  assert.equal(nodes.some(node=>node.type==='EmptyTitle'),false);
});

test('applying a different product resets config draft, dirty flag and temporary SKU identities', () => {
  const events = [], nextModelSkuKey = { current: 100 };
  const ctx = {
    ...page(), ...editor(), units: [], nextModelSkuKey,
    productCategoryIds: () => [], casePackQtyFromProduct: () => '', productImageUrl: () => '', detailImagesFromProduct: () => [],
    productSpecRows: () => [{ id: '10', spec: 'Existing' }, { id: '', spec: 'New' }],
    setModelConfig: (value) => events.push(['config', value]), setModelConfigChanged: (value) => events.push(['dirty', value]),
    setSpecs: (value) => events.push(['specs', value]),
  };
  for (const name of ['setFlat','setFlatChanged','setProposal','setTitle', 'setProductType', 'setCategoryIds', 'setManufacturerId', 'setManufacturerLabel', 'setManufacturerStatus', 'setStatus', 'setCasePackQty', 'setOneCase', 'setStockItem', 'setMainImages', 'setDetailImages', 'setMediaAssets', 'setModel', 'setModelChanged', 'setProof']) ctx[name] = () => {};
  ctx.initialDims = {current: []};
  ctx.setSizeLabel = value => {ctx.sizeLabel = value;};
  ctx.setDims = value => {ctx.dims = value;};
  const { applyProduct } = functions('products-page.tsx', ['applyProduct'], ctx);
  applyProduct({ model_config: config(), dimensions_mm: [350,223,72], size_label: "三小盒" });
  assert.equal(ctx.sizeLabel, "三小盒");
  assert.deepEqual(Array.from(ctx.dims), ['35','22.3','7.2']);
  applyProduct({ model_config: config(), dimensions_mm: [360,230] });
  assert.equal(ctx.sizeLabel, '');
  assert.deepEqual(Array.from(ctx.dims), ['36','23','']);
  assert.equal(events.find(([name]) => name === 'dirty')[1], false);
  assert.equal(nextModelSkuKey.current, 2);
  assert.equal(events.find(([name]) => name === 'specs')[1][1].model_key, 'new_1');
  events.length = 0;
  applyProduct({});
  assert.deepEqual(Array.from(ctx.dims), ['', '', '']);
  assert.equal(events.find(([name]) => name === 'config')[1], null);
});

test('missing color is a reversible server-side quality filter',()=>{
  const {toggleMissingColor}=functions('products-page.tsx',['toggleMissingColor']);
  assert.equal(toggleMissingColor(''),'missing_color');
  assert.equal(toggleMissingColor('missing_color'),'');
});

test('saving follows the next SPU whether the previous one left the queue or stayed',()=>{
  const {nextColorIndex}=functions('products-page.tsx',['nextColorIndex']);
  assert.equal(nextColorIndex([5,4,3],4,1),2);
  assert.equal(nextColorIndex([5,3],4,1),1);
  assert.equal(nextColorIndex([],4,0),0);
});

test('picker uses scaled canvas coordinates and commits the real 7 by 7 average',()=>{
  const lib={};
  vm.runInNewContext(ts.transpileModule(fs.readFileSync(path.join(__dirname,'product-model-sampling.ts'),'utf8'),{
    compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2020}
  }).outputText,{exports:lib});
  const {pointColor}=functions('flat-panel.tsx',['pointColor'],lib);
  const data=new Uint8ClampedArray(20*20*4);
  for(let i=0;i<data.length;i+=4)data.set([0,0,0,255],i);
  for(let y=7;y<=13;y++)for(let x=7;x<=13;x++)data.set([98,49,0,255],(y*20+x)*4);
  data.set([0,0,0,255],(10*20+10)*4);
  assert.equal(pointColor({data,width:20,height:20},{left:20,top:50,width:200,height:100},120,100),'#603000');
});

test('gift task separates pending, automatic and manually completed colors',()=>{
  const {colorStatus}=functions('gift-import.tsx',['colorStatus']);
  const s={total:2,auto_count:2,missing_color_skus:[]};
  assert.equal(colorStatus({...s,pending:true}),'正在自动取色');
  assert.equal(colorStatus(s),'2D 底色已全部自动取齐');
  assert.equal(colorStatus({...s,auto_count:1}),'2D 底色已全部补齐');
  assert.equal(colorStatus({...s,auto_count:0,missing_color_skus:[{},{}]}),'待补底色 2 款');
});

test('inline picked and suggested colors follow the missing SKU and original photo',()=>{
  const {colorChoices}=functions('gift-import.tsx',['colorChoices']);
  const row={skuId:'7',imageUrl:'a',colorName:'朱红'};
  const choices={'7':{imageUrl:'a',colorName:'朱红',value:'#921725'}};
  assert.deepEqual(plain(colorChoices([row],choices)),choices);
  assert.deepEqual(plain(colorChoices([{...row,imageUrl:'new'}],choices)),{});
  assert.deepEqual(plain(colorChoices([],choices)),{});
});

test('V4 replacement preview keeps all calibrated SKU colors and moves the lining to its declared slot', () => {
  const {replacementPalette} = functions('product-model-editor.tsx',['replacementPalette']);
  const sku_colors = ['#B11415','#684A43','#FF8400','#A08268','#69696D'];
  const old = config({sku_colors:{...sku_colors},default_sku_key:'2',lining:{indices:[2],color:'#584236'}});
  const defaults = {version:2,asset_id:631,material_indices:[0],lining:{indices:[1],color:'#FFFFFF'},
    sku_colors:{},default_sku_key:null,default_pose:'closed',camera_direction:null};
  assert.deepEqual(plain(replacementPalette(defaults,old)),{...defaults,sku_colors:old.sku_colors,
    default_sku_key:'2',lining:{indices:[1],color:'#584236'}});
  assert.deepEqual(defaults.sku_colors,{});
});
