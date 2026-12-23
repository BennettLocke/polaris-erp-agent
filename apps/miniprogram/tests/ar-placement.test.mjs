import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { test } from 'node:test';
import { AnimationClip, AnimationMixer, Box3, BoxGeometry, Euler, Group, LoopOnce, Matrix4, Mesh, NumberKeyframeTrack, Vector3 } from 'three';
import { createBoxAnimation } from '../src/package-model/three/box-animation.js';

const url = new URL('../src/package-model/three/ar-placement.js', import.meta.url);
const api = existsSync(url) ? await import(url) : {};
function helper(name) {
  assert.equal(typeof api[name], 'function', `${name} must be implemented`);
  return api[name];
}
const near = (a, b, tolerance = 1e-6) => assert.ok(Math.abs(a - b) < tolerance, `${a} != ${b}`);
const matrix = (x = 0, y = 0, z = 0) => new Matrix4().makeTranslation(x, y, z).toArray();
function fixture(millimeters = false) {
  const root = new Group(), mesh = new Mesh(new BoxGeometry(...(millimeters ? [200, 80, 160] : [.35, .072, .223])));
  root.position.set(...(millimeters ? [10, 20, 30] : [.01, .02, .03])); root.add(mesh);
  return { root, mesh };
}
const calibration = { version: 1, asset_id: 7, meters_per_unit: .001, rotation_deg: [90, 30, 15], origin_offset: [-10, 20, -30], size_mm: [200, 80, 160] };

test('calibration wraps the original animated root: local offset, XYZ rotation, meters, no geometry mutation', () => {
  const { root, mesh } = fixture(true), original = root.position.clone();
  const positions = mesh.geometry.attributes.position.array.slice();
  const placement = helper('createArPlacement')({ root, calibration });
  assert.equal(placement.object.isGroup, true); assert.equal(placement.calibrated, true);
  assert.equal(placement.object.visible, false);
  assert.equal(placement.place(matrix(1, 2, 3)), true);
  placement.object.updateMatrixWorld(true);
  const point = new Vector3(50, 40, 30);
  const expected = point.clone().add(original).add(new Vector3(...calibration.origin_offset))
    .applyEuler(new Euler(...calibration.rotation_deg.map(v => v * Math.PI / 180), 'XYZ'))
    .multiplyScalar(.001).add(new Vector3(1, 2, 3));
  const actual = mesh.localToWorld(point.clone());
  actual.toArray().forEach((v, i) => near(v, expected.getComponent(i)));
  assert.deepEqual(root.position, original); assert.equal(mesh.parent, root);
  assert.deepEqual(mesh.geometry.attributes.position.array, positions);
  assert.equal(mesh.geometry.boundingBox, null);
  const size = new Box3().setFromObject(placement.object, true).getSize(new Vector3());
  assert.ok(Array.isArray(placement.dimensionsMm));
  placement.dimensionsMm.forEach((value, i) => near(value, [size.x, size.z, size.y][i] * 1000));
  assert.equal(placement.scaleSource, 'calibration');
  assert.equal(placement.getState().scaleSource, 'calibration');
});

test('model meter bounds are bottom centered at original size, independent of parent transforms', () => {
  const { root } = fixture(), oldParent = new Group(); oldParent.scale.setScalar(10); oldParent.add(root);
  root.rotation.z = Math.PI / 2;
  const placement = helper('createArPlacement')({ root });
  assert.equal(placement.calibrated, false); placement.place(matrix());
  const bounds = new Box3().setFromObject(placement.object, true), size = bounds.getSize(new Vector3());
  near(size.x, .072); near(size.y, .35); near(size.z, .223);
  near(bounds.min.y, 0); near((bounds.min.x + bounds.max.x) / 2, 0); near((bounds.min.z + bounds.max.z) / 2, 0);
  near(root.rotation.z, Math.PI / 2);
});

