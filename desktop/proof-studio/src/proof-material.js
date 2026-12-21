import * as T from 'three';
import { faceFrame, findSurfaces } from './artwork-surface.js';
import { boxPanels, namedRegions, regionName, resolveRegions } from './design-region.js';
import { manifestFor, checkGuide, checkBoard, guideAxes } from './guide-axes.js';

function boxFace(part,helper,key,strict,managed=false){
  const id=key==='front'?'lid':key==='back'?'bottom':key;
  const name=regionName(key);
  if(!part?.isMesh || part.isSkinnedMesh || part.isInstancedMesh || Array.isArray(part.material) || !part.geometry.attributes.normal)
    throw Error(name+'需要对应的单材质刚性盒面网格和法线');
  part.updateWorldMatrix(true,true);
  const inverse=part.matrixWorld.clone().invert();
  const direction=id==='bottom'?-1:1;
  const axis=new T.Vector3(0,direction,0).transformDirection(inverse);
  const right=new T.Vector3(-1,0,0).transformDirection(inverse);
  // Untagged horizontal legacy sheets used the world-space reading direction.
  const local=strict && helper?.parent===part && key.startsWith('inner') &&
    (managed || helper.userData.guideOnly || Math.abs(new T.Vector3(0,0,1).transformDirection(helper.matrixWorld).y)<.9);
  if(local){
    const guide=guideAxes(part,helper);
    axis.copy(guide.normal);
    right.copy(guide.right);
  } else if(helper && (!strict || !/^(顶盖|底盖|小盒子\d*)$/.test(part.userData?.name??part.name))){
    // Legacy templates define arbitrary panel axes through a child plane.
    const toPanel=inverse.clone().multiply(helper.matrixWorld);
    const {index,attributes:{position}}=helper.geometry;
    const tri=new T.Triangle();
    for(let i=0;i<(index?.count??position.count);i+=3){
      tri.setFromAttributeAndIndices(position,...[0,1,2].map(k=>index?index.getX(i+k):i+k));
      if(tri.getArea()>0) {tri.getNormal(axis);break;}
    }
    axis.applyNormalMatrix(new T.Matrix3().getNormalMatrix(toPanel));
    const local=new T.Vector3(1,0,0).transformDirection(toPanel);
    if(!strict){
      right.copy(local);
      if(part.name==='顶盖'||part.name==='底盖') right.set(-1,0,0);
    } else if(Math.abs(axis.dot(local))<.999) right.copy(local.multiplyScalar(local.dot(right)<0?-1:1));
  }
  if(Math.abs(axis.dot(right))>.999) throw Error(name+'：请核对设计面的横向轴');
  const frame=faceFrame(part.geometry,axis,right);
  if(!frame) throw Error(name+'：未找到可靠的外平面，请核对闭盒时的朝向和法线');
  if(strict){
    if(local ? frame.z.dot(axis)<=.995 : frame.z.clone().transformDirection(part.matrixWorld).y*direction<.9)
      throw Error(name+'在闭盒时朝向错误，请检查法线及动画末帧');
    if(part.getWorldScale(new T.Vector3()).toArray().some(v=>Math.abs(v-1)>.0001))
      throw Error(name+'：请先应用盒体及其父级的缩放，按米导出');
  }
  return {id,part,...frame};
}

