import * as T from 'three';
import UPNG from 'upng-js';
import { overlay } from '../../../../../shared/packaging-v4.js';
import { proofGeometry } from './faces.js';

// Same print shader as the local proof studio. Image preparation (including
// artwork opacity and the clip mask) is done once, outside the phone.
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


// The resource adapter supplies straight RGBA8, never a canvas readback:
// premultiplying by the design mask would corrupt the separate data channels.
async function readPlate({ art, mask, multiply, width, height, files }, signal, api) {
  async function read(id) {
    if (typeof id !== 'string' || !/^[\w-]+$/.test(id)) throw Error('无效的分版资源');
    if (signal.aborted) throw Error('打样已取消');
    const data = await new Promise((resolve, reject) => api.getFileSystemManager().readFile({
      filePath: files ? files[id] : 'proof-plates/' + id + '.rgba', success: result => resolve(result.data), fail: reject,
    }));
    if (files && !signal.aborted) {
      const png = UPNG.decode(data);
      if (png.width !== width || png.height !== height || png.ctype !== 6 || png.depth !== 8 ||
          png.tabs.acTL || png.data.length < width * height * 4) throw Error('设计分版格式不正确');
      return png.data.subarray(0, width * height * 4);
    }
    if (signal.aborted || data?.byteLength !== width * height * 4) throw Error('设计分版数据不完整');
    return new Uint8Array(data);
  }
  const ink = await read(art), channels = await read(mask), tint = multiply === null ? null : await read(multiply);
  function texture(bytes) {
    const t = new T.DataTexture(bytes, width, height);
    t.flipY = true;
    t.generateMipmaps = true;
    t.minFilter = T.LinearMipmapLinearFilter;
    t.magFilter = T.LinearFilter;
    t.needsUpdate = true;
    return t;
  }
  const map = texture(ink);
  map.colorSpace = T.SRGBColorSpace;
  map.channel = 1;
  const factor = tint && texture(tint);
  map.anisotropy = 4;
  if (factor) factor.anisotropy = 4;
  return { map, mask: texture(channels), multiply: factor };
}

function loadPlate(name, signal, api) {
  if (!/^(cloud1|rock1|mist1|inner[123]|(half|three)-back)$/.test(name)) throw Error('无效的演示分版');
  const loader = new T.ImageLoader();
  const base = '/static/proof/' + name;
  const back = name.endsWith('-back');
  async function image(suffix) {
    const path = base + suffix + '.png';
    if (!api) return loader.loadAsync(path);
    // The native canvas decoder expects sandbox paths on some phones.
    // Use the same session-owned blob adapter as the GLB texture loader.
    const data = await new Promise((resolve, reject) => api.getFileSystemManager().readFile({
      filePath: path.slice(1), success: result => resolve(result.data), fail: reject,
    }));
    if (signal.aborted) throw Error('打样已取消');
    const url = URL.createObjectURL(new Blob([data], { type: 'image/png' }));
    try { return await loader.loadAsync(url); }
    finally { URL.revokeObjectURL(url); }
  }
  return Promise.all([
    image(''), image('-mask'), back ? null : image('-multiply'),
  ]).then(([ink, masks, tint]) => {
    if (signal.aborted) throw Error('打样已取消');
    if (ink.width !== masks.width || ink.height !== masks.height) throw Error('分版尺寸不一致');
    const map = new T.Texture(ink);
    map.colorSpace = T.SRGBColorSpace;
    map.channel = 1;
    const mask = new T.Texture(masks);
    const multiply = tint && new T.Texture(tint);
    for (const texture of [map, mask, multiply]) {
      if (texture) texture.needsUpdate = true;
    }
    return { map, mask, multiply };
  });
}

export async function applyProof(faces, proof, resources, signal, api) {
  const loaded = new Map();
  const { uvHeightMm = .52, uvGlossPct = 20, grainContrast = .78 } = proof.finish ?? {};
  if (Object.keys(faces).length !== Object.keys(proof.faces).length) throw Error('画板数量不匹配');
  for (const [key, face] of Object.entries(faces)) {
    const name = proof.faces[key];
    const expected = face.meshes ? proof.surfaces.find(s => s.id === key).board : key.startsWith('inner') ? [64, 150] : proof.board;
    if (face.region.board.some((v, i) => Math.abs(v - expected[i]) > .1)) throw Error('盒面尺寸不匹配');
    if (!loaded.has(name)) {
      const textures = proof.surfaces
        ? await readPlate(proof.plates[name], signal, api)
        : await loadPlate(name, signal, api);
      loaded.set(name, textures);
      resources.push(...Object.values(textures));
    }
    const { map, mask, multiply } = loaded.get(name);
    if (face.meshes) {
      for (const tex of [map, mask, multiply].filter(Boolean)) {
        tex.flipY = false;
        tex.channel = 0;
        tex.needsUpdate = true;
      }
      for (const source of face.meshes) {
        const mat = source.parent.material.clone();
        mat.color.set(0xffffff);
        mat.map = map;
        mat.alphaMap = mask;
        mat.transparent = true;
        mat.vertexColors = false;
        mat.onBeforeCompile = shader => {
          shader.fragmentShader = shader.fragmentShader.replace(
            '#include <alphamap_fragment>', 'diffuseColor.a *= texture2D(alphaMap, vAlphaMapUv).a;');
        };
        overlay(T.Mesh, source, mat);
        resources.push(mat);
      }
      continue;
    }
    const { part } = face;
    const paper = part.material;
    const mat = paper.isMeshPhysicalMaterial ? paper.clone() : new T.MeshPhysicalMaterial();
    if (!paper.isMeshPhysicalMaterial) T.MeshStandardMaterial.prototype.copy.call(mat, paper);
    mat.map = map;
    mat.clearcoat = 1;
    if (multiply) mat.defines = { ...mat.defines, SJ_MULTIPLY: 1 };
    const values = {
      sjAxis: { value: face.z }, sjBoard: { value: new T.Vector2(face.width, face.height) },
      sjMasks: { value: mask }, sjMultiply: { value: multiply },
      sjStrength: { value: new T.Vector2(1, uvHeightMm / .52) }, sjGloss: { value: uvGlossPct / 100 },
      sjStep: { value: new T.Vector2(1 / mask.image.width, 1 / mask.image.height) },
      sjPrint: { value: 1 }, sjContrast: { value: grainContrast },
    };
    mat.onBeforeCompile = shader => shaderForPlate(shader, values);
    resources.push(part.geometry, mat);
    // Snapshot plates can have local relief on the bottom panel too.
    part.geometry = proof.surfaces ? proofGeometry(face, true, .00000135) : proofGeometry(face, key === 'front');
    part.material = [mat, paper];
  }
}