test('invalid explicit calibration rejects atomically without changing model ownership or transforms', () => {
  const create = helper('createArPlacement');
  const invalid = [{}, false, 0, '', [], ...[{ version: 2 }, { meters_per_unit: 0 }, { meters_per_unit: 1001 },
    { rotation_deg: [0, NaN, 0] }, { origin_offset: [0, 0] }, { size_mm: [0, 1, 1] },
    { size_mm: [10001, 1, 1] }, { asset_id: 0 }, { asset_id: 2 ** 53 }].map(patch => ({ ...calibration, ...patch }))];
  for (const value of invalid) {
    const { root } = fixture(), parent = new Group(), before = root.position.clone(); parent.add(root);
    assert.throws(() => create({ root, calibration: value }), { stage: 'configuration', code: 'AR_MODEL_CALIBRATION_INVALID' });
    assert.equal(root.parent, parent); assert.deepEqual(root.position, before);
  }
  assert.throws(() => create({ root: new Group() }), { stage: 'configuration', code: 'AR_MODEL_SIZE_INVALID' });
});

test('finite extreme calibration angles remain valid and unsafe asset ids cannot claim calibration', () => {
  const create = helper('createArPlacement');
  const placement = create({ root: fixture(true).root, calibration: { ...calibration, rotation_deg: [Number.MAX_VALUE, 0, 0] } });
  assert.equal(placement.calibrated, true); assert.equal(placement.place(matrix()), true);
  assert.ok(placement.object.children[0].quaternion.toArray().every(Number.isFinite));
  assert.throws(() => create({ root: fixture(true).root, calibration: { ...calibration, asset_id: 2 ** 53 } }),
    { stage: 'configuration', code: 'AR_MODEL_CALIBRATION_INVALID' });
});

test('model dimensions use length/width/height X/Z/Y and metadata returns independent snapshots', () => {
  const placement = helper('createArPlacement')({ root: fixture().root });
  const expected = [350, 223, 72];
  const check = values => { assert.ok(Array.isArray(values)); values.forEach((value, i) => near(value, expected[i], .0001)); };
  assert.equal(placement.calibrated, false); assert.equal(placement.scaleSource, 'model');
  check(placement.dimensionsMm); check(placement.getState().dimensionsMm);
  assert.equal(placement.getState().scaleSource, 'model');
  placement.dimensionsMm[0] = 1; placement.getState().dimensionsMm[1] = 1;
  check(placement.dimensionsMm); check(placement.getState().dimensionsMm);
});

test('implausible model meter extents reject without guessing units and restore the original parent', () => {
  const create = helper('createArPlacement');
  for (const size of [[.009, .008, .007], [3.001, .1, .1], [.2, .00049, .1], [.2, .1, .00049],
    [.00049, .2, .1], [200, 80, 160], [.2, 0, .1]]) {
    const root = new Group(), parent = new Group(), mesh = new Mesh(new BoxGeometry(1, 1, 1));
    mesh.scale.set(...size); root.add(mesh); parent.add(root);
    assert.throws(() => create({ root }), { stage: 'configuration', code: 'AR_MODEL_SIZE_INVALID' });
    assert.equal(root.parent, parent); assert.equal(mesh.parent, root); assert.deepEqual(mesh.scale.toArray(), size);
  }
  for (const size of [[.01, .0005, .0005], [3, .1, .1]]) {
    const root = new Group(), mesh = new Mesh(new BoxGeometry(1, 1, 1)); mesh.scale.set(...size); root.add(mesh);
    assert.equal(create({ root }).scaleSource, 'model');
  }
});

