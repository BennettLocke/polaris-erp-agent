import * as T from 'three';
import { clone } from 'three/addons/utils/SkeletonUtils.js';
import { isPrintedFace } from '../shared/packaging-v4.js';
import { DEFAULT_VIEW, suiteMaterial } from './suite-art.js';
import { bagDimensions, createPaperBag, defaultStrap } from './src/components/business/products/carry-bag/paper-bag.js';

export const suiteViews = { perspective: '立体正面', front: '正面平视', back: '背面设计' };

export function suiteModels(styles) {
  return styles.flatMap((style, index) => style.items
    .filter(item => item.has_3d_model && item.glb_url)
    .map(item => ({ item, style, index })));
}

const modelKey = item => JSON.stringify([item.glb_url, item.schemaVersion === 4 ? item.modelSha256 : null]);

// Cache only repeated assets within this viewer. Each instance gets independent transforms,
// visibility, skeletons and node associations, while the cache owns immutable GLB resources.
export function batchModels(models, owner) {
  const counts = new Map(), pending = new Map();
  for (const { item } of models) {
    const key = modelKey(item);
    counts.set(key, (counts.get(key) || 0) + 1);
  }
  return {
    owner,
    async get(item, load) {
      const key = modelKey(item);
      if (counts.get(key) < 2) return load();
      const cached = pending.has(key);
      if (!cached) {
        pending.set(key, load().then(gltf => {
          owner.track(gltf.scene);
          return gltf;
        }).catch(error => {
          pending.delete(key);
          throw error;
        }));
      }
      const { scene, parser, animations } = await pending.get(key);
      const instance = clone(scene);
      const associations = new Map(parser.associations);
      function pair(source, target) {
        if (associations.has(source)) associations.set(target, associations.get(source));
        source.children.forEach((child, i) => pair(child, target.children[i]));
      }
      pair(scene, instance);
      return { scene: instance, animations, parser: { json: parser.json, associations }, cached };
    },
    dispose() {
      pending.clear();
      owner.dispose();
    },
  };
}

// Keep a tiny +Z component so OrbitControls retains azimuth zero at the pole.
const top = [0, 1, .00001];
const directions = {
  box: { perspective: DEFAULT_VIEW, front: top, back: top },
  combo: { perspective: [.42, .72, 1], front: [0, .48, 1], back: [-.25, .24, -1] },
  upright: { perspective: [-.58, .28, 1], front: [0, 0, 1], back: [0, 0, -1] },
};

export function setSuiteView(model, view) {
  const mode = model.bag?.visible ? 'combo' : model.upright ? 'upright' : 'box';
  const flip = mode === 'box' && view === 'back';
  // Flip outside the animation hierarchy. Both guide UVs run right along +X
  // after frontAxis normalization. Reflect Y/Z about the closed box centre.
  const { pivot, base } = model;
  pivot.rotation.x = flip ? Math.PI : 0;
  pivot.position.set(0, flip ? base.min.y + base.max.y : 0, flip ? base.min.z + base.max.z : 0);
  // Edge-on liner triangles can bleed through the bottom at MSAA samples.
  // Only include liners that were visible in the original closed model.
  for (const liner of model.liners) liner.visible = !flip;
  model.overview = mode === 'box' && view === 'perspective';
  return directions[mode][view];
}

export function toggleSuiteBag(model) {
  if (model.pivot.rotation.x) setSuiteView(model, 'perspective');
  model.bag.visible = !model.bag.visible;
}

export function toggleSuiteBox(model, animation, selectView) {
  if (model.pivot.rotation.x) selectView('perspective');
  animation.toggle();
}