export function proofFaces(root,strict=false,issues) {
  const helpers=namedRegions(root,strict,issues);
  if(strict){
    const faces={};
    const panels=boxPanels(root,helpers);
    const manifest=manifestFor(root,Object.keys(panels).length,issues);
    for(const [key,part] of Object.entries(panels)){
      const guide=helpers[key];
      try{
        const entry=checkGuide(manifest,key,part,guide);
        const outer=entry && !key.startsWith('inner')?guideAxes(part,guide):null;
        const face=boxFace(part,guide,key,true,!!manifest);
        if(outer && outer.normal.dot(face.z)<.995)throw Error('定位面法线与实体外侧不一致');
        resolveRegions(root,{[key]:face},helpers);
        checkBoard(manifest,entry,key,guide,face);
        faces[key]=face;
      }catch(e){
        const name=regionName(key);
        const message=e.message.startsWith(name)?e.message:name+'：'+e.message;
        if(!issues)throw Error(message);
        issues.push(message);
      }
    }
    return faces;
  }
  const namedFace=(helper,key)=>boxFace(helper.parent,helper,key,false);
  const front=(helpers.front && namedFace(helpers.front,'front')) || findSurfaces(root).get('lid');
  const part=root.getObjectByName('底盖');
  const back=(helpers.back && namedFace(helpers.back,'back')) ||
    (part?.isMesh && {part,id:'bottom',...faceFrame(part.geometry,new T.Vector3(0,-1,0),new T.Vector3(-1,0,0))});
  if(!front?.width || !back?.width) throw Error('未能匹配盒面，请检查设计区域的父级和朝向');
  const faces={front,back};
  for(let i=1;helpers['inner'+i];i++){
    const key='inner'+i;
    faces[key]=namedFace(helpers[key],key);
  }
  const parts=new Set();
  for(const [key,{part}] of Object.entries(faces)){
    if(parts.has(part)) throw Error(regionName(key)+'须绑定到独立的盒面对象');
    parts.add(part);
  }
  return resolveRegions(root,faces,helpers);
}

// Stand a single insert in reading direction, leaving its animation tracks intact.
// The scene wrapper is unrotated on entry. Only hide siblings, never the insert liner.
export function isolateInsert(wrapper,face){
  const hidden=[];
  for(let node=face.part;node!==wrapper;node=node.parent){
    for(const sibling of node.parent.children){
      if(sibling!==node && sibling.visible)hidden.push(sibling);
    }
  }
  wrapper.updateWorldMatrix(true,true);
  const normal=face.z.clone().transformDirection(face.part.matrixWorld);
  const right=face.x.clone().transformDirection(face.part.matrixWorld);
  const up=new T.Vector3().crossVectors(normal,right);
  const basis=new T.Matrix4().makeBasis(right,up,normal);
  const flat=new T.Matrix4().makeBasis(new T.Vector3(-1,0,0),new T.Vector3(0,0,1),new T.Vector3(0,1,0));
  const original=wrapper.quaternion.clone();
  wrapper.setRotationFromMatrix(flat.multiply(basis.invert()));
  for(const node of hidden)node.visible=false;
  return ()=>{
    wrapper.quaternion.copy(original);
    for(const node of hidden)node.visible=true;
  };
}

