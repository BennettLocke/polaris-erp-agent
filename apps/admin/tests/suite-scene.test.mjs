import test from 'node:test';
import assert from 'node:assert/strict';
import * as T from 'three';
import { bagArtwork, DEFAULT_VIEW } from '../suite-art.js';
import { createSuiteBag, fitSuiteCamera } from '../suite-scene.js';

test('the first view looks down at the closed lid, keeping the original azimuth', () => {
  const [x, y, z] = DEFAULT_VIEW;
  const pitch = T.MathUtils.radToDeg(Math.atan2(y, Math.hypot(x, z)));
  assert.ok(pitch >= 48 && pitch <= 55);
  assert.equal(x / z, .58);
});

test('combo requires nonempty bag artwork, reuses a single face and respects distinct backs', () => {
  assert.equal(bagArtwork({face_urls:{front:'logo',bagFront:'',bagBack:'  '}}), null);
  const face_urls = {bagFront:'a',bagBack:'b'};
  assert.deepEqual(bagArtwork({face_urls}), ['a', 'a']);
  assert.deepEqual(bagArtwork({face_urls,bag_diff_sides:true}), ['a','b']);
  assert.deepEqual(bagArtwork({face_urls:{bagBack:'b'}}), ['b','b']);
});

test('switching combo fits the handles on mobile, clears the lid sweep and restores box framing', () => {
  const closed = new T.Box3(new T.Vector3(-.14, -.023, -.1025), new T.Vector3(.14, .023, .1025));
  const sweep = closed.clone().expandByPoint(new T.Vector3(-.22, .29, -.23));
  const front = new T.Texture(), back = new T.Texture();
  const bag = createSuiteBag({}, {bounds: closed, size:{length:280,width:205,height:46}}, sweep, [front,back]);
  assert.equal(bag.visible, false);
  assert.equal(bag.getObjectByName('正面设计区域').material.map, front);
  assert.equal(bag.getObjectByName('背面设计区域').material.map, back);
  assert.equal(front.channel, 1);
  assert.equal(front.wrapS, T.ClampToEdgeWrapping);
  const bounds = new T.Box3().setFromObject(bag, true);
  assert.ok(!bounds.intersectsBox(sweep));
  assert.ok(Math.abs(bounds.min.y - closed.min.y) < .00001);
  assert.ok(bounds.max.y > .3);
  const camera = new T.PerspectiveCamera(34, 370 / 580);
  const target = new T.Vector3();
  const fit = (dir, box = closed) => {
    fitSuiteCamera(camera, target, dir, box, bag.visible ? bounds : null);
    camera.updateMatrixWorld();
    for (const b of bag.visible ? [box,bounds] : [box]) {
      for (const x of [b.min.x,b.max.x]) for (const y of [b.min.y,b.max.y]) for (const z of [b.min.z,b.max.z]) {
        const p = new T.Vector3(x,y,z).project(camera);
        assert.ok(Math.max(Math.abs(p.x),Math.abs(p.y),Math.abs(p.z)) < 1);
      }
    }
  };
  fit(DEFAULT_VIEW);
  const solo = camera.position.clone();
  bag.visible = true;
  for (const dir of [DEFAULT_VIEW,[1,0,0],[0,0,-1],[0,0,1]]) {
    fit(dir);
    assert.ok(target.y > 0);
    fit(dir,sweep);
  }
  bag.visible = false;
  fit(DEFAULT_VIEW);
  assert.ok(solo.distanceTo(camera.position) < 1e-6);
});
