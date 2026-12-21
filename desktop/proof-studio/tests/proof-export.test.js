import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
import {serializeModel} from '../scripts/proof-models.mjs';

// Run the actual ES3 export code. No Illustrator process or open document is needed.
const source=readFileSync('illustrator/host.jsx','utf8').replace('#include "regions.jsxinc"',
  readFileSync('illustrator/regions.jsxinc','utf8')).replace('#include "model-template.js"',
  readFileSync('illustrator/model-template.js','utf8'));

test('Host discovers models in APPDATA even if userData differs, reports a broken template and keeps the good one',()=>{
  const id='a'.repeat(64),bad='b'.repeat(64);
  const region=key=>({key,board:[280,205],size:[280,205],outline:[[0,0],[280,0],[280,205],[0,205]]});
  const good=serializeModel({name:'喜悦3小盒',clips:7,shared:true,regions:['front','back','inner1','inner2','inner3'].map(region)});
  function Folder(path){
    this.fsName=path;
    this.exists=path==='roaming/SJBZ-Proof/models';
    this.getFiles=()=>[id+'.txt',bad+'.txt',id+'.glb','readme.txt'].map(name=>({name}));
  }
  Folder.userData={fsName:'unrelated'};
  function File(path){
    this.exists=path.startsWith('roaming/');
    this.length=good.length;
    this.open=()=>true; this.close=()=>{};
    this.read=()=>path.includes(bad)?'bad':'\uFEFF'+good.replace(/\n/g,'\r')+'\r';
  }
  const context={File,Folder,$:{getenv:key=>key==='APPDATA'?'roaming':null}};
  vm.runInNewContext(source,context);
  const catalog=context.SJBZProof.models(true);
  assert.match(decodeURIComponent(catalog),/喜悦3小盒\|3\|1\|280 × 205/);
  assert.match(decodeURIComponent(catalog),/bbbbbb.*模板/);
  assert.equal(context.SJBZProof.models().split('\n').length,1);
});
test('Template errors identify the invalid board and field before creating a document',()=>{
  const context={};
  vm.runInNewContext(readFileSync('illustrator/model-template.js','utf8'),context);
  const region=key=>({key,board:[280,205],size:[280,205],outline:[[0,0],[280,0],[280,205],[0,205]]});
  const good=serializeModel({name:'喜悦3小盒',clips:7,shared:true,regions:['front','back','inner1'].map(region)});
  assert.throws(()=>context.sjParseTemplate(good.replace('front|','back|')),/第1张.*front.*back/);
  assert.throws(()=>context.sjParseTemplate(good.replace('inner1|280','inner1|0')),/第3张.*宽高/);
  assert.throws(()=>context.sjParseTemplate(good.replace('0,0,280,0','280,0,0')),/第1张.*坐标/);
});
function fixture(objects,fail=false) {
  const captures={}, width=350*72/25.4,height=223*72/25.4;
  const original=objects.map(o=>({...o,parent:{typename:'Layer'},duplicate(group){
    const copy=structuredClone(o);
    copy.translate=x=>{copy.dx=x;};
    group.pageItems.push(copy);
    return copy;
  }}));
  const art={visible:true,printable:true,pageItems:original,layers:[]};
  const bg={pathItems:[{note:'SJBZ1|#C11515|55|82'},{}]};
  const layers=[art],boards=['正面（外盖）','背面（盒底）'].map((name,i)=>({
    name:'SJ1045 · '+name,artboardRect:[i*1100,height,i*1100+width,0]
  }));
  const group={pageItems:[],pathItems:{add(){return {setEntirePath(path){group.mask=path;}};}}};
  boards.getActiveArtboardIndex=()=>1;
  layers.getByName=()=>bg;
  layers.add=()=>{
    const temp={groupItems:{add:()=>group},remove:()=>layers.shift()};
    layers.unshift(temp);
    d.activeLayer=temp;
    return temp;
  };
  const d={documentColorSpace:'RGB',activeLayer:art,layers,artboards:boards,selection:[original[0]],
    visibleBounds:[0,height,2400,0],imageCapture(file,rect,opts) {
      if(fail) throw Error('capture failed');
      assert.ok(rect[0]>2400 && opts.transparency && Math.abs(opts.resolution*width/72-2048)<.01);
      assert.ok(group.mask.every(([x])=>x>=rect[0]-.01 && x<=rect[2]+.01));
      const result={};
      function visit(item){
        if(item.hidden || item.clipping) return;
        if(item.pageItems) item.pageItems.forEach(visit);
        else result[item.id]=item.opacity;
      }
      group.pageItems.forEach(visit);
      captures[file.path]=result;
    }};
  const context={
    DocumentColorSpace:{RGB:'RGB'},BlendModes:{MULTIPLY:'multiply',NORMAL:'normal'},
    ElementPlacement:{PLACEATEND:2},ImageCaptureOptions:function(){},
    File:function(path){Object.assign(this,{path,exists:true,length:50});}
  };
  vm.runInNewContext(source,context);
  context.app={documents:[d],activeDocument:d};
  context.RGBColor=function(){};
  return {captures,d,original,art,bg,call:context.SJBZProof.call,run:()=>context.SJBZProof.exportSheets(d,{fsName:'test'})};
}
test('AI host reads old UV settings without editing, persists new height and gloss separately',()=>{
  const {bg,call}=fixture([]);
  bg.pathItems[1]={};
  const original=bg.pathItems[0].note;
  const status=()=>call('status').split('|');
  const legacy=status();
  assert.equal(legacy[0],'OK');
  assert.equal(legacy[3],'20');
  assert.equal(legacy[8],'52');
  assert.equal(bg.pathItems[0].note,original);
  assert.match(call('apply','#C11515','55','13','',legacy[7],'34'),/^OK/);
  assert.equal(status()[3],'13');
  assert.equal(status()[8],'34');
  assert.match(call('apply','#C11515','55','20','',legacy[7],'53'),/^ERR/);
  assert.equal(status()[8],'34');
});
const item=(id,opacity=100,mode='normal',note='')=>({id,typename:'PathItem',opacity,blendingMode:mode,note});
test('Illustrator 1.5 half-box duplicate board names remain usable without relabeling or swapping faces',()=>{
  const {d,bg,run,captures}=fixture([item('base')]);
  bg.pathItems[1]={};
  const name='SJ1045 · 小盒子（共用）';
  d.artboards.forEach(b=>b.name=name);
  run();
  assert.ok(captures['test/front-art.png'] && captures['test/back-art.png']);
  assert.deepEqual(d.artboards.map(b=>b.name),[name,name]);
  d.artboards[0].name='other';
  assert.throws(run,/请保留原画板/);
});
const group=(opacity,children,note='')=>({...item('group',opacity,'multiply',note),typename:'GroupItem',pageItems:children});

