import { createHandleTools } from './bag-handles.js';
import { createPaperTools } from './bag-paper.js';

export function createBagTools(three, { strapWidth, autoLength, includeLid }) {
  const {
    Box3, BufferGeometry, Float32BufferAttribute, Group, Mesh, MeshStandardMaterial, PlaneGeometry, Vector2, Vector3,
  } = three;
  const { addHandles, bagUnit, defaultStrap, STRAP } = createHandleTools(three, strapWidth);
  const { bagPaper, lidSurface, TILE_MM } = createPaperTools(three);

  const BAG_ALLOWANCE = { width: 15, height: 30, depth: 10 };

  // Called before the studio centers/scales the GLB, with the animation at its closed endpoint.
  function measureClosedBox(root) {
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
    return { size, bounds, ...(includeLid && { lid }), ...(lid && lidSurface(lid, lidBounds)) };
  }

  function bagDimensions(box, extra = BAG_ALLOWANCE) {
    return {
      width: box.length + extra.width,
      height: box.width + extra.height,
      depth: box.height + extra.depth,
    };
  }

  // Unfold a triangle strip around each shared edge. A Z/Y projection would
  // shorten the two sloped V folds and flatten the recessed horizontal crease.
  function foldedPaper(strips) {
    const positions = [], uv = [];
    for (const strip of strips) {
      const points = strip.map(p => new Vector3(...p));
      const flat = [new Vector2(), new Vector2(points[0].distanceTo(points[1]), 0)];
      for (let i = 2; i < points.length; i++) {
        const a = i - 2, b = i - 1;
        const axis = points[b].clone().sub(points[a]).normalize();
        const delta = points[i].clone().sub(points[a]);
        const along = delta.dot(axis);
        const across = delta.cross(axis).length();
        const u = flat[b].clone().sub(flat[a]).normalize();
        const v = new Vector2(-u.y, u.x);
        flat.push(flat[a].clone().addScaledVector(u, along).addScaledVector(v, i % 2 ? -across : across));
        for (const j of i % 2 ? [b, a, i] : [a, b, i]) {
          positions.push(...points[j].toArray());
          uv.push(flat[j].x / TILE_MM, flat[j].y / TILE_MM);
        }
      }
    }
    const geometry = new BufferGeometry();
    geometry.setAttribute('position', new Float32BufferAttribute(positions, 3));
    geometry.setAttribute('uv', new Float32BufferAttribute(uv, 2));
    geometry.computeVertexNormals();
    return geometry;
  }

  // All vertices are in mm, with the origin at the centre of the base. Front faces -Z.
  function createPaperBag(dimensions, allowance = BAG_ALLOWANCE, options = {}) {
    const { width, height, depth } = dimensions;
    const strap = { ...(autoLength && options.strap?.length == null ? defaultStrap(dimensions) : STRAP), ...options.strap };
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
      group.add(mesh);
      return mesh;
    };

    const { fabric, metal } = addHandles(add, dimensions, unit, strap);
    const crease = Math.min(d, height * .26);
    const rows = [0, crease - 1.3 * unit, crease, crease + 1.3 * unit, h];
    // Stop the print one millimetre inside the corner. The unprinted return
    // follows the recessed panel on one side and the straight gusset on the other.
    const printable = w - unit;
    const edge = (side, y) => [side * printable, y - h / 2, y === crease ? -.42 * unit : 0];
    const panel = foldedPaper([rows.flatMap(y => [edge(-1, y), edge(1, y)])]);
    const trims = [-1, 1].map(side => foldedPaper([rows.flatMap(y =>
      [edge(side, y), [side * w, y - h / 2, 0]])]));
    const art = [];
    const pos = panel.attributes.position;
    for (let i = 0; i < pos.count; i++) {
      art.push(pos.getX(i) < 0 ? 0 : 1, Math.max(0, Math.min(1, .5 + pos.getY(i) / h)));
    }
    panel.setAttribute('uv1', new Float32BufferAttribute(art, 2));
    // The side wall recedes towards the centre. Full-width inner sheets would
    // poke through it, showing the lining colour down the outside of the seam.
    const inner = new PlaneGeometry(2 * printable, height);
    const lip = wrap(new PlaneGeometry(width, thickness));
    const turn = wrap(new PlaneGeometry(2 * printable, 40 * unit));
    for (const sign of [-1, 1]) {
      const front = sign < 0;
      const yaw = front ? Math.PI : 0;
      add(front ? '正面设计区域' : '背面设计区域', panel, paper, 0, h / 2, sign * d).rotation.y = yaw;
      for (const trim of trims) add('包边', trim, fold, 0, h / 2, sign * d).rotation.y = yaw;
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
      const strips = [];
      for (const edge of [-d, d]) {
        const a = [sign * w, 0, edge], b = [sign * w, neck[1], edge], c = [sign * w, h, edge];
        strips.push([base, a, pivot, b, neck, c, mouth]);
      }
      add('侧褶', foldedPaper(strips), fold);
    }
    const base = new PlaneGeometry(width, depth);
    add('袋底', wrap(base), fold).rotation.x = Math.PI / 2;
    const insert = add('底托', base, liner, 0, thickness);
    insert.rotation.x = -Math.PI / 2;
    insert.scale.set(printable / w, (d - thickness) / d, 1);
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

  return { BAG_ALLOWANCE, measureClosedBox, bagDimensions, createPaperBag, STRAP, defaultStrap };
}