// Project the artboard onto the actual outside skin. The lip, side walls
// and underside keep the original material in a separate draw group.
export function proofGeometry(face,others) {
  const {index,attributes:{position,normal,uv,color}}=face.part.geometry;
  const colors=[];
  const vertices=[], normals=[], art=[], paper=[], triangles=[], remainder=[];
  const point=new T.Vector3();
  for(let i=0;i<position.count;i++){
    point.fromBufferAttribute(position,i);
    vertices.push(point.x,point.y,point.z);
    point.sub(face.center);
    art.push(.5+point.dot(face.x)/face.width,.5+point.dot(face.y)/face.height);
    normals.push(normal.getX(i),normal.getY(i),normal.getZ(i));
    paper.push(uv?.getX(i)??0,uv?.getY(i)??0);
    if(color)for(let c=0;c<color.itemSize;c++)colors.push(color.getComponent(i,c));
  }
  // Large flat lid triangles need extra vertices for localized UV displacement.
  // The narrow embossed triangles already describe the three recessed rings.
  const midpoints=new Map();
  const edgeKey=(a,b)=>Math.min(a,b)+':'+Math.max(a,b);
  function midpoint(a,b){
    const key=edgeKey(a,b);
    if(midpoints.has(key)) return midpoints.get(key);
    const id=vertices.length/3;
    for(const data of attributes){
      const stride=data===colors?color.itemSize:data===art || data===paper ? 2 : 3;
      for(let i=0;i<stride;i++) data.push((data[a*stride+i]+data[b*stride+i])*.5);
    }
    midpoints.set(key,id);
    return id;
  }
  const attributes=[vertices,normals,art,paper];
  if(color)attributes.push(colors);
  function split(a,b,c,area){
    if(area<=.00000135) {triangles.push(a,b,c);return;}
    const ab=midpoint(a,b),bc=midpoint(b,c),ca=midpoint(c,a);
    split(a,ab,ca,area/4);
    split(ab,b,bc,area/4);
    split(ca,bc,c,area/4);
    split(ab,bc,ca,area/4);
  }
  // Stitch T-junctions where a large triangle was subdivided more deeply
  // than its neighbour. Reuse edge vertices so UV lift cannot open seams.
  function stitch(a,b,c){
    const ab=midpoints.get(edgeKey(a,b));
    if(ab!==undefined){stitch(a,ab,c);stitch(ab,b,c);return;}
    const bc=midpoints.get(edgeKey(b,c));
    if(bc!==undefined){stitch(b,bc,a);stitch(bc,c,a);return;}
    const ca=midpoints.get(edgeKey(c,a));
    if(ca!==undefined){stitch(c,ca,b);stitch(ca,a,b);return;}
    stitched.push(a,b,c);
  }
  const id=i=>index?index.getX(i):i;
  for(let i=0;i<(index?.count??position.count);i+=3){
    const a=id(i),b=id(i+1),c=id(i+2);
    const det=(art[b*2]-art[a*2])*(art[c*2+1]-art[a*2+1])
             -(art[c*2]-art[a*2])*(art[b*2+1]-art[a*2+1]);
    if(det<=0 || (face.region.triangles && !face.region.triangles.has(i))) {
      if(!others?.has(i))remainder.push(a,b,c);
      continue;
    }
    if([a,b,c].every(j=>point.fromBufferAttribute(normal,j).dot(face.z)>.99999)){
      split(a,b,c,det*face.width*face.height*.5);
    } else triangles.push(a,b,c);
  }
  const stitched=[];
  for(let i=0;i<triangles.length;i+=3) stitch(triangles[i],triangles[i+1],triangles[i+2]);
  const geometry=new T.BufferGeometry().setIndex(stitched.concat(remainder))
    .setAttribute('position',new T.Float32BufferAttribute(vertices,3))
    .setAttribute('normal',new T.Float32BufferAttribute(normals,3))
    .setAttribute('uv',new T.Float32BufferAttribute(paper,2))
    .setAttribute('uv1',new T.Float32BufferAttribute(art,2));
  if(color)geometry.setAttribute('color',new T.Float32BufferAttribute(colors,color.itemSize));
  geometry.addGroup(0,stitched.length,0);
  geometry.addGroup(stitched.length,remainder.length,1);
  return geometry;
}

// Same millimetre path as the nonprinting Illustrator layer, including
// rounded corners. Also clips old exports and the halo of a blurred mask.
export function regionPath({board:[w,h],outline,holes=[]},width,height) {
  const path=new Path2D();
  for(const ring of [outline,...holes]){
    for(const [i,[x,y]] of ring.entries()) {
      if(i===0) path.moveTo(x*width/w,y*height/h);
      else path.lineTo(x*width/w,y*height/h);
    }
    path.closePath();
  }
  return path;
}

// RGB multiplier in the Illustrator document's sRGB space. White is the
// identity, including transparent edges. The PNG already contains coverage.
export async function composeMultiply({width,height},levels,load) {
  let ctx;
  for(const level of levels||[]){
    if(!level) continue;
    const image=await load('auto-'+level);
    if(image.width!==width || image.height!==height) throw Error('底纹分版尺寸不符');
    if(!ctx){
      const canvas=document.createElement('canvas');
      canvas.width=width;
      canvas.height=height;
      ctx=canvas.getContext('2d',{alpha:false,colorSpace:'srgb'});
      ctx.fillStyle='#fff';
      ctx.fillRect(0,0,width,height);
      ctx.globalCompositeOperation='multiply';
    }
    ctx.globalAlpha=level/10000;
    ctx.drawImage(image,0,0);
  }
  return ctx?.canvas;
}