test('Multiply groups export at full strength once, retain UV, masks, manual grain and original document',()=>{
  const items=[
    group(30,[item('letters'),item('logo',100,'normal','[[SJ1045:uv]]')],'[[SJ1045:grain]]'),
    item('ink',30),item('grain',40,'normal','[[SJ1045:grain]]'),
    item('other',60,'multiply'),item('empty',0,'multiply'),
    group(50,[item('child',50,'multiply'),{...item('clipping'),clipping:true}]),
    item('uv',80,'multiply','[[SJ1045:uv]]'),{...item('hidden',23,'multiply'),hidden:true}
  ];
  const {captures,d,art,run,original}=fixture(items);
  assert.deepEqual([...run()],[0,2500,3000,6000]);
  for(const side of ['front','back']){
    const pass=name=>captures['test/'+side+'-'+name+'.png'];
    assert.deepEqual(pass('art'),{ink:30,logo:30,uv:80});
    assert.deepEqual(pass('grain'),{grain:40});
    assert.deepEqual(pass('uv'),{uv:80,logo:30});
    assert.deepEqual(pass('auto-3000'),{letters:100});
    assert.deepEqual(pass('auto-6000'),{other:100});
    assert.deepEqual(pass('auto-2500'),{child:100});
  }
  assert.equal(d.layers.length,1);
  assert.equal(d.activeLayer,art);
  assert.equal(d.selection[0],original[0]);
  assert.equal(original[0].opacity,30);
  assert.equal(original[0].blendingMode,'multiply');
  assert.equal(original[0].pageItems[1].opacity,100);
});
test('Export error cleans up only temporary layer and preserves original selection',()=>{
  const {d,art,run,original}=fixture([item('plain')],true);
  assert.throws(run,/capture failed/);
  assert.equal(d.activeLayer,art);
  assert.equal(d.layers.length,1);
  assert.equal(d.selection[0],original[0]);
});

