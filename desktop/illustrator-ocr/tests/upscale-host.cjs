const test=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const {join}=require('node:path');
const vm=require('node:vm');

function fixture({raster=false, fail=false}={}) {
  const files=new Set(['source.png']), selected=[40,390,290,210], events=[];
  const source={
    uuid:'a', typename:raster?'RasterItem':'PlacedItem',editable:true,opacity:100,blendingMode:0,
    geometricBounds:selected,visibleBounds:selected,boundingBox:[0,800,800,0],
    matrix:{mValueA:1,mValueB:0,mValueC:0,mValueD:-1},
    file:{fsName:'source.png',length:1200,name:'source.png',modified:'now',exists:true},
    remove(){events.push('delete original');}
  };
  const result={
    typename:'RasterItem',embedded:true,
    move(){events.push('move result');},
    remove(){events.push('remove result');},
    get geometricBounds(){const [x,y]=this.position;return [x,y,x+this.width,y-this.height+(fail==='bounds'?1:0)];}
  };
  const group={
    pageItems:[],move(){events.push('group');},remove(){events.push('remove group');},
    placedItems:{add(){return {embed(){
      if (fail==='embed') throw Error('no embed');
      group.pageItems=[result];
    }};}}
  };
  source.parent={typename:'Layer',groupItems:{add:()=>group}};
  const doc={selection:[source],exportSelectionAsPNG(f,opts){
    events.push('export');
    assert.equal(opts.horizontalScale,320);
    assert.ok(Math.abs(opts.verticalScale-800*100/180)<0.01);
    files.add(f.fsName);
  }};
  function File(name){
    this.fsName=name;
    this.length=100;
    Object.defineProperty(this,'exists',{get:()=>files.has(name)});
    this.remove=()=>files.delete(name);
  }
  const env={app:{documents:[doc],activeDocument:doc,userInteractionLevel:1,coordinateSystem:1},
    File,Folder:{temp:{fsName:'/temp'}},CoordinateSystem:{DOCUMENTCOORDINATESYSTEM:2},
    BlendModes:{NORMAL:0},UserInteractionLevel:{DONTDISPLAYALERTS:0},ElementPlacement:{PLACEBEFORE:0},
    ExportOptionsPNG24:function(){}};
  vm.runInNewContext(readFileSync(join(__dirname,'../panel/host.jsx'),'utf8'),env);
  const call=(op,id,arg)=>env.SJText.call(op,id,arg);
  function capture(){
    const [type,id,file,path]=call('upscale').split('|');
    assert.equal(type,'source');
    assert.ok(files.has(decodeURIComponent(file)));
    assert.equal(call('release',id),'ok');
    assert.equal(files.has(decodeURIComponent(file)),!raster);
    files.add(decodeURIComponent(path));
    return id;
  }
  return {source,call,capture,events,env,result};
}
test('keep original, embed once in original bounds, prevent replay',()=>{
  const f=fixture(), id=f.capture();
  assert.equal(f.call('replaceImage',id,'keep'),'done|1');
  assert.equal(f.source.hidden,true);
  assert.deepEqual(f.result.geometricBounds,[40,390,290,210]);
  assert.match(f.call('replaceImage',id,'keep'),/^error/);
  assert.deepEqual(f.events,['group','move result','remove group']);
});
test('embedded capture uses native pixels, not OCR sizing, removal only at end',()=>{
  const f=fixture({raster:true}), id=f.capture();
  assert.equal(f.call('replaceImage',id,'replace'),'done|1');
  assert.deepEqual(f.events,['export','group','move result','remove group','delete original']);
});
for(const fail of ['bounds','embed']){
  test('rollback '+fail,()=>{
    const f=fixture({fail}),id=f.capture();
    assert.match(f.call('replaceImage',id,'replace'),/^error/);
    assert.ok(f.events.includes('remove group'));
    if(fail==='bounds')assert.ok(f.events.includes('remove result'));
    assert.ok(!f.events.includes('delete original') && !f.source.hidden);
    assert.equal(f.env.app.userInteractionLevel,1);
    assert.equal(f.env.app.coordinateSystem,1);
  });
}
test('moved selection, changed linked file and unsupported art cannot be applied',()=>{
  const f=fixture(),id=f.capture();
  f.source.file.modified='new';
  assert.match(f.call('verify',id),/^error/);
  f.source.visibleBounds[0]+=20;
  assert.match(f.call('replaceImage',id,'replace'),/^error/);
  f.source.typename='GroupItem';
  assert.match(f.call('upscale'),/^error/);
  assert.deepEqual(f.events,[]);
});