test('closed model dimensions and bottom centering stay fixed while the original animation opens', () => {
  const { root, mesh } = fixture(), rotation = root.quaternion.clone(), scale = root.scale.clone();
  const positions = mesh.geometry.attributes.position.array.slice();
  const clip = new AnimationClip('root-open', 1, [new NumberKeyframeTrack('.position[y]', [0, 1], [.22, .02])]);
  const animation = createBoxAnimation(root, [clip]); animation.seek(animation.getState().duration);
  const position = root.position.clone();
  const placement = helper('createArPlacement')({ root });
  const dimensions = placement.dimensionsMm, offset = placement.object.children[0].children[0].position.clone();
  placement.place(matrix(1, 2, 3));
  near(new Box3().setFromObject(placement.object, true).min.y, 2);
  assert.deepEqual(root.position, position); assert.deepEqual(root.quaternion.toArray(), rotation.toArray()); assert.deepEqual(root.scale, scale);
  animation.open(); animation.update(.5); near(root.position.y, .12);
  assert.deepEqual(placement.dimensionsMm, dimensions); assert.deepEqual(placement.getState().dimensionsMm, dimensions);
  assert.deepEqual(placement.object.children[0].children[0].position, offset);
  placement.setScale(2); near(root.getWorldPosition(new Vector3()).y, 2.272);
  placement.resetScale(); near(root.getWorldPosition(new Vector3()).y, 2.136);
  assert.deepEqual(placement.dimensionsMm, dimensions); assert.equal(animation.getState().openness, .5);
  animation.update(.5); near(root.position.y, .22);
  animation.close(); animation.update(1); near(root.position.y, .02);
  assert.equal(animation.getState().openness, 0); assert.equal(mesh.parent, root);
  assert.deepEqual(mesh.geometry.attributes.position.array, positions);
  animation.dispose();
});

test('animation mixer keeps its original binding and relative scale is applied exactly once around the hit origin', () => {
  const { root } = fixture(true); root.name = 'animation-root';
  const mixer = new AnimationMixer(root);
  const clip = new AnimationClip('root-move', 1, [new NumberKeyframeTrack('.position[x]', [0, 1], [10, 110])]);
  const action = mixer.clipAction(clip); action.setLoop(LoopOnce, 1); action.clampWhenFinished = true; action.play(); mixer.setTime(0);
  const placement = helper('createArPlacement')({ root, calibration: { ...calibration, rotation_deg: [0, 0, 0], origin_offset: [-10, 0, 0] } });
  placement.place(matrix(1, 2, 3)); placement.setScale(2); mixer.setTime(.5);
  placement.object.updateMatrixWorld(true);
  near(root.position.x, 60); near(root.getWorldPosition(new Vector3()).x, 1.1);
  placement.resetScale(); near(root.getWorldPosition(new Vector3()).x, 1.05);
  assert.equal(mixer.getRoot(), root); mixer.stopAllAction(); mixer.uncacheRoot(root);
});

test('placement is one-shot until rePlace, faces camera on Y, and dragging preserves yaw and bounded relative scale', () => {
  const placement = helper('createArPlacement')({ root: fixture().root, calibration });
  assert.equal(placement.move(matrix()), false);
  assert.equal(placement.place(matrix(1, 2, 3), matrix(4, 8, 3)), true);
  near(placement.getState().yaw, Math.PI / 2);
  assert.equal(placement.place(matrix(9)), false);
  placement.rotate(.3); const yaw = placement.getState().yaw;
  placement.setScale(100); near(placement.getState().scale, 4);
  assert.equal(placement.move(matrix(5, 6, 7)), true);
  near(placement.object.position.x, 5); near(placement.getState().yaw, yaw);
  placement.setScale(.01); near(placement.getState().scale, .25);
  for (const value of [NaN, Infinity, -Infinity]) { placement.setScale(value); placement.rotate(value); }
  near(placement.getState().scale, .25); near(placement.getState().yaw, yaw);
  placement.resetScale(); near(placement.getState().scale, 1); near(placement.getState().yaw, yaw);
  placement.rePlace(); assert.equal(placement.getState().placed, false); assert.equal(placement.object.visible, false);
  assert.equal(placement.place(matrix()), true);
  const snapshot = placement.getState(); snapshot.scale = 42; near(placement.getState().scale, 1);
});

