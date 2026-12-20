// Use only the sealed handoff files. No live preview, catalog or source separations.
import {verifyHalf} from '../scripts/verify-half.mjs';
import {chromium} from 'playwright';
import {createServer} from 'vite';
import {readFile} from 'node:fs/promises';
import {join,resolve} from 'node:path';
import {inflateSync} from 'node:zlib';
import {PNG} from 'pngjs';
import assert from 'node:assert/strict';
const root=resolve(process.argv[2]);
const manifest=await verifyHalf(root);
const server=await createServer({configFile:false,publicDir:false,cacheDir:'.tmp/replay-vite',
  server:{host:'127.0.0.1',port:0,hmr:false,open:false}});
let browser;
try{
  await server.listen();
  const base='http://127.0.0.1:'+server.httpServer.address().port;
  browser=await chromium.launch({headless:true,executablePath:process.env.CHROME_PATH||'C:/Program Files/Google/Chrome/Application/chrome.exe',
    args:['--use-angle=swiftshader','--enable-unsafe-swiftshader']});
  const p=await browser.newPage({viewport:{width:1440,height:729}});
  const errors=[];
  p.on('pageerror',e=>errors.push(e.message));
  await p.route('**/*',r=>r.request().url().startsWith(base+'/')?r.continue():r.abort());
  await p.route(base+'/offline.html',r=>r.fulfill({contentType:'text/html',body:'<!doctype html><title>Offline proof</title>'}));
  await p.route(base+'/fixture/*',async r=>{
    const id=r.request().url().split('/').pop(),resource=manifest.resources[id];
    if(!resource||id.endsWith('View'))return r.abort();
    const file=await readFile(join(root,resource.path));
    if(id===manifest.render.environment)return r.fulfill({body:inflateSync(file)});
    if(id.endsWith('Mask'))return r.fulfill({body:PNG.sync.read(file).data});
    await r.fulfill({contentType:resource.mime,body:file});
  });
  await p.goto(base+'/offline.html');
  await p.evaluate(async m=>{
    const {T,GLTFLoader}=await import('/tests/half-engine.js');
    const {proofFaces,proofGeometry,makePlate}=await import('/src/proof-material.js');
    const {proofColors}=await import('/src/proof-colors.js');
    const {createBoxAnimation}=await import('/src/box-animation.js');
    const {createRig}=await import('/src/rig.js');
    const load=id=>fetch('/fixture/'+id).then(res=>res.arrayBuffer());
    const gltf=await new GLTFLoader().parseAsync(await load(m.model.glb),'');
    const animation=createBoxAnimation(gltf.scene,gltf.animations);
    const faces=proofFaces(gltf.scene,true);
    const apply=proofColors(gltf.scene,gltf.parser);
    const original=new Map();
    gltf.scene.traverse(n=>{if(n.isMesh)original.set(n.material,n.material.color.getHexString());});
    if(!apply(m.color,m.color))throw Error('Missing selected material');
    for(const [mat,before] of original){
      const id=gltf.parser.associations.get(mat).materials;
      const want=m.color.indices.includes(id)?(m.color.overrides[id]||m.color.hex).slice(1).toLowerCase():before;
      if(mat.color.getHexString()!==want)throw Error('Material mismatch '+id);
    }
    const renderer=new T.WebGLRenderer({antialias:true,alpha:false,preserveDrawingBuffer:true});
    const scene=new T.Scene(),model=new T.Group(),pivot=new T.Group();
    scene.background=new T.Color();scene.add(model);model.add(pivot);pivot.add(gltf.scene);
    const meta=m.render.environmentMeta;
    const env=new T.DataTexture(new Uint16Array(await load(m.render.environment)),meta.width,meta.height,T.RGBAFormat,T.HalfFloatType);
    env.mapping=T.CubeUVReflectionMapping;env.colorSpace=T.LinearSRGBColorSpace;
    env.minFilter=env.magFilter=T.LinearFilter;env.needsUpdate=true;
    const profile=await fetch('/fixture/'+m.render.profile).then(r=>r.json());
    const settings=profile.settings;
    settings.lights.forEach(l=>l.enabled=true);
    renderer.toneMapping=T.ACESFilmicToneMapping;renderer.outputColorSpace=T.SRGBColorSpace;
    const rig=createRig(scene,renderer,new T.Mesh(),{get:()=>env});
    rig.apply(settings);
    for(const f of m.layout.surfaces){
      const face=faces[f.id],part=face.part,b=m.boards[m.faceToBoard[f.id]];
      const {width,height}=m.resources[b.mask];
      const loader=new T.TextureLoader(),map=await loader.loadAsync('/fixture/'+b.art);
      map.colorSpace=T.SRGBColorSpace;map.channel=1;map.anisotropy=4;
      const mask=new T.DataTexture(new Uint8Array(await load(b.mask)),width,height);
      mask.flipY=true;mask.minFilter=T.LinearMipmapLinearFilter;mask.magFilter=T.LinearFilter;
      mask.generateMipmaps=true;mask.needsUpdate=true;
      const multiply=b.multiply?await loader.loadAsync('/fixture/'+b.multiply):null;
      if(multiply)multiply.anisotropy=4;
      const plate=makePlate(face,part.material,[null,{width,height}],{auto:m.finish.autoOpacityPct},{map,mask,multiply});
      plate.set(true,m.finish.uvHeightMm,m.finish.uvGlossPct,true);
      part.geometry=proofGeometry(face);
      part.material=[plate.material,part.material];
    }
    window.shot=key=>{
      const {timeSec,view:v,image}=m.references[key];
      const {width:w,height:h}=m.resources[image];
      const camera=new T.PerspectiveCamera(v.fov,w/h,v.near,v.far);
      renderer.setSize(w,h,false);
      camera.position.fromArray(v.position);camera.lookAt(...v.target);
      animation.seek(timeSec);model.scale.setScalar(v.modelScale);pivot.position.fromArray(v.pivot);model.rotation.x=v.rotationX;
      rig.orient(v.front+v.yaw,v.pitch);
      renderer.render(scene,camera);
      if(renderer.getContext().getError())throw Error('WebGL replay failed');
      return renderer.domElement.toDataURL().split(',')[1];
    };
  },manifest);
  for(const [key,ref] of Object.entries(manifest.references)){
    const raw=await p.evaluate(k=>window.shot(k),key);
    const live=PNG.sync.read(Buffer.from(raw,'base64')).data;
    const expected=PNG.sync.read(await readFile(join(root,manifest.resources[ref.image].path))).data;
    assert.equal(live.length,expected.length);
    let delta=0,n=0,bad=0;
    for(let i=0;i<live.length;i+=4){
      if(live[i]===237&&expected[i]===237&&live[i+1]===240&&expected[i+1]===240)continue;
      n++;
      const error=[0,1,2].map(k=>Math.abs(live[i+k]-expected[i+k]));
      delta+=error[0]+error[1]+error[2];
      if(Math.max(...error)>8)bad++;
    }
    const mae=delta/(3*n);
    console.log(key,{pixels:n,mae,bad});
    assert.ok(n>50000&&mae<1&&bad/n<.01);
  }
  assert.deepEqual(errors,[]);
}finally{await browser?.close();await server.close();}
