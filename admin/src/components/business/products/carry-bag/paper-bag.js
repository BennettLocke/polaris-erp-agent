import {
  Box3, BufferGeometry, Float32BufferAttribute, Group, Mesh, MeshStandardMaterial, PlaneGeometry, Vector3,
} from 'three';
import { addHandles, bagUnit, defaultStrap, STRAP } from './bag-handles.js';
import { bagPaper, lidSurface } from './bag-paper.js';
export { defaultStrap, STRAP };

export const BAG_ALLOWANCE = { width: 15, height: 30, depth: 10 };

// Called before the studio centers/scales the GLB, with the animation at its closed endpoint.
export function measureClosedBox(root) {
  const bounds = new Box3();
  const vertex = new Vector3();
  let lid, lidBounds, score = -1;
  root.updateWorldMatrix(true, true);
  root.traverseVisible(node => {
    if (!node.isMesh || !node.geometry.attributes.position) return;
    const part = new Box3();
    for (let i = 0; i < node.geometry.attributes.position.count; i++) {
      node.getVertexPosition(i, vertex);
      part.expandByPoint(vertex.applyMatrix4(node.matrixWorld));
    }
    if (part.isEmpty()) return;
    bounds.union(part);
    const material = [node.material].flat().find(m => m?.color);
    if (!material) return;
    const span = part.getSize(new Vector3());
    const area = span.x * span.z;
    const name = node.userData.name ?? node.name;
    const named = /^(顶盖|盒盖|上盖|lid|cover)$/i.test(name) || node.parent?.name === '顶盖';
    const rank = named ? area + 1e6 : area;
    if (rank > score || (rank === score && part.max.y > lidBounds.max.y)) {
      lid = node;
      lidBounds = part;
      score = rank;
    }
  });
  const { x, y, z } = bounds.getSize(new Vector3());
  const mm = value => Math.round(value * 10000) / 10;
  const size = { length: mm(x), width: mm(z), height: mm(y) };
  if (!Object.values(size).every(n => Number.isFinite(n) && n > 0)) return null;
  return { size, bounds, ...(lid && lidSurface(lid, lidBounds)) };
}

export function bagDimensions(box, extra = BAG_ALLOWANCE) {
  return {
    width: box.length + extra.width,
    height: box.width + extra.height,
    depth: box.height + extra.depth,
  };
}

// All vertices are in mm, with the origin at the centre of the base. Front faces -Z.
export function createPaperBag(dimensions, allowance = BAG_ALLOWANCE, options = {}) {
  const { width, height, depth } = dimensions;
  const strap = { ...(options.strap?.length == null ? defaultStrap(dimensions) : STRAP), ...options.strap };
  const finish = { mode: 'cover', ...options.finish };
  const group = new Group();
  group.name = '手提袋';
  const w = width / 2, d = depth / 2, h = height;
  const unit = bagUnit(dimensions);
  const thickness = .48 * unit;
  const { paper, fold, wrap, borrowed } = bagPaper(options.source, finish);
  const liner = new MeshStandardMaterial({ roughness: .9 });
  const add = (name, geometry, material, x = 0, y = 0, z = 0) => {
    const mesh = new Mesh(geometry, material);
    mesh.name = name;
    mesh.position.set(x, y, z);
    mesh.castShadow = true;
    group.add(mesh);
    return mesh;
  };

  const { fabric, metal } = addHandles(add, dimensions, unit, strap);
  const panel = new PlaneGeometry(width, height, 1, 4).toNonIndexed();
  const crease = Math.min(d, height * .26);
  // Separate normals on either side keep the crease distinct from the flat paper.
  const rows = [h, crease + 1.3 * unit, crease, crease - 1.3 * unit, 0];
  const pos = panel.attributes.position;
  for (let i = 0; i < pos.count; i++) {
    const row = Math.round(4 * (1 - panel.attributes.uv.getY(i)));
    pos.setY(i, rows[row] - h / 2);
    if (row === 2) pos.setZ(i, -.42 * unit);
  }
  panel.computeVertexNormals();
  wrap(panel);
  const inner = new PlaneGeometry(width, height);
  const lip = wrap(new PlaneGeometry(width, thickness));
  const turn = wrap(new PlaneGeometry(width, 40 * unit));
  for (const sign of [-1, 1]) {
    const front = sign < 0;
    const yaw = front ? Math.PI : 0;
    add(front ? '正面设计区域' : '背面设计区域', panel, paper, 0, h / 2, sign * d).rotation.y = yaw;
    add('袋内衬', inner, liner, 0, h / 2, sign * (d - thickness)).rotation.y = yaw + Math.PI;
    add('袋口折边', lip, fold, 0, h, sign * (d - thickness / 2)).rotation.x = -Math.PI / 2;
    add('袋口加固', turn, fold, 0, h - 20 * unit, sign * (d - thickness * 1.5)).rotation.y = yaw + Math.PI;

    // Diagonal bottom tucks feed into a centre crease, limited to the spare space beside the box.
    const bottom = Math.min(crease, (h - allowance.height) * .85);
    const inset = Math.min(d * .32, allowance.width * .38, w * .12);
    const peak = Math.min(d * .55, inset + allowance.height * .38, w * .24);
    const pivot = [sign * (w - inset), bottom, 0];
    const base = [sign * w, 0, 0];
    const neck = [sign * (w - inset), h - allowance.height, 0];
    const mouth = [sign * (w - peak), h, 0];
    const points = [];
    for (const edge of [-d, d]) {
      const a = [sign * w, 0, edge], b = [sign * w, neck[1], edge], c = [sign * w, h, edge];
      points.push(base, a, pivot, pivot, a, b, pivot, b, neck, neck, b, c, neck, c, mouth);
    }
    const gusset = new BufferGeometry();
    gusset.setAttribute('position', new Float32BufferAttribute(points.flat(), 3));
    gusset.computeVertexNormals();
    add('侧褶', wrap(gusset, 'zy'), fold);
  }
  const base = new PlaneGeometry(width, depth);
  add('袋底', wrap(base), fold).rotation.x = Math.PI / 2;
  add('底托', base, liner, 0, thickness).rotation.x = -Math.PI / 2;
  function color(body, handle, hardware = strap.metal) {
    paper.color.set(body);
    fold.color.copy(paper.color);
    liner.color.copy(paper.color).multiplyScalar(.38);
    fabric.color.set(handle);
    metal.color.set(hardware);
  }
  color(options.source?.cover?.color ?? '#b61528', strap.color);
  return { group, color, borrowed, paper, fold };
}