test('hit matrices cannot inject scale/tilt and malformed or vertical transforms never change placement', () => {
  const placement = helper('createArPlacement')({ root: fixture().root });
  for (const bad of [null, [], matrix().map(() => NaN), new Matrix4().makeScale(0, 0, 0).toArray(), new Matrix4().makeRotationX(Math.PI / 2).toArray()]) {
    assert.equal(placement.place(bad), false);
  }
  const hit = new Matrix4().makeRotationY(.7).scale(new Vector3(2, 2, 2)).setPosition(1, 2, 3).toArray();
  assert.equal(placement.place(new Float32Array(hit)), true);
  near(placement.object.scale.x, 1); near(placement.object.rotation.x, 0); near(placement.object.rotation.z, 0);
  const state = placement.getState(); assert.equal(placement.move([]), false); assert.deepEqual(placement.getState(), state);
});

test('dispose detaches without disposing shared model resources and ignores later commands', () => {
  const { root, mesh } = fixture(); let disposed = 0; mesh.geometry.addEventListener('dispose', () => disposed++);
  const placement = helper('createArPlacement')({ root }); placement.place(matrix());
  placement.dispose(); placement.dispose();
  assert.equal(disposed, 0); assert.equal(root.parent, null); assert.equal(placement.place(matrix()), false);
  placement.setScale(2); near(placement.getState().scale, 1);
});

const touch = (identifier, x, y) => ({ identifier, x, y });
function gesturesFixture(options = {}) {
  const placement = helper('createArPlacement')({ root: fixture().root });
  const hits = [], changes = []; let result = matrix();
  const gestures = helper('createArGestures')({ placement, hitTest: (x, y) => { hits.push([x, y]); return result; }, onChange: state => changes.push(state), ...options });
  const send = (type, touches, changedTouches = touches) => gestures.handle({ type, touches, changedTouches }, { width: 200, height: 100 });
  return { placement, gestures, hits, changes, send, setHit: value => { result = value; } };
}

test('single touch taps place on end only and never place again without rePlace', () => {
  const f = gesturesFixture();
  f.send('touchstart', [touch(0, 50, 25)]); assert.equal(f.hits.length, 0);
  f.send('touchend', [], [touch(0, 53, 27)]);
  assert.deepEqual(f.hits, [[.265, .27]]); assert.equal(f.placement.getState().placed, true); assert.equal(f.changes.length, 1);
  f.send('touchstart', [touch(1, 100, 50)]); f.send('touchend', [], [touch(1, 100, 50)]);
  assert.equal(f.hits.length, 1);
});

test('tap placement samples the current camera world matrix on touchend and faces the user', () => {
  let camera = new Matrix4().makeTranslation(0, 4, 10), calls = 0;
  const f = gesturesFixture({ getCameraWorldMatrix: () => { calls++; return camera; } });
  f.setHit(matrix(1, 2, 3));
  f.send('touchstart', [touch(0, 50, 25)]); assert.equal(calls, 0);
  camera = new Matrix4().makeTranslation(8, 6, 3);
  f.send('touchend', [], [touch(0, 50, 25)]);
  near(f.placement.getState().yaw, Math.PI / 2); assert.equal(calls, 1);
  f.send('touchstart', [touch(0, 50, 25)]); f.send('touchmove', [touch(0, 80, 25)]);
  near(f.placement.getState().yaw, Math.PI * .8); assert.equal(calls, 1);
  assert.deepEqual(f.placement.object.position.toArray(),[1,2,3]);
});

test('eight-pixel movement is not a tap; one finger rotates without a hit', () => {
  const f = gesturesFixture();
  f.send('touchstart', [touch(0, 50, 25)]); f.send('touchmove', [touch(0, 58, 25)]); f.send('touchend', [], [touch(0, 50, 25)]);
  assert.equal(f.placement.getState().placed, false); assert.equal(f.hits.length, 0);
  f.placement.place(matrix()); f.send('touchstart', [touch(0, 10, 10)]);
  f.setHit(null); f.send('touchmove', [touch(0, 30, 10)]); assert.equal(f.changes.length, 1);
  f.send('touchmove', [touch(0, 30, 30)]);
  near(f.placement.getState().yaw, .2*Math.PI); assert.equal(f.hits.length,0);
});

