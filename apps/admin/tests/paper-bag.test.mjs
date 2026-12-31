import test from 'node:test';
import assert from 'node:assert/strict';
import * as T from 'three';
import { bagDimensions, createPaperBag, defaultStrap, measureClosedBox } from '../src/components/business/products/carry-bag/paper-bag.js';

const dimensions = { width: 295, height: 235, depth: 56 };
test('paper retains millimetre distances along all three edges of every folded triangle', () => {
  const { group } = createPaperBag(dimensions);
  for (const mesh of group.children) {
    if (!/侧褶|袋口|袋底|设计区域|包边/.test(mesh.name)) continue;
    const { attributes: { position, uv }, index } = mesh.geometry;
    const id = i => index ? index.getX(i) : i;
    for (let i = 0; i < (index?.count ?? position.count); i += 3) {
      for (let j = 0; j < 3; j++) {
        const a = id(i + j), b = id(i + (j + 1) % 3);
        const length = (Vector, attr) => new Vector().fromBufferAttribute(attr, a)
          .distanceTo(new Vector().fromBufferAttribute(attr, b));
        assert.ok(Math.abs(length(T.Vector3, position) - 42 * length(T.Vector2, uv)) < .0001, mesh.name);
      }
    }
  }
});

test('cover samplers repeat independently of the original and of normalized artwork UVs', () => {
  const cover = new T.MeshStandardMaterial();
  const keys = ['map', 'normalMap', 'roughnessMap', 'bumpMap'];
  for (const k of keys) cover[k] = new T.Texture();
  const { group, fold } = createPaperBag(dimensions, undefined, { source: { cover } });
  for (const key of keys) {
    assert.notEqual(fold[key], cover[key]);
    assert.equal(cover[key].wrapT, T.ClampToEdgeWrapping);
    assert.equal(fold[key].wrapS, T.RepeatWrapping);
    assert.equal(fold[key].wrapT, T.RepeatWrapping);
  }
  const { uv1 } = group.getObjectByName('正面设计区域').geometry.attributes;
  assert.equal(Math.min(...uv1.array), 0);
  assert.equal(Math.max(...uv1.array), 1);
});

test('unprinted edges join both recessed panels to the vertical gusset without gaps', () => {
  const {group, fold} = createPaperBag(dimensions);
  group.updateMatrixWorld();
  const vertices = mesh => Array.from({length:mesh.geometry.attributes.position.count}, (_, i) =>
    new T.Vector3().fromBufferAttribute(mesh.geometry.attributes.position, i).applyMatrix4(mesh.matrixWorld));
  const edges = group.children.filter(m => m.name === '包边');
  assert.equal(edges.length, 4);
  const seam = edges.flatMap(vertices);
  for (const panel of group.children.filter(m => m.name.includes('设计区域'))) {
    for (const p of vertices(panel)) {
      assert.ok(Math.abs(p.x) < dimensions.width / 2);
      assert.ok(seam.some(v => v.distanceTo(p) < .0001));
    }
  }
  for (const edge of edges) {
    assert.equal(edge.material, fold);
    const outer = vertices(edge).filter(p => Math.abs(p.x) === dimensions.width / 2);
    assert.ok(outer.length && outer.every(p => Math.abs(Math.abs(p.z) - dimensions.depth / 2) < .0001));
  }
});

test('inherited rectangular grain preserves texel area and removes the lid UV stretch', () => {
  const map = new T.Texture({ width: 512, height: 256 });
  map.repeat.set(2, 3);
  map.channel = 1;
  const cover = new T.MeshStandardMaterial({ map });
  const basis = { uv1: { right: new T.Vector2(.002, 0), up: new T.Vector2(0, .01) } };
  const { fold } = createPaperBag(dimensions, undefined, {source:{cover,basis}});
  const x = fold.map.repeat.x * 512 / 42, y = fold.map.repeat.y * 256 / 42;
  assert.ok(Math.abs(x - y) < 1e-8);
  assert.ok(Math.abs(x*y - .002*.01*512*256*6) < 1e-8);
  assert.equal(fold.map.channel, 0);
  assert.equal(map.channel, 1);
  assert.deepEqual(map.repeat.toArray(), [2,3]);
});

test('admin measures the closed lid without exposing the mesh and sizes the strap automatically', () => {
  const lid = new T.Mesh(new T.BoxGeometry(.28, .046, .205), new T.MeshStandardMaterial());
  const closed = measureClosedBox(lid);
  assert.deepEqual(closed.size, { length: 280, width: 205, height: 46 });
  assert.equal(closed.cover, lid.material);
  assert.ok(!('lid' in closed));
  assert.deepEqual(bagDimensions(closed.size), dimensions);
  const strap = defaultStrap(dimensions);
  assert.equal(strap.width, 20);
  assert.notEqual(strap.length, 450);
  const band = options => createPaperBag(dimensions, undefined, options).group
    .getObjectByName('内扣织带').geometry.attributes.position.array;
  assert.deepEqual(band(), band({ strap }));
  assert.notDeepEqual(band(), band({ strap: { length: 450 } }));
});