// R/G = softly rounded grain / varnish height. B = exact varnish coverage.
// The illustration's fill color has no influence on mask strength.
export function reliefTexture(grain,uv,region,manualStrength) {
  const {width:w,height:h}=grain;
  const cv=document.createElement('canvas');
  cv.width=w; cv.height=h;
  const ctx=cv.getContext('2d',{willReadFrequently:true});
  const data=new Uint8Array(w*h*4);
  const path=regionPath(region,w,h);
  ctx.fillStyle='#fff';
  ctx.fill(path,'evenodd');
  const coverage=ctx.getImageData(0,0,w,h).data;
  for(let i=3;i<coverage.length;i+=4) data[i]=coverage[i];
  ctx.clearRect(0,0,w,h);
  ctx.clip(path,'evenodd');
  for(const [channel,img,blur] of [[0,grain,1.35],[1,uv,1.9],[2,uv,0]]){
    ctx.filter='none';
    ctx.clearRect(0,0,w,h);
    ctx.drawImage(img,0,0,w,h);
    if(blur){
      ctx.filter='blur('+blur+'px)';
      ctx.globalCompositeOperation='copy';
      ctx.drawImage(cv,0,0);
      ctx.globalCompositeOperation='source-over';
    }
    const pixels=ctx.getImageData(0,0,w,h).data;
    const scale=channel===0?manualStrength:1;
    for(let i=0;i<pixels.length;i+=4) data[i+channel]=Math.round(pixels[i+3]*scale);
  }
  const texture=new T.DataTexture(data,w,h);
  texture.flipY=true;
  texture.minFilter=T.LinearMipmapLinearFilter;
  texture.magFilter=T.LinearFilter;
  texture.generateMipmaps=true;
  texture.needsUpdate=true;
  return texture;
}

const uniforms = `
  uniform vec3 sjAxis;
  uniform vec2 sjBoard;
  uniform sampler2D sjMasks;
  #ifdef SJ_MULTIPLY
    uniform sampler2D sjMultiply;
  #endif
  uniform vec2 sjStrength;
  uniform float sjGloss;
  uniform vec2 sjStep;
  uniform float sjPrint;
  uniform float sjContrast;
  float sjHeight(vec2 p) {
    return dot(texture2D(sjMasks,p).rg,sjStrength*vec2(.34,1.0));
  }
`;
function shaderForPlate(shader,values) {
  Object.assign(shader.uniforms,values);
  shader.vertexShader=uniforms+shader.vertexShader.replace('#include <begin_vertex>',`
    #include <begin_vertex>
    // Fade vertex lift at the rigid perimeter, retaining the mask's optical
    // relief over the narrow grooves without opening cracks along their seams.
    vec2 edgeDistance = min(uv1, 1.0-uv1)*sjBoard;
    float lift = smoothstep(.015,.018,min(edgeDistance.x,edgeDistance.y));
    transformed += sjAxis * (.00052 * sjHeight(uv1) * lift);
  `);
  shader.fragmentShader=uniforms+shader.fragmentShader
    .replace('#include <map_fragment>',`
      vec4 ink=texture2D(map,vMapUv);
      vec4 plate=texture2D(sjMasks,vMapUv);
      diffuseColor.rgb*=1.0-sjContrast*plate.r*sjStrength.x*plate.a;
      #ifdef SJ_MULTIPLY
        if(sjStrength.x>0.0 && plate.a>0.0){
          vec3 factor=texture2D(sjMultiply,vMapUv).rgb;
          vec4 paper=sRGBTransferOETF(diffuseColor);
          paper.rgb*=mix(vec3(1.0),factor,plate.a);
          diffuseColor.rgb=sRGBTransferEOTF(paper).rgb;
        }
      #endif
      diffuseColor.rgb=mix(diffuseColor.rgb,ink.rgb,ink.a*sjPrint*plate.a);
      float varnish=plate.b*sjGloss;
    `)
    .replace('#include <roughnessmap_fragment>',`
      #include <roughnessmap_fragment>
      roughnessFactor=mix(roughnessFactor,.60,plate.r*sjStrength.x);
      roughnessFactor=mix(roughnessFactor,.17,varnish);
    `)
    .replace('#include <normal_fragment_maps>',`
      #include <normal_fragment_maps>
      vec2 slope=vec2(sjHeight(vMapUv-sjStep.xy*vec2(1.,0.))-sjHeight(vMapUv+sjStep.xy*vec2(1.,0.)),
                      sjHeight(vMapUv-sjStep.xy*vec2(0.,1.))-sjHeight(vMapUv+sjStep.xy*vec2(0.,1.)));
      #if !defined(USE_TANGENT) && (defined(USE_NORMALMAP_TANGENTSPACE) || defined(USE_CLEARCOAT_NORMALMAP) || defined(USE_ANISOTROPY))
        mat3 paperFrame=getTangentFrame(-vViewPosition,nonPerturbedNormal,vMapUv);
        vec3 relief=paperFrame*vec3(slope*1.95*plate.a,0.);
      #else
        vec3 q0=dFdx(-vViewPosition),q1=dFdy(-vViewPosition);
        vec3 t=cross(q1,nonPerturbedNormal),b=cross(nonPerturbedNormal,q0);
        vec3 u=t*dFdx(vMapUv.x)+b*dFdy(vMapUv.x);
        vec3 v=t*dFdx(vMapUv.y)+b*dFdy(vMapUv.y);
        vec3 relief=(u*slope.x+v*slope.y)*1.95*plate.a/max(1e-12,max(length(u),length(v)));
      #endif
      normal=normalize(mix(normal,nonPerturbedNormal,varnish*.9)+relief);
    `)
    .replace('#include <clearcoat_normal_fragment_maps>',`
      #include <clearcoat_normal_fragment_maps>
      clearcoatNormal=normalize(clearcoatNormal+relief);
    `)
    .replace('#include <lights_physical_fragment>',`
      #include <lights_physical_fragment>
      material.clearcoat=varnish;
      material.clearcoatRoughness=.105;
    `);
}

