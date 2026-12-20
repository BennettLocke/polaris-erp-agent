import * as T from 'three';
import {GLTFLoader} from 'three/addons/loaders/GLTFLoader.js';
import {OrbitControls} from 'three/addons/controls/OrbitControls.js';
import {proofFaces,proofGeometry,makePlate} from '../src/proof-material.js';
import {proofColors} from '../src/proof-colors.js';
import {createBoxAnimation} from '../src/box-animation.js';
import {createRig} from '../src/rig.js';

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
  const gltf=await new GLTFLoader().parseAsync(glb,'');
  const animation=createBoxAnimation(gltf.scene,gltf.animations);
  const scene=new T.Scene(),model=new T.Group(),pivot=new T.Group(),camera=new T.PerspectiveCamera(40,1,.01,100);
  scene.add(model);model.add(pivot);pivot.add(gltf.scene);
  const meta=m.render.environmentMeta;
  const env=new T.DataTexture(new Uint16Array(raw),meta.width,meta.height,T.RGBAFormat,T.HalfFloatType);
  env.mapping=T.CubeUVReflectionMapping;env.colorSpace=T.LinearSRGBColorSpace;
  env.minFilter=env.magFilter=T.LinearFilter;env.needsUpdate=true;
  const settings=JSON.parse(new TextDecoder().decode(profile)).settings;
  settings.lights.forEach(l=>l.enabled=true);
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
    gltf.scene.traverse(n=>{
      if(!n.isMesh)return;
      geometries.add(n.geometry);
      for(const mat of [n.material].flat()){
        materials.add(mat);
        for(const v of Object.values(mat))if(v?.isTexture)textures.add(v);
      }
    });
    const faces=proofFaces(gltf.scene,true);
    if(!proofColors(gltf.scene,gltf.parser)(m.color,m.color))throw Error('材质映射不完整');
    for(const surface of m.layout.surfaces){
      const face=faces[surface.id],part=face.part,b=m.boards[m.faceToBoard[surface.id]];
      const link=gltf.parser.associations.get(part);
      if(['mesh','node','primitive'].some(k=>surface.binding[k]!==link[k==='mesh'?'meshes':k+'s']))throw Error('盒面映射不一致');
      const maskSpec=m.resources[b.mask];
      const map=await texture(m.resources[b.art]);textures.add(map);
      map.colorSpace=T.SRGBColorSpace;map.channel=1;map.anisotropy=4;
      const mask=await texture(maskSpec,true);textures.add(mask);
      const multiply=b.multiply?await texture(m.resources[b.multiply]):null;
      if(multiply)textures.add(multiply);
      const plate=makePlate(face,part.material,[null,maskSpec],{auto:m.finish.autoOpacityPct},{map,mask,multiply});
      plate.set(true,m.finish.uvHeightMm,m.finish.uvGlossPct,true);
      part.geometry=proofGeometry(face);
      part.material=[plate.material,part.material];
      geometries.add(part.geometry);materials.add(plate.material);
    }
    if(!active()){dispose();return;}
    renderer=new T.WebGLRenderer({antialias:true});
    renderer.setPixelRatio(Math.min(devicePixelRatio,2));
    renderer.toneMapping=T.ACESFilmicToneMapping;renderer.outputColorSpace=T.SRGBColorSpace;
    scene.background=new T.Color();
    const ground=new T.Mesh();geometries.add(ground.geometry);materials.add(ground.material);
    rig=createRig(scene,renderer,ground,{get:()=>env});rig.apply(settings);
    stage.replaceChildren(renderer.domElement);
    controls=new OrbitControls(camera,renderer.domElement);
    controls.enablePan=false;controls.minDistance=1;controls.maxDistance=30;
    const bounds=new T.Box3().setFromObject(gltf.scene,true);
    model.scale.setScalar(3.4/bounds.getSize(new T.Vector3()).length());
    let open=false,back=false,last=0;
    function fit(){
      const w=Math.max(1,stage.clientWidth),h=Math.max(1,stage.clientHeight);
      renderer.setSize(w,h,false);camera.aspect=w/h;camera.updateProjectionMatrix();
      // Always measure in the unscaled model frame, even after a resize or flip.
      const box=new T.Box3().makeEmpty();
      gltf.scene.updateWorldMatrix(true,true);
      const inverse=pivot.matrixWorld.clone().invert();
      gltf.scene.traverseVisible(part=>{
        if(!part.isMesh)return;
        if(!part.geometry.boundingBox)part.geometry.computeBoundingBox();
        box.union(part.geometry.boundingBox.clone().applyMatrix4(new T.Matrix4().multiplyMatrices(inverse,part.matrixWorld)));
      });
      box.getCenter(pivot.position).negate();
      const pitch=T.MathUtils.degToRad(settings.view.pitch),yaw=T.MathUtils.degToRad(settings.view.front+settings.view.yaw);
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
    return {dispose,reset:fit,flip(){back=!back;model.rotation.x=back?Math.PI:0;fit();},
      toggle(){
        if(!animation)return false;
        cancelAnimationFrame(frame);
        open=!open;animation.toggle();last=performance.now();frame=requestAnimationFrame(tick);
        return open;
      }};
  }catch(e){dispose();throw e;}
}
