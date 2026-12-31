// A frozen order may explicitly opt into a default-off face. A stale URL alone
// must never turn it on.
export function isPrintedFace(item, surface) {
  return Array.isArray(item.printedFaces) ? item.printedFaces.includes(surface.regionKey)
    : (surface.enabled ?? surface.defaultEnabled ?? true);
}

// Shared between the browser and the native Three.js bundle. Always read glTF
// identities before the viewer clones materials or adds any artwork meshes.
export function poseFraction(pose, meta) {
  if (pose === 'open') return 0;
  if (pose === 'closed') return 1;
  const angle = meta.animations?.openClose?.openAngleDeg;
  if (!Number.isFinite(pose) || !(angle > 0 && pose >= 0 && pose <= angle)) throw Error('开合角度无效');
  return 1 - pose / angle;
}

export function motionClips(clips, meta) {
  const names = meta?.schemaVersion === 4 && meta.animations?.openClose?.clips;
  if (!names) return clips;
  return names.map(name => {
    const matches = clips.filter(clip => clip.name === name);
    if (matches.length !== 1) throw Error('开合动画不匹配：' + name);
    return matches[0];
  });
}

function lookup(entries, name) {
  const index = entries.findIndex(e => e.name === name);
  if (!name || index < 0 || entries.some((e, i) => i !== index && e.name === name))
    throw Error('模型锚点缺失或重复：' + name);
  return index;
}

export function anchors(root, parser, areas) {
  const { json, associations } = parser;
  const nodes = new Map(), materials = new Map(), guides = new Set();
  const names = new Set(areas.map(a => a.guideNodeName ?? a.guideNode).filter(Boolean));
  root.updateWorldMatrix(true, true);
  root.traverse(obj => {
    const i = associations.get(obj)?.nodes;
    if (i != null) {
      if (nodes.has(i)) throw Error('重复的节点实例');
      nodes.set(i, obj);
    }
    if (obj.userData.guideOnly || names.has(json.nodes[i]?.name)) {
      obj.visible = false;
      guides.add(obj);
    }
  });
  root.traverseVisible(obj => {
    if (!obj.isMesh) return;
    const slot = associations.get(obj.material)?.materials;
    if (slot == null) return;
    if (!materials.has(slot)) materials.set(slot, []);
    materials.get(slot).push(obj);
  });
  const result = new Map();
  for (const a of areas) {
    const key = a.regionKey ?? a.id;
    if (result.has(key) || (a.uvChannel ?? 0) !== 0) throw Error('设计面标识或 UV 通道无效');
    const planar = a.surfaceMode === 'planar';
    let sources, part;
    if (planar) {
      const guide = nodes.get(lookup(json.nodes, a.guideNodeName ?? a.guideNode));
      if (!guide?.userData.guideOnly || a.clipToGuide === false) throw Error(key + ' 定位面不匹配');
      sources = guide.isMesh ? [guide] : guide.children.filter(obj => obj.isMesh);
      const parent = guide.parent;
      const candidates = (parent.isMesh ? [parent] : parent.children).filter(mesh => mesh.isMesh &&
        !guides.has(mesh) && (a.materialIndex == null || associations.get(mesh.material)?.materials === a.materialIndex));
      part = candidates[0];
    } else {
      const slot = lookup(json.materials, a.materialName);
      if (a.materialIndex != null && slot !== a.materialIndex) throw Error(key + ' 材质索引不匹配');
      sources = materials.get(slot) ?? [];
      part = sources[0];
    }
    if (!part || !sources.length || sources.some(mesh => mesh.geometry.attributes.uv?.itemSize !== 2))
      throw Error(key + ' 缺少实体或 UV0');
    const meshes = sources.map(mesh => {
      const parent = planar ? part : mesh;
      return { parent, geometry: mesh.geometry,
        matrix: parent.matrixWorld.clone().invert().multiply(mesh.matrixWorld) };
    });
    result.set(key, { part, meshes, area: a });
  }
  return { result, guides };
}

export function overlay(Mesh, source, material) {
  const layer = new Mesh(source.geometry, material);
  layer.matrixAutoUpdate = false;
  layer.matrix.copy(source.matrix);
  material.polygonOffset = true;
  material.polygonOffsetFactor = material.polygonOffsetUnits = -2;
  material.depthWrite = false;
  layer.renderOrder = 1;
  source.parent.add(layer);
  return layer;
}