// At grazing angles MSAA can extrapolate the depth of an inner wall
// past the lid. Sample inside the covered part of the pixel instead.
export function sampleInsideFace(shader) {
  const varying='centroid varying vec2 sjClipZW;\n';
  shader.vertexShader=varying+shader.vertexShader.replace('#include <project_vertex>',
    '#include <project_vertex>\nsjClipZW=gl_Position.zw;');
  shader.fragmentShader=varying+shader.fragmentShader.replace('#include <opaque_fragment>',
    '#include <opaque_fragment>\ngl_FragDepth=0.5*(sjClipZW.x/sjClipZW.y)+0.5;');
}

export function makePlate(face,paper,images,state,shared) {
  const [art,grain,uv,multiplier]=images;
  const map=shared?.map??new T.Texture(art);
  if(!shared){
    map.channel=1;
    map.colorSpace=T.SRGBColorSpace;
    map.anisotropy=4;
    map.needsUpdate=true;
  }
  const mask=shared?.mask??reliefTexture(grain,uv,face.region,state.grain/100);
  const multiply=shared?.multiply??(multiplier?new T.CanvasTexture(multiplier):null);
  if(multiply) multiply.anisotropy=4;
  const mat=paper.isMeshPhysicalMaterial?paper.clone():new T.MeshPhysicalMaterial();
  if(!paper.isMeshPhysicalMaterial && paper.isMeshStandardMaterial) T.MeshStandardMaterial.prototype.copy.call(mat,paper);
  mat.map=map;
  if(multiply) mat.defines={...mat.defines,SJ_MULTIPLY:1};
  mat.clearcoat=1;
  const values={sjAxis:{value:face.z},sjBoard:{value:new T.Vector2(face.width,face.height)},
    sjMasks:{value:mask},sjStrength:{value:new T.Vector2()},sjGloss:{value:0},
    sjMultiply:{value:multiply},
    sjContrast:{value:state.auto?.length ? .78 : 0},
    sjStep:{value:new T.Vector2(1/grain.width,1/grain.height)},sjPrint:{value:1}};
  const sampleInside=paper.onBeforeCompile===sampleInsideFace;
  mat.onBeforeCompile=shader=>{
    shaderForPlate(shader,values);
    if(sampleInside) sampleInsideFace(shader);
  };
  return {
    material:mat,
    textures:{map,mask,multiply},
    set(grainEnabled,uvHeight,uvGloss,ink) {
      values.sjStrength.value.set(Number(grainEnabled),uvHeight/.52);
      values.sjGloss.value=uvGloss/100;
      values.sjPrint.value=Number(ink);
    },
    dispose(){
      if(!shared){mask.dispose();map.dispose();multiply?.dispose();}
      mat.dispose();
    }
  };
}
