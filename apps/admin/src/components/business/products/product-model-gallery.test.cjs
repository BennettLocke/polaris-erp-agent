const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const ts = require('typescript');

const api = {};
vm.runInNewContext(ts.transpileModule(fs.readFileSync(__dirname + '/product-model-gallery.ts','utf8'), {
  compilerOptions:{ module:ts.ModuleKind.CommonJS, target:ts.ScriptTarget.ES2020 }
}).outputText,{exports:api, URL, location:{href:'https://shop.test/admin/'}});
const {galleryPhotos,neighbor,galleryStep} = api;
const red = {key:'1',name:'红色',image:'/red.jpg'};
const blue = {key:'2',name:'蓝色',image:'/blue.jpg'};
const {all,current} = galleryPhotos(['/red.jpg','/main.jpg'],['/detail.jpg','/main.jpg'],[red,blue],red,'/detail.jpg');

test('current color includes the SKU and its saved sample, all includes other colors',()=>{
  assert.deepEqual(Array.from(current,x=>x.src),['/red.jpg','/detail.jpg']);
  assert.deepEqual(Array.from(all,x=>x.label),['红色','主图 2','详情 1','蓝色']);
});
test('gallery normalizes fingerprints without altering sampling URLs or merging distinct image IDs',()=>{
  const src='https://SHOP.test:443/red.jpg?b=2&a=1#view';
  const result=galleryPhotos([src],['/red.jpg?a=1&b=2&x-oss-process=image/resize,w_200','/red.jpg?a=2'],[],red);
  assert.equal(result.all.length,2);
  assert.equal(result.all[0].src,src);
});
test('missing color falls back to all images, including when the gallery is empty',()=>{
  const result=galleryPhotos([],['/detail.jpg'],[blue],red);
  assert.equal(result.fallback,true);
  assert.equal(result.all.length,2);
  const empty=galleryPhotos([],[],[],red);
  assert.equal(empty.fallback,true);
  assert.equal(neighbor(empty.all,-1,1),undefined);
});
test('previous and next wrap within the visible scope and handle no selection',()=>{
  assert.equal(neighbor(current,0,-1).src,'/detail.jpg');
  assert.equal(neighbor(current,1,1).src,'/red.jpg');
  assert.equal(neighbor(all,-1,-1).src,'/blue.jpg');
  assert.equal(neighbor(all,-1,1).src,'/red.jpg');
  assert.equal(neighbor(all,1,-1).src,'/red.jpg');
});
test('arrow keys use the same navigation and leave editing controls alone',()=>{
  for(const [key,step] of [['ArrowLeft',-1],['ArrowRight',1]]) {
    assert.equal(neighbor(all,1,galleryStep({key})),all[1+step]);
    for(const tag of ['input','textarea','select']){
      assert.equal(galleryStep({key,target:{closest:selector=>selector.split(',').includes(tag)}}),0);
    }
    assert.equal(galleryStep({key,target:{isContentEditable:true}}),0);
    assert.equal(galleryStep({key,defaultPrevented:true}),0);
    assert.equal(galleryStep({key,metaKey:true}),0);
  }
  assert.equal(galleryStep({key:'Escape'}),0);
});