// Resolve each board once. A failed optional mask or missing pair never breaks flat preview.
export async function loadProofLayers(item, load) {
  const proof = item.proof3d;
  if (proof?.version !== 1) return {};
  const sheets = new Map();
  async function read(sheet) {
    if (!sheet || !['dual', 'rgba', 'baked'].includes(sheet.mode)) return;
    async function channel(id, color, foilMask = false) {
      const url = id && item.resources?.[id]?.url;
      if (!url) {
        if (foilMask) console.warn('[suite] 烫金遮罩缺少资源', id);
        return;
      }
      try {
        const map = await load(url);
        map.colorSpace = color ? T.SRGBColorSpace : T.NoColorSpace;
        map.premultiplyAlpha = false;
        map.wrapS = map.wrapT = T.ClampToEdgeWrapping;
        map.minFilter = T.LinearMipmapLinearFilter;
        map.magFilter = T.LinearFilter;
        return map;
      } catch {
        if (foilMask) console.warn('[suite] 烫金遮罩加载失败', id);
        return undefined;
      }
    }
    const foils = Array.isArray(sheet.foilLayers) ? sheet.foilLayers.slice(0, 8) : [];
    const [art, white, grain, uv, loaded] = await Promise.all([
      channel(sheet.art, true), channel(sheet.white, true), channel(sheet.grain), channel(sheet.uv),
      Promise.all(foils.map(async foil => ({ ...foil, mask: await channel(foil.mask, false, true) }))),
    ]);
    const foilLayers = loaded.filter(foil => foil.mask);
    if (sheet.mode === 'baked') return foilLayers.length ? { mode: 'baked', foilLayers } : undefined;
    if (art && (sheet.mode === 'rgba' || white)) return { mode: sheet.mode, art, white, grain, uv, foilLayers };
  }
  const layers = item.schemaVersion === 4 ? Object.create(null) : {};
  const faces = item.compositePreviews?.length ? item.printedFaces : Object.keys(item.faces || {});
  await Promise.all(faces.map(async face => {
    if (item.schemaVersion === 4) {
      const surface = item.modelLayout?.surfaces.find(s => s.regionKey === face);
      if (surface && !isPrintedFace(item, surface)) return;
    }
    const key = proof.faceSheets?.[face] || face;
    if (!sheets.has(key)) sheets.set(key, read(proof.faces?.[key]));
    layers[item.schemaVersion === 4 ? face : face.toLowerCase().replace(/[-_]/g, '')] = await sheets.get(key);
  }));
  return layers;
}

// A baked sheet has no separate art resource. Reuse each face's flat PNG.
export function withArtwork(layers, map) {
  return layers?.mode === 'baked' && layers.foilLayers?.length ? { ...layers, mode: 'rgba', art: map } : layers;
}

function layered(layers) {
  return !!layers?.art && (layers.mode === 'rgba' || (layers.mode === 'dual' && !!layers.white));
}

// Enable the physical BRDF only when at least one mask loaded. Preserve the
// original paper's maps, and restore its clearcoat outside the printed area.
function physicalPaper(source) {
  if (source.isMeshPhysicalMaterial) return source;
  const paper = new T.MeshPhysicalMaterial();
  T.MeshStandardMaterial.prototype.copy.call(paper, source);
  paper.defines.PHYSICAL = '';
  return paper;
}

function applyFoils(shader, foils, coated) {
  let declarations = '';
  let blend = '';
  let coat = coated ? '' : 'material.clearcoat = 0.0;\n';
  foils.forEach(({ mask, baseHex, metalness, roughness, clearcoat, holoIntensity }, i) => {
    shader.uniforms['foilMask' + i] = { value: mask };
    shader.uniforms['foilBase' + i] = { value: new T.Color(baseHex) };
    shader.uniforms['foilParams' + i] = { value: new T.Vector4(metalness, roughness, clearcoat, holoIntensity) };
    declarations += `
      uniform sampler2D foilMask${i};
      uniform vec3 foilBase${i};
      uniform vec4 foilParams${i};
    `;
    blend += `
      vec4 foilSample${i} = texture2D(foilMask${i}, vProofUv);
      float coverage${i} = foilSample${i}.r * foilSample${i}.a;
      vec3 tint${i} = mix(foilBase${i}, foilSpectrum, foilParams${i}.w);
      diffuseColor.rgb = mix(diffuseColor.rgb, tint${i}, coverage${i});
      metalnessFactor = mix(metalnessFactor, foilParams${i}.x, coverage${i});
      roughnessFactor = mix(roughnessFactor, foilParams${i}.y, coverage${i});
    `;
    coat += `
      material.clearcoat = mix(material.clearcoat, foilParams${i}.z, coverage${i});
      material.clearcoatRoughness = mix(material.clearcoatRoughness, max(.053, foilParams${i}.y * .6), coverage${i});
    `;
  });
  shader.fragmentShader = declarations + shader.fragmentShader.replace('#include <lights_physical_fragment>', `
    float foilAngle = 1.0 - abs(dot(normal, normalize(vViewPosition)));
    float phase = 6.2831853 * (dot(vProofUv, vec2(2.25, 1.55)) + foilAngle * 2.4);
    vec3 foilSpectrum = .54 + .46 * cos(phase + vec3(0.0, -2.094395, 2.094395));
    ${blend}
    #include <lights_physical_fragment>
    ${coat}
  `);
}

