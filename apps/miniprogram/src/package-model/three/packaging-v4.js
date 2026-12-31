import { anchors, motionClips } from '../../../../shared/packaging-v4.js';

// Three.Box3 includes invisible descendants. Detach helpers during all pose and
// AR measurements, then restore them so normal model cleanup owns the geometry.
export function preparePackaging(gltf, surfaces) {
  const meta = gltf.parser?.json?.asset?.extras;
  if (meta?.schemaVersion !== 4) return { clips: gltf.animations };
  const {result, guides} = anchors(gltf.scene, gltf.parser, meta.designAreas);
  const faces = surfaces && Object.create(null);
  for (const surface of surfaces ?? []) {
    const entry = result.get(surface.id);
    if (!entry || surface.regionKey !== surface.id) throw Error('归档模型与设计面不符');
    const a = entry.area;
    const board = [a.widthMm ?? a.width_mm, a.heightMm ?? a.height_mm];
    if (String(board) !== String(surface.board)) throw Error('归档画板尺寸不符');
    faces[surface.id] = { ...entry, region: { board }, pose: surface.pose };
  }
  const restore = [];
  for (const obj of guides) {
    const parent = obj.parent;
    obj.removeFromParent();
    restore.push(() => parent.add(obj));
  }
  return { clips: motionClips(gltf.animations, meta), faces, restore: () => restore.forEach(fn => fn()) };
}
