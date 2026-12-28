import * as T from 'three';
import {GLTFLoader} from 'three/addons/loaders/GLTFLoader.js';
import {registerDesignManifest} from '../src/guide-axes.js';
import {OrbitControls} from 'three/addons/controls/OrbitControls.js';
import {proofFaces,proofGeometry,makePlate,isolateInsert} from '../src/proof-material.js';
import {proofColors} from '../src/proof-colors.js';
import {createBoxAnimation} from '../src/box-animation.js';
import {createContactShadow} from '../src/contact-shadow.js';
import {createRig} from '../src/rig.js';
import {bagTemplate} from '../src/proof-bag-template.js';
import {bagFace,bindBagPlate} from '../src/proof-bag.js';
import {measureClosedBox,createPaperBag} from '../src/paper-bag.js';

async function data(spec){
  const r=await fetch(spec.url,{redirect:'error'});
  if(!r.ok)throw Error('资源已失效，请重新查看');
  const buffer=await r.arrayBuffer();
  const hash=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',buffer)),x=>x.toString(16).padStart(2,'0')).join('');
  if(hash!==spec.sha256)throw Error('资源校验失败');
  return buffer;
}
async function texture(spec,mask=false){
  const file=new Blob([await data(spec)],{type:'image/png'});
  if(mask){
    const image=await createImageBitmap(file,{premultiplyAlpha:'none',colorSpaceConversion:'none',imageOrientation:'flipY'});
    const t=new T.Texture(image);
    t.needsUpdate=true;
    return t;
  }
  const url=URL.createObjectURL(file);
  try{return await new T.TextureLoader().loadAsync(url);}
  finally{URL.revokeObjectURL(url);}
}