// Three decodes sRGB textures before filtering. Compose in linear working space,
// after baseColorFactor * paper.map and before the unchanged V3 PBR lighting.
export function printLayers(paper, layers, coords = 'uv') {
  const { mode, art, white, grain, uv } = layers;
  const foils = layers.foilLayers?.filter(layer => layer.mask) ?? [];
  const coated = !!paper.clearcoat;
  if (foils.length) {
    paper = physicalPaper(paper);
    if (!coated) paper.clearcoat = 1; // Three only includes USE_CLEARCOAT for positive values.
  }
  paper.customProgramCacheKey = () => ['proof3d-v1', mode, coords, !!grain, !!uv, foils.length, coated].join('/');
  paper.onBeforeCompile = shader => {
    let declarations = 'varying vec2 vProofUv;\n';
    shader.vertexShader = declarations + `
      #ifndef USE_UV1
        attribute vec2 uv1;
      #endif
    ` + shader.vertexShader.replace('#include <uv_vertex>', `
      #include <uv_vertex>
      vProofUv = ${coords};
    `);
    const bind = (name, value) => {
      if (!value) return;
      shader.uniforms[name] = { value };
      declarations += 'uniform sampler2D ' + name + ';\n';
    };
    bind('proofArt', art);
    bind('proofWhite', white);
    bind('proofGrain', grain);
    bind('proofUv', uv);
    const ink = mode === 'dual' ? `
      vec3 B = texture2D(proofArt, vProofUv).rgb;
      vec3 W = texture2D(proofWhite, vProofUv).rgb;
      diffuseColor.rgb = B + (W - B) * diffuseColor.rgb;
    ` : `
      vec4 ink = texture2D(proofArt, vProofUv);
      diffuseColor.rgb = mix(diffuseColor.rgb, ink.rgb, ink.a);
    `;
    shader.fragmentShader = declarations + shader.fragmentShader.replace('#include <map_fragment>', `
      #include <map_fragment>
      ${ink}
      diffuseColor.a = 1.0;
    `);
    if (uv) shader.fragmentShader = shader.fragmentShader.replace('#include <roughnessmap_fragment>', `
      #include <roughnessmap_fragment>
      vec4 varnish = texture2D(proofUv, vProofUv);
      roughnessFactor = mix(roughnessFactor, min(roughnessFactor, .17), varnish.r * varnish.a);
    `);
    if (grain) shader.fragmentShader = shader.fragmentShader.replace('#include <normal_fragment_maps>', `
      #include <normal_fragment_maps>
      vec4 emboss = texture2D(proofGrain, vProofUv);
      float relief = emboss.r * emboss.a;
      vec3 dx = normalize(dFdx(-vViewPosition)), dy = normalize(dFdy(-vViewPosition));
      vec3 rx = cross(dy, normal), ry = cross(normal, dx);
      float det = dot(dx, rx) * faceDirection;
      normal = normalize(normal - .32 * sign(det) * (dFdx(relief)*rx + dFdy(relief)*ry));
    `);
    if (foils.length) applyFoils(shader, foils, coated);
  };
  return paper;
}