test('two fingers move relative to the original placement without scaling, twisting or jumping to a new plane', () => {
  const f = gesturesFixture({hitTest:(x,y)=>matrix(x,y>.6 ? .5 : 0,y)});
  f.placement.place(matrix(2,0,3));
  f.send('touchstart',[touch(1,50,30),touch(2,100,30)]);
  f.send('touchmove',[touch(2,120,40),touch(1,70,40)]);
  near(f.placement.object.position.x,2.1); near(f.placement.object.position.z,3.1);
  f.send('touchmove',[touch(2,120,70),touch(1,70,70)]);
  f.send('touchmove',[touch(2,120,90),touch(1,70,90)]);
  near(f.placement.object.position.z,3.1);
  near(f.placement.getState().yaw,0); near(f.placement.getState().scale,1);
});

test('pinch and twist track identifiers across reordered arrays, clamp, and suppress post-pinch tap', () => {
  const f = gesturesFixture(); f.placement.place(matrix());
  f.send('touchstart', [touch(0, 0, 0)]);
  f.send('touchstart', [touch(0, 0, 0), touch(9, 20, 0)], [touch(9, 20, 0)]);
  f.send('touchmove', [touch(9, 0, 40), touch(0, 0, 0)]);
  near(f.placement.getState().scale, 2); near(f.placement.getState().yaw, Math.PI / 2);
  f.send('touchmove', [touch(0, 0, 0), touch(9, 0, 200)]); near(f.placement.getState().scale, 4);
  f.send('touchend', [touch(0, 0, 0)], [touch(9, 0, 200)]); f.send('touchend', [], [touch(0, 0, 0)]);
  assert.equal(f.hits.length, 0);
});

test('cancel/reset clear pending taps and unplaced multitouch never places', () => {
  const f = gesturesFixture();
  f.send('touchstart', [touch(0, 10, 10)]); f.send('touchcancel', []); f.send('touchend', [], [touch(0, 10, 10)]);
  f.send('touchstart', [touch(0, 10, 10)]); f.gestures.reset(); f.send('touchend', [], [touch(0, 10, 10)]);
  f.send('touchstart', [touch(0, 10, 10), touch(1, 30, 10)]); f.send('touchend', [], [touch(0, 10, 10), touch(1, 30, 10)]);
  assert.equal(f.hits.length, 0); assert.equal(f.placement.getState().placed, false);
});

test('twist unwraps across the angle seam and replacing a finger rebases without a jump', () => {
  const f = gesturesFixture(); f.placement.place(matrix());
  const at = degrees => touch(1, 100 * Math.cos(degrees * Math.PI / 180), 100 * Math.sin(degrees * Math.PI / 180));
  f.send('touchstart', [touch(0, 0, 0), at(179)]);
  f.send('touchmove', [at(-179), touch(0, 0, 0)]); near(f.placement.getState().yaw, 2 * Math.PI / 180);
  const before = f.placement.getState();
  f.send('touchstart', [touch(0, 0, 0), touch(2, 1, 1)]); assert.deepEqual(f.placement.getState(), before);
  f.send('touchcancel', []);
});

test('invalid dimensions/coordinates are ignored and native client coordinates are accepted', () => {
  const f = gesturesFixture();
  f.gestures.handle({ type: 'touchstart', touches: [touch(0, 1, 1)] }, { width: 0, height: 100 });
  f.send('touchend', [], [touch(0, 1, 1)]); assert.equal(f.hits.length, 0);
  const point = { identifier: 0, clientX: 100, clientY: 50 };
  f.send('touchstart', [point]); f.send('touchend', [], [point]); assert.deepEqual(f.hits, [[.5, .5]]);
});