for(const [mode,bag] of [['shared',''],['individual',''],['mapped',''],['shared','shared'],['individual','individual']])
test('Library document: '+mode+' bag: '+(bag||'none')+' artboards, clipping, model binding and re-open',()=>{
  const id='b'.repeat(64), captures=[];
  const regions=['front','back','inner1','inner2','inner3'].map((key,i)=>{
    const [w,h]=i<2?[280,205]:[64,150],gap=i===0?12:0;
    return {key,board:[w,h],size:[w-2*gap,h-2*gap],
      outline:[[gap,gap],[w-gap,gap],[w-gap,h-gap],[gap,h-gap]]};
  });
  const mapped=mode==='mapped';
  if(mapped)regions.forEach((r,i)=>Object.assign(r,{key:'panel'+(i+1),label:['上盖','下盖','左盒','中盒','右盒'][i],
    sheet:'sheet'+[1,2,3,4,3][i],pose:'closed',binding:{mesh:i,triangle:0,turn:0}}));
  let available=true, name='喜悦三小盒',shared=true,mask;
  function Folder(path){this.exists=true;this.fsName=path;this.getFiles=()=>[{name:id+'.txt'}];}
  Folder.userData={fsName:'memory'};
  function File(path){
    this.exists=available;this.path=path;this.length=100;
    this.open=()=>true;this.close=()=>{};
    this.read=()=>serializeModel({name,clips:5,regions,shared:!mapped&&shared,
      site:mapped?{assetId:1,revision:2,mode,spuId:1}:undefined,original:'a'.repeat(64),margins:[12,12,12,12]});
  }
  const context={File,Folder,DocumentColorSpace:{RGB:'RGB'},RGBColor:function(){},
    BlendModes:{MULTIPLY:'multiply',NORMAL:'normal'},
    ElementPlacement:{PLACEATEND:2},ImageCaptureOptions:function(){}};
  vm.runInNewContext(source,context);
  const layers=[],artboards=[];
  const d={name:'sample.ai',documentColorSpace:'RGB',layers,artboards,visibleBounds:[0,100,2400,0],
    imageCapture(file,r,opts){
      const span=Math.max(r[2]-r[0],r[1]-r[3]);
      assert.ok(Math.abs(span*opts.resolution/72-2048)<.01);
      assert.equal(mask.length,4);
      const inset=file.path.includes('/bag')?50:file.path.includes(mapped?'sheet1-':'front-')?12:0;
      assert.ok(Math.abs((mask[0][0]-r[0])*25.4/72-inset)<.01);
      captures.push(file.path);
    }};
  artboards.add=rect=>artboards.push({artboardRect:rect});
  artboards.setActiveArtboardIndex=()=>{};
  artboards.getActiveArtboardIndex=()=>0;
  layers.getByName=n=>layers.find(l=>l.name===n);
  layers.add=()=>{
    const paths=[];
    paths.add=paths.rectangle=()=>{
      const p={note:'',uuid:'uuid',setEntirePath(points){this.points=points;}};
      paths.unshift(p);
      return p;
    };
    const l={visible:true,printable:true,pathItems:paths,layers:[],pageItems:[],
      groupItems:{add:()=>({pathItems:{add:()=>({setEntirePath(points){mask=points;}})}})},
      remove:()=>layers.splice(layers.indexOf(l),1)};
    layers.unshift(l);
    d.activeLayer=l;
    return l;
  };
  context.app={executeMenuCommand(){},activeDocument:d,documents:{length:1,add(space,w,h){
    artboards.add([0,h,w,0]);layers.add();return d;
  }}};
  const host=context.SJBZProof;
  assert.deepEqual(host.models().split('|').slice(2),mapped?['0','0','280 × 205','','5','5','4']:['3','1','280 × 205','64 × 150','5']);
  host.create('#C11515|55|20|52',false,id,mode,'',bag);
  const boxCount=mapped?4:mode==='shared'?3:5;
  const bags=bag==='individual'?['bagFront','bagBack']:bag?['bagFront']:[];
  const count=boxCount+bags.length;
  assert.equal(artboards.length,count);
  if(mapped){
    assert.deepEqual(artboards.map(a=>a.name),['上盖','下盖','左盒','中盒'].map(n=>'SJ · bbbbbb · '+n));
    assert.equal(layers[0].pathItems[0].name,'中盒设计区域');
  }else{
  assert.equal(artboards[0].name,'SJ · bbbbbb · 正面（外盖）');
  assert.equal(artboards[1].name,'SJ · bbbbbb · 背面（盒底）');
  assert.equal(layers[0].pathItems[count-1].name,'正面设计区域');
  assert.equal(layers[0].pathItems[count-2].name,'背面设计区域');
  assert.equal(layers[0].pathItems.length,count);
  assert.equal(layers[0].printable,false);
  assert.equal(layers[0].locked,true);
  assert.equal(layers[0].pathItems[bags.length].name,mode==='shared'?'小盒子设计区域':'小盒子设计区域3');
  if(bag)assert.match(layers[0].pathItems[0].name,/提袋.*设计区域/);
  }
  host.update(d,'#FF0000|35|10|20');
  name='改名';
  vm.runInNewContext(source,context);
  const reopened=context.SJBZProof;
  const status=reopened.call('status').split('|');
  assert.deepEqual(status.slice(0,4),['OK','#FF0000','35','10']);
  assert.deepEqual(status.slice(8),['20',id,mode,...(bag?['',bag]:[])]);
  d.activeLayer.pageItems=[{parent:{typename:'Layer'},duplicate:()=>({translate(){},note:'',typename:'PathItem'})}];
  reopened.exportSheets(d,{fsName:'test'});
  const sheets=regions.slice(0,boxCount).map(r=>mapped?r.sheet:r.key).concat(bags);
  assert.deepEqual(captures,['art','grain','uv'].flatMap(pass=>sheets.map(key=>'test/'+key+'-'+pass+'.png')));
  assert.equal(layers.length,3);
  shared=false;
  assert.throws(()=>reopened.create('#FF0000|35|10|20',false,id,'shared'),mapped?/网站画板/:/独立设计/);
  available=false;
  assert.match(reopened.call('status'),/^ERR.*模型已缺失/);
});