// The closed lid and guide share world X/Z, but their UVs have different scales.
// Keep ink on its own channel and sample paper at the same points as the rim.
export function suiteArtworkMaterial(mesh, map, closed, layers) {
  layers = withArtwork(layers, map);
  let paper = closed?.cover?.isMeshStandardMaterial ? closed.cover.clone() : new T.MeshStandardMaterial();
  const basis = closed?.basis?.uv;
  const proof = layered(layers) && mesh.geometry.attributes.uv;
  if (basis && mesh.geometry.attributes.uv) {
    const geometry = mesh.geometry.clone();
    const center = closed.bounds.getCenter(new T.Vector3());
    const point = new T.Vector3();
    const uv = new T.Vector2();
    const grain = [];
    for (let i = 0; i < geometry.attributes.position.count; i++) {
      mesh.getVertexPosition(i, point).applyMatrix4(mesh.matrixWorld).sub(center);
      uv.copy(basis.center).addScaledVector(basis.right, point.x * 1000).addScaledVector(basis.up, -point.z * 1000);
      grain.push(uv.x, uv.y);
    }
    geometry.setAttribute('uv1', geometry.attributes.uv);
    geometry.setAttribute('uv', new T.Float32BufferAttribute(grain, 2));
    geometry.deleteAttribute('tangent');
    if (geometry.index && geometry.attributes.normal) geometry.computeTangents();
    mesh.geometry = geometry;
    if (!proof) {
      map = map.clone();
      map.channel = 1;
    }
  }
  // Ink coverage affects colour only. The sheet itself always stays opaque.
  if (proof) paper = printLayers(paper, layers, basis ? 'uv1' : 'uv');
  else {
    paper.map = map;
    paper.onBeforeCompile = compositeInk;
  }
  paper.vertexColors = paper.wireframe = false;
  paper.transparent = false;
  paper.depthWrite = true;
  paper.opacity = 1;
  paper.side = T.DoubleSide;
  paper.polygonOffset = true;
  paper.polygonOffsetFactor = paper.polygonOffsetUnits = -2;
  return paper;
}

// Only unmarked models may use the lid's X/Z projection. V3 also declares
// developed-film-uv, but has its own material-index contract.
export function prepareSuitePouch(root, meta, item) {
  const v3 = meta?.schemaVersion === 3 && meta.packageType === 'pouch';
  const film = meta?.mapping === 'developed-film-uv';
  if (!film && meta?.packageType !== 'pouch' && item.packageType !== 'pouch' &&
      item.product_kind !== 'pouch' && item.mapping !== 'developed-film-uv') {
    return null;
  }
  const guides = [];
  root.traverse(mesh => {
    if (!v3 && mesh.userData.guideOnly) {
      mesh.visible = false;
      guides.push(mesh);
    }
    if (!mesh.isMesh) return;
    for (const material of Array.isArray(mesh.material) ? mesh.material : [mesh.material]) {
      const normal = material.normalMap;
      if (normal) normal.wrapS = normal.wrapT = T.ClampToEdgeWrapping;
    }
  });
  if (v3) return { v3: true };

  // Both V2 gussets use slot 3. Bind only complete, unambiguous parent sets.
  const keys = ['front', 'backLeft', 'backRight', 'left', 'right'];
  const panels = new Map();
  if (film && guides.length === keys.length && (meta.designRegionVersion ?? 2) === 2) {
    for (const key of keys) {
      const guide = guides.find(node => node.userData.regionKey === key);
      if (guide?.isMesh && guide.userData.guideOnly === true && guide.parent?.isMesh) {
        panels.set(guide.parent, key);
      }
    }
    if (panels.size !== keys.length) panels.clear();
  }
  return { panels };
}

export function applyLegacyPouch(mesh, panels, maps, parser, item, layers = {}) {
  if (mesh.userData.guideOnly) return;
  const key = panels.get(mesh);
  const face = key === 'right' && item.pouch_shared_side !== false ? 'left' : key;
  const map = face && maps[face.toLowerCase()];
  const paint = original => {
    const base = suiteMaterial(original, mesh.name, parser, item, !!item.base_color_hex);
    if (!map || !mesh.geometry.attributes.uv) return base;
    const material = base === original ? original.clone() : base;
    map.channel = 0;
    map.flipY = false;
    material.vertexColors = false;
    const proof = withArtwork(layers[face.toLowerCase()], map);
    if (proof?.foilLayers?.length) return printLayers(material, proof);
    material.map = map;
    material.onBeforeCompile = compositeInk;
    return material;
  };
  mesh.material = Array.isArray(mesh.material) ? mesh.material.map(paint) : paint(mesh.material);
}

