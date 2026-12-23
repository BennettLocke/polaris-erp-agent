import {
  DataTexture, DoubleSide, Float32BufferAttribute, FrontSide, MeshStandardMaterial,
  RedFormat, RepeatWrapping, Vector2, Vector3,
} from 'three';

// Sample the broad, upward-facing lid triangle while the box is closed.
// Express its UV basis in mm rather than stretching a whole image across each new panel.
export function lidSurface(mesh, bounds) {
  const { attributes, index, groups } = mesh.geometry;
  const count = index?.count ?? attributes.position.count;
  const a = new Vector3(), b = new Vector3(), c = new Vector3();
  const vertex = (point, i) => mesh.getVertexPosition(i, point).applyMatrix4(mesh.matrixWorld);
  const id = i => index ? index.getX(i) : i;
  let best = 0, tri;
  const threshold = bounds.max.y - (bounds.max.y - bounds.min.y) * .25 - 1e-6;
  for (let i = 0; i < count; i += 3) {
    vertex(a, id(i));
    vertex(b, id(i + 1));
    vertex(c, id(i + 2));
    if (Math.min(a.y, b.y, c.y) < threshold) continue;
    const area = (b.z - a.z) * (c.x - a.x) - (b.x - a.x) * (c.z - a.z);
    if (area > best) {
      best = area;
      tri = i;
    }
  }
  const group = groups.find(g => tri >= g.start && tri < g.start + g.count);
  const cover = Array.isArray(mesh.material) ? mesh.material[group?.materialIndex ?? 0] : mesh.material;
  if (!cover?.color) return {};
  const basis = {};
  if (tri !== undefined) {
    const ids = [id(tri), id(tri + 1), id(tri + 2)];
    vertex(a, ids[0]);
    vertex(b, ids[1]).sub(a);
    vertex(c, ids[2]).sub(a);
    const mid = bounds.getCenter(new Vector3());
    for (const [key, attr] of Object.entries(attributes)) {
      if (!/^uv\d*$/.test(key)) continue;
      const [origin, u, v] = ids.map(i => new Vector2().fromBufferAttribute(attr, i));
      u.sub(origin);
      v.sub(origin);
      const right = u.clone().multiplyScalar(c.z).addScaledVector(v, -b.z).divideScalar(best * 1000);
      const up = v.clone().multiplyScalar(-b.x).addScaledVector(u, c.x).divideScalar(best * 1000);
      const center = origin.addScaledVector(right, (a.x - mid.x) * 1000).addScaledVector(up, (mid.z - a.z) * 1000);
      if (Math.abs(right.cross(up)) > 1e-15) basis[key] = { center, right, up };
    }
  }
  return { cover, basis };
}

function paperGrain() {
  const data = new Uint8Array(128 * 128);
  let state = 23;
  for (let i = 0; i < data.length; i++) {
    state = Math.imul(state, 1664525) + 1013904223;
    data[i] = state >>> 24;
  }
  const map = new DataTexture(data, 128, 128, RedFormat);
  map.wrapS = map.wrapT = RepeatWrapping;
  map.needsUpdate = map.generateMipmaps = true;
  return map;
}

export function bagPaper(source, finish) {
  const inherit = source?.cover && finish.mode === 'cover';
  const paper = inherit ? source.cover.clone() : new MeshStandardMaterial({
    roughness: finish.roughness ?? .79, metalness: finish.metalness ?? 0,
    bumpMap: paperGrain(), bumpScale: .022,
  });
  // GLB vertex tints belong to the lid mesh, not the generated paper panels.
  paper.vertexColors = false;
  paper.side = FrontSide;
  const fold = paper.clone();
  fold.side = DoubleSide;
  fold.flatShading = true;
  // Only the GLB owns the texture images. Geometry carries the per-panel UV transforms.
  const borrowed = new Set(inherit ? Object.values(paper).filter(t => t?.isTexture) : []);
  const channels = new Set(['uv']);
  for (const texture of borrowed) channels.add(texture.channel ? 'uv' + texture.channel : 'uv');
  function wrap(geometry, plane = 'xy') {
    const position = geometry.attributes.position;
    for (const key of channels) {
      const axes = inherit && (source.basis?.[key] ?? source.basis?.uv);
      const values = [];
      for (let i = 0; i < position.count; i++) {
        const x = plane === 'zy' ? position.getZ(i) : position.getX(i);
        const y = position.getY(i);
        if (axes) {
          const { center, right, up } = axes;
          values.push(center.x + x * right.x + y * up.x, center.y + x * right.y + y * up.y);
        } else {
          values.push(x / 42, y / 42);
        }
      }
      geometry.setAttribute(key, new Float32BufferAttribute(values, 2));
    }
    return geometry;
  }
  return { paper, fold, borrowed, wrap };
}