export async function mount(stage,m,active){
  const load=id=>data(m.resources[id]);
  const [glb,bin,profile]=await Promise.all([load(m.model.glb),load(m.render.environment),load(m.render.profile)]);
  const raw=await new Response(new Blob([bin]).stream().pipeThrough(new DecompressionStream('deflate'))).arrayBuffer();
  if(!active())return;
  const gltf=registerDesignManifest(await new GLTFLoader().parseAsync(glb,''));
  const animation=createBoxAnimation(gltf.scene,gltf.animations);
  const scene=new T.Scene(),model=new T.Group(),pivot=new T.Group(),camera=new T.PerspectiveCamera(40,1,.01,100);
  scene.add(model);model.add(pivot);pivot.add(gltf.scene);
  const meta=m.render.environmentMeta;
  const env=new T.DataTexture(new Uint16Array(raw),meta.width,meta.height,T.RGBAFormat,T.HalfFloatType);
  env.mapping=T.CubeUVReflectionMapping;env.colorSpace=T.LinearSRGBColorSpace;
  env.minFilter=env.magFilter=T.LinearFilter;env.needsUpdate=true;
  const settings=JSON.parse(new TextDecoder().decode(profile)).settings;
  settings.lights.forEach(l=>l.enabled??=true);
  const textures=new Set([env]),materials=new Set(),geometries=new Set();
  let renderer,rig,controls,observer,frame;
  function dispose(){
    cancelAnimationFrame(frame);observer?.disconnect();controls?.dispose();animation?.dispose();rig?.dispose();
    for(const mat of materials)mat.dispose();
    for(const t of textures){t.image?.close?.();t.dispose();}
    for(const g of geometries)g.dispose();
    renderer?.dispose();renderer?.forceContextLoss();
  }
  try{
    function collect(n){
      if(!n.isMesh)return;
      geometries.add(n.geometry);
      for(const mat of [n.material].flat()){
        materials.add(mat);
        for(const v of Object.values(mat))if(v?.isTexture)textures.add(v);
      }
    }
    gltf.scene.traverse(collect);
    const faces=proofFaces(gltf.scene,true);
    if(!proofColors(gltf.scene,gltf.parser)(m.color,m.color))throw Error('材质映射不完整');
    // Sample the original lid after applying its SKU but before wrapping it with printed plates.
    const spec=m.carryBag?.enabled?m.carryBag:null,closed=spec&&measureClosedBox(gltf.scene);
    const cache=new Map();
    async function plateFor(face,b){
      if(!active())throw Error('预览已切换');
      const maskSpec=m.resources[b.mask];
      if(!cache.has(b)){
        const map=await texture(m.resources[b.art]);textures.add(map);
        map.colorSpace=T.SRGBColorSpace;map.channel=1;map.anisotropy=4;
        const mask=await texture(maskSpec,true);textures.add(mask);
        const multiply=b.multiply?await texture(m.resources[b.multiply]):null;
        if(multiply)textures.add(multiply);
        cache.set(b,{map,mask,multiply});
      }
      const plate=makePlate(face,face.part.material,[null,maskSpec],{auto:m.finish.autoOpacityPct},cache.get(b));
      plate.set(true,m.finish.uvHeightMm,m.finish.uvGlossPct,true);
      materials.add(plate.material);
      return plate.material;
    }
    let bag;
    if(spec){
      const {dimensions,extra,strap,finish,source}=bagTemplate(closed.size,spec);
      const link=gltf.parser.associations.get(closed.lid);
      if(source.node!==link.nodes||source.mesh!==link.meshes||source.primitive!==link.primitives||
        source.material!==gltf.parser.associations.get(closed.cover)?.materials)throw Error('提袋材质绑定无效');
      bag=createPaperBag(dimensions,extra,{source:closed,strap,finish});
      bag.color(spec.body,strap.color,strap.metal);
      bag.group.scale.setScalar(.001);
      bag.group.traverse(collect);
      for(const {face:id,sheet} of spec.placements){
        const board=spec.boards[sheet];
        if(board.blank)continue;
        const part=bag.group.getObjectByName(id==='bagFront'?'正面设计区域':'背面设计区域');
        const face=bagFace(part,spec);
        bindBagPlate(face,await plateFor(face,board));
        geometries.add(part.geometry);
      }
      pivot.add(bag.group);
    }
    for(const surface of m.layout.surfaces){
      const face=faces[surface.id],part=face.part,b=m.boards[m.faceToBoard[surface.id]];
      const link=gltf.parser.associations.get(part);
      if(['mesh','node','primitive'].some(k=>surface.binding[k]!==link[k==='mesh'?'meshes':k+'s']))throw Error('盒面映射不一致');
      const material=await plateFor(face,b);
      part.geometry=proofGeometry(face);
      part.material=[material,part.material];
      geometries.add(part.geometry);
    }
    if(!active()){dispose();return;}
    renderer=new T.WebGLRenderer({antialias:true});
    renderer.setPixelRatio(Math.min(devicePixelRatio,2));
    renderer.toneMapping=T.ACESFilmicToneMapping;renderer.outputColorSpace=T.SRGBColorSpace;
    scene.background=new T.Color();
    rig=createRig(scene,renderer,{get:()=>env});rig.apply(settings);
    function contact(width,depth) {
      const plane=createContactShadow(T,width,depth);
      collect(plane);
      pivot.add(plane);
      return plane;
    }
    const footprint=new T.Box3().setFromObject(gltf.scene,true);
    const span=footprint.getSize(new T.Vector3());
    const boxContact=contact(span.x,span.z);
    boxContact.position.add(footprint.getCenter(new T.Vector3()).setY(footprint.min.y));
    const bagContact=bag&&contact(spec.dimensions.width/1000,spec.dimensions.depth/1000);
    stage.replaceChildren(renderer.domElement);
    controls=new OrbitControls(camera,renderer.domElement);
    controls.enablePan=true;controls.minDistance=.4;controls.maxDistance=65;
    const bounds=new T.Box3().setFromObject(gltf.scene,true);
    model.scale.setScalar(3.4/bounds.getSize(new T.Vector3()).length());
    let open=false,back=false,last=0,mode='box',restoreInsert;
    function extent(root){
      const box=new T.Box3();
      root.updateWorldMatrix(true,true);
      const inverse=pivot.matrixWorld.clone().invert();
      root.traverseVisible(part=>{
        if(!part.isMesh)return;
        if(!part.geometry.boundingBox)part.geometry.computeBoundingBox();
        box.union(part.geometry.boundingBox.clone().applyMatrix4(new T.Matrix4().multiplyMatrices(inverse,part.matrixWorld)));
      });
      return box;
    }
    function fit(){
      const w=Math.max(1,stage.clientWidth),h=Math.max(1,stage.clientHeight);
      renderer.setSize(w,h,false);camera.aspect=w/h;camera.updateProjectionMatrix();
      // Always measure in the unscaled model frame, even after a resize or flip.
      gltf.scene.visible=mode!=='bag';
      boxContact.visible=gltf.scene.visible&&!restoreInsert&&!back;
      const box=extent(gltf.scene);
      if(bag){
        const group=bag.group;
        group.visible=mode==='bag'||mode==='both';
        group.rotation.y=mode==='both'?Math.PI/10:0;
        group.position.set(0,0,0);
        if(mode==='both'){
          const {width,depth}=spec.dimensions;
          const span=width*Math.cos(group.rotation.y)+depth*Math.sin(group.rotation.y);
          group.position.set(box.max.x+(span/2+closed.size.length*.16)/1000,box.min.y,box.max.z*.78);
        }
        bagContact.visible=group.visible;
        bagContact.position.copy(group.position);
        bagContact.rotation.y=group.rotation.y;
        if(group.visible)box.union(extent(group));
      }
      box.getCenter(pivot.position).negate();
      controls.target.set(0,0,0);
      const pitch=T.MathUtils.degToRad(restoreInsert?78:mode==='bag'?10:mode==='both'?22:settings.view.pitch);
      const yaw=T.MathUtils.degToRad(restoreInsert?180:mode==='bag'?(back?-15:165):mode==='both'?161:settings.view.front+settings.view.yaw);
      camera.position.setFromSphericalCoords(1,Math.PI/2-pitch,yaw);
      camera.lookAt(0,0,0);
      const q=camera.quaternion.clone().invert(),angle=Math.tan(T.MathUtils.degToRad(camera.fov/2));
      let distance=1;
      for(const x of [box.min.x,box.max.x])for(const y of [box.min.y,box.max.y])for(const z of [box.min.z,box.max.z]){
        const p=new T.Vector3(x,y,z).add(pivot.position).multiplyScalar(model.scale.x).applyEuler(model.rotation).applyQuaternion(q);
        distance=Math.max(distance,p.z+1.14*Math.max(Math.abs(p.x)/camera.aspect,Math.abs(p.y))/angle);
      }
      camera.position.multiplyScalar(distance);controls.update();draw();
    }
    function draw(){
      rig.orient(T.MathUtils.radToDeg(controls.getAzimuthalAngle()),90-T.MathUtils.radToDeg(controls.getPolarAngle()));
      renderer.render(scene,camera);
    }
    function tick(t){
      animation.update(Math.max(0,(t-last)/1000));last=t;
      fit();
      if(animation.getState().moving)frame=requestAnimationFrame(tick);
    }
    controls.addEventListener('change',draw);
    observer=new ResizeObserver(fit);observer.observe(stage);fit();
    return {dispose,reset:fit,display(next){
        restoreInsert?.();restoreInsert=null;
        mode=next;back=false;model.rotation.set(0,0,0);
        if(next.startsWith('inner')){
          cancelAnimationFrame(frame);
          if(animation)animation.seek(open?0:animation.getState().duration);
          restoreInsert=isolateInsert(model,faces[next]);
        }
        fit();
      },
      flip(){back=!back;model.rotation.x=back&&mode==='box'?Math.PI:0;fit();return back;},
      toggle(){
        if(!animation)return false;
        cancelAnimationFrame(frame);
        open=!open;animation.toggle();last=performance.now();frame=requestAnimationFrame(tick);
        return open;
      }};
  }catch(e){dispose();if(active())throw e;}
}
