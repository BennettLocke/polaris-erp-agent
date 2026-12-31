export function createHandleTools({
  BufferGeometry, CatmullRomCurve3, CircleGeometry, DataTexture, Float32BufferAttribute,
  LinearFilter, LinearMipmapLinearFilter, MeshStandardMaterial, RepeatWrapping, SphereGeometry,
  TorusGeometry, TubeGeometry, Vector3,
}, strapWidth) {
  const STRAP = { type: 'inside', width: strapWidth, length: 450, color: '#442808', metal: '#000000' };

  function wovenCotton() {
    // Two warp threads per repeat. Alternate the raised thread at each crossing.
    const n = 64, data = new Uint8Array(n * n * 4);
    for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) {
      const u = x / n * 2 * Math.PI, v = y / n * 2 * Math.PI;
      const shade = 208 + 23 * Math.cos(2 * u) + 20 * Math.cos(u) * Math.cos(v) + 4 * Math.cos(6 * v);
      const i = (y * n + x) * 4;
      data[i] = data[i + 1] = data[i + 2] = shade;
      data[i + 3] = 255;
    }
    const map = new DataTexture(data, n, n);
    map.wrapS = map.wrapT = RepeatWrapping;
    map.magFilter = LinearFilter;
    map.anisotropy = 4;
    map.minFilter = LinearMipmapLinearFilter;
    map.generateMipmaps = map.needsUpdate = true;
    return map;
  }

  function bagUnit({width, height, depth}) {
    return Math.min(1, width / 190, height / 155, depth / 32);
  }

  function strapPath(dimensions, requestedWidth) {
    const unit = bagUnit(dimensions);
    const spacing = Math.min(90, dimensions.width * .247);
    const depth = dimensions.depth / 2, tail = 36 * unit;
    const width = Math.min(requestedWidth, dimensions.width * .22, dimensions.depth * .83);
    const anchor = depth - 2.4 * unit;
    const crown = Math.min(anchor, Math.max(depth * .46, width / 2 + 1.5 * unit));
    function path(rise) {
      const point = (x, t) => new Vector3(x * spacing, t * rise, anchor + (crown - anchor) * t * t);
      return new CatmullRomCurve3([
        new Vector3(-spacing, -tail, anchor), point(-1, 0), point(-.94, .34),
        point(-.75, .78), point(-.44, .96), point(0, 1),
        point(.44, .96), point(.75, .78), point(.94, .34), point(1, 0),
        new Vector3(spacing, -tail, anchor),
      ]);
    }
    return { path, spacing, bandWidth: width };
  }

  function defaultStrap(dimensions) {
    // Rise above the rim in mm. Measure the same spline used to render both hidden ends.
    const rise = Math.max(80, Math.min(200, (dimensions.width + dimensions.height) / 4));
    const { path } = strapPath(dimensions, STRAP.width);
    const length = Math.max(240, Math.min(720, Math.round(path(rise).getLength())));
    return { ...STRAP, length };
  }

  function strapCurve(path, length) {
    // Solve for the rise, keeping the requested cut length inclusive of the two hidden ends.
    let low = 0, high = length / 2;
    for (let i = 0; i < 14; i++) {
      const mid = (low + high) / 2;
      if (path(mid).getLength() < length) low = mid;
      else high = mid;
    }
    return path(high);
  }

  function wovenBand(curve, width, unit) {
    const steps = 96, half = width / 2, edge = .72 * unit;
    const section = [
      [-half, 0], [-half + edge, edge], [-half + 2 * edge, edge],
      [0, edge * 1.3], [half - 2 * edge, edge], [half - edge, edge],
      [half, 0], [half - edge, -edge], [half - 2 * edge, -edge],
      [0, -edge * 1.3], [-half + 2 * edge, -edge], [-half + edge, -edge], [-half, 0],
    ];
    const vertices = [], uv = [], colors = [], indices = [], length = curve.getLength();
    const z = new Vector3(0, 0, 1);
    for (let i = 0; i <= steps; i++) {
      const t = i / steps;
      const p = curve.getPointAt(t), tangent = curve.getTangentAt(t);
      // Keep the ends flush against the paper, turn the broad face under the hand.
      const turn = Math.max(0, Math.min(1, (t - .28) / .44));
      const across = new Vector3().crossVectors(tangent, z).normalize()
        .applyAxisAngle(tangent, Math.PI * turn * turn * (3 - 2 * turn));
      const normal = new Vector3().crossVectors(across, tangent);
      for (const [j, [x, y]] of section.entries()) {
        vertices.push(...p.clone().addScaledVector(across, x).addScaledVector(normal, y).toArray());
        uv.push((x + half) / 2.25, t * length / 1.7);
        const shade = [ .57, 1.05, .86, 1.18, .86, 1.05, .57 ][j % 6];
        colors.push(shade, shade, shade);
        if (i && j) {
          const k = i * section.length + j, a = k - section.length;
          indices.push(a - 1, a, k, a - 1, k, k - 1);
        }
      }
    }
    const end = steps * section.length;
    for (let j = 1; j < section.length - 2; j++) {
      indices.push(0, j + 1, j, end, end + j, end + j + 1);
    }
    const geometry = new BufferGeometry();
    geometry.setAttribute('position', new Float32BufferAttribute(vertices, 3));
    geometry.setAttribute('uv', new Float32BufferAttribute(uv, 2));
    geometry.setAttribute('color', new Float32BufferAttribute(colors, 3));
    geometry.setIndex(indices);
    geometry.computeVertexNormals();
    return geometry;
  }

  function addHandles(add, { width, height, depth }, unit, options) {
    const metal = new MeshStandardMaterial({ color: options.metal, metalness: .9, roughness: .22 });
    const fabric = new MeshStandardMaterial({ color: options.color, roughness: .73 });
    const d = depth / 2;
    if (options.type === 'inside') {
      const weave = wovenCotton();
      fabric.map = fabric.bumpMap = weave;
      fabric.vertexColors = true;
      fabric.bumpScale = .16;
      const { path, spacing, bandWidth } = strapPath({width, height, depth}, options.width);
      const curve = strapCurve(path, options.length);
      const band = wovenBand(curve, bandWidth, unit);
      const radius = Math.min(6.6 * unit, bandWidth * .32);
      const cap = new SphereGeometry(radius, 36, 20);
      cap.scale(1, 1, .4);
      const ring = new TorusGeometry(radius * .91, radius * .12, 10, 36);
      for (const sign of [-1, 1]) {
        const strap = add('内扣织带', band, fabric, 0, height, 0);
        strap.scale.z = sign;
        for (const side of [-1, 1]) {
          const x = side * spacing, y = height - 23 * unit;
          add('铆钉底圈', ring, metal, x, y, sign * (d + .32 * unit));
          add('圆头铆钉', cap, metal, x, y, sign * (d + .52 * unit));
          const stud = add('内侧钉帽', cap, metal, x, y, sign * (d - 3.35 * unit));
          stud.scale.set(.8, .8, .37);
        }
      }
    } else {
      const spacing = Math.min(73, width * .21);
      const lift = Math.min(126, spacing * 1.58);
      const drop = Math.min(22 * unit, lift * .35);
      const radius = Math.min(3.4 * unit, spacing * .12);
      const eyelet = new TorusGeometry(radius * 1.52, radius * .32, 10, 36);
      const recess = new CircleGeometry(radius * 1.5, 32);
      const hole = new MeshStandardMaterial({ color: 0x402416, roughness: .95 });
      for (const sign of [-1, 1]) {
        for (const side of [-1, 1]) {
          const x = side * spacing, y = height - drop;
          add('绳孔', recess, hole, x, y, sign * (d + .2 * unit)).rotation.y = sign < 0 ? Math.PI : 0;
          add('金属扣眼', eyelet, metal, x, y, sign * (d + .65 * unit));
          add('内扣', eyelet, metal, x, y, sign * (d - 2 * unit));
        }
        const pt = (x, y, z) => new Vector3(x * spacing, height + y, sign * (d + z * radius));
        const handle = new CatmullRomCurve3([
          pt(-1, -drop, 0), pt(-1, -drop + radius, 2.6), pt(-.97, lift * .16, 3.2),
          pt(-.78, lift * .68, 2.3), pt(-.44, lift * .92, 1), pt(0, lift, .6),
          pt(.44, lift * .92, 1), pt(.78, lift * .68, 2.3), pt(.97, lift * .16, 3.2),
          pt(1, -drop + radius, 2.6), pt(1, -drop, 0),
        ]);
        add('圆提绳', new TubeGeometry(handle, 96, radius, 14, false), fabric);
      }
    }
    return { fabric, metal };
  }

  return { STRAP, bagUnit, defaultStrap, addHandles };
}