function compositeInk(shader) {
  shader.fragmentShader = shader.fragmentShader.replace('#include <map_fragment>', `
    vec4 ink = texture2D(map, vMapUv);
    diffuseColor.rgb = mix(diffuseColor.rgb, ink.rgb, ink.a);
  `);
}

export function createSuiteBag(item, closed, sweep, artwork, layers = {}) {
  const spec = item.bag ?? {};
  const dimensions = spec.dimensions ?? bagDimensions(closed.size);
  const strap = spec.strap ?? defaultStrap(dimensions);
  const { group, paper, color } = createPaperBag(dimensions, spec.extra, {
    source: closed, finish: spec.finish, strap,
  });
  color((spec.finish?.mode === 'custom' && spec.body) || item.base_color_hex || closed.cover?.color || 0xffffff,
    strap.color, strap.metal);
  // Clone before changing either panel so a flat front cannot overwrite a layered back.
  const panels = [paper, paper.clone()];
  const front = item.face_urls?.bagFront ? layers.bagfront : layers.bagback;
  for (const [i, name] of ['正面设计区域', '背面设计区域'].entries()) {
    const material = panels[i];
    const proof = withArtwork(i && item.bag_diff_sides && item.face_urls?.bagBack ? layers.bagback : front, artwork[i]);
    if (layered(proof)) {
      group.getObjectByName(name).material = printLayers(material, proof, 'vec2(uv1.x, 1.0 - uv1.y)');
      continue;
    }
    const map = artwork[i];
    map.wrapS = map.wrapT = T.ClampToEdgeWrapping;
    map.channel = 1;
    map.flipY = true;
    map.needsUpdate = true;
    material.map = map;
    material.onBeforeCompile = compositeInk;
    group.getObjectByName(name).material = material;
  }

  // The box GLB is in metres. Calibrate against the pinned length when available.
  const span = closed.bounds.getSize(new T.Vector3());
  const mm = item.productPreview?.dimensions?.[0] > 0 ? span.x / item.productPreview.dimensions[0] : .001;
  group.scale.setScalar(mm);
  group.rotation.y = Math.PI + .32;
  const bag = new T.Box3().setFromObject(group, true);
  // Keep even the outermost handle left of every sampled pose of the lid.
  group.position.set(sweep.min.x - span.x * .09 - bag.max.x,
    closed.bounds.min.y - bag.min.y, closed.bounds.min.z);
  group.visible = false;
  return group;
}

// Fit the two boxes individually to avoid reserving empty diagonal corners.
// For each corner, account for perspective using its depth toward the camera.
export function fitSuiteCamera(camera, target, direction, box, bag, padding = 1.1) {
  const view = new T.Vector3(...direction).normalize();
  const right = new T.Vector3().crossVectors(camera.up, view).normalize();
  const up = new T.Vector3().crossVectors(view, right);
  const tan = Math.tan(T.MathUtils.degToRad(camera.fov / 2));
  const total = box.clone();
  if (bag) total.union(bag);
  total.getCenter(target);
  const p = new T.Vector3();
  let distance = 0;
  for (const bounds of bag ? [box, bag] : [box]) {
    for (const x of [bounds.min.x, bounds.max.x]) for (const y of [bounds.min.y, bounds.max.y]) {
      for (const z of [bounds.min.z, bounds.max.z]) {
        p.set(x, y, z).sub(target);
        const radius = Math.max(Math.abs(p.dot(right)) / camera.aspect, Math.abs(p.dot(up)));
        distance = Math.max(distance, p.dot(view) + padding * radius / tan);
      }
    }
  }
  camera.near = distance / 1000;
  camera.far = distance * 16;
  camera.position.copy(target).addScaledVector(view, distance);
  camera.lookAt(target);
  camera.updateProjectionMatrix();
  return distance;
}

export { contactShadow } from './src/components/business/products/global-lights.js';
