import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Box3, MathUtils, PerspectiveCamera, Vector3 } from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { createViewController } from '../src/package-model/three/box-scene.js';

function fixture(t, mode = 'proof') {
  const camera = new PerspectiveCamera(40, .6);
  const controls = new OrbitControls(camera, {
    style: {}, addEventListener() {}, removeEventListener() {},
    getRootNode() { return this.ownerDocument; },
    ownerDocument: { addEventListener() {}, removeEventListener() {} },
  });
  t.after(() => controls.dispose());
  const bounds = new Box3(new Vector3(-2,-1,-2), new Vector3(2,1,2));
  const closedFrame = { center: new Vector3(.6,-.6,.2),
    bounds: new Box3(new Vector3(-1.4,-.2,-1), new Vector3(1.4,.2,1)) };
  const view = createViewController({ camera, controls, radius: 3, bounds, mode,
    closedFrame: mode === 'proof' ? closedFrame : null,
    initialView: { front: 180, yaw: -25, pitch: 26 } });
  return { view, controls, closedFrame };
}

const near = (actual, expected) => assert.ok(Math.abs(actual - expected) < 1e-7, actual + ' != ' + expected);

test('only proof scenes have print views; product rotation and reset are unchanged', t => {
  for (const mode of ['viewer', 'preview']) {
    const { view, controls } = fixture(t, mode);
    assert.equal(view.presets, null);
    assert.equal(controls.autoRotate, true);
    assert.equal('preset' in view.getState(), false);
    view.reset();
    near(view.getState().pitch, MathUtils.degToRad(26));
  }
});

test('lid, bottom and inside recenter after longer box animation, orientation change and pause', t => {
  const { view, controls, closedFrame } = fixture(t);
  const actions = [];
  const animation = { open: () => actions.push('open'), close: () => actions.push('close') };
  for (const [id, pitch, open] of [['inside',57,1],['back',-70,0],['inside',57,1],['front',62,0]]) {
    const before = view.getState();
    view.presets.select(id, animation);
    view.update(.2);
    assert.notEqual(view.getState().pitch, before.pitch);
    const paused = view.getState();
    view.setActive(false);
    view.update(1);
    near(view.getState().pitch, paused.pitch);
    view.setActive(true);
    view.update(.5);
    view.frameProof(.25);
    view.frameProof(open);
    view.resize(open ? 1.8 : .6);
    near(view.getState().pitch, MathUtils.degToRad(pitch));
    near(controls.target.distanceTo(open ? new Vector3() : closedFrame.center), 0);
    assert.equal(view.getState().preset, id);
  }
  assert.deepEqual(actions, ['open','close','open','close']);
});

test('presets take the short route, supersede from current pose and yield to touch and reset', t => {
  const { view, controls } = fixture(t);
  const fail = () => assert.fail('orbit alone must not change the lid');
  const animation = { open: fail, close: fail };
  view.presets.select('right', animation);
  view.update(.325);
  assert.ok(Math.cos(view.getState().yaw) < -.99);
  const state = view.getState();
  view.presets.select('left', animation);
  view.update(0);
  near(view.getState().yaw, state.yaw);
  view.update(.7);
  near(view.getState().yaw, MathUtils.degToRad(144));
  view.presets.select('top', animation);
  view.update(.15);
  controls.dispatchEvent({ type: 'start' });
  const interrupted = view.getState();
  view.update(1);
  near(view.getState().pitch, interrupted.pitch);
  assert.equal(view.getState().preset, '');
  view.presets.select('top', animation);
  view.reset();
  view.update(1);
  near(view.getState().pitch, MathUtils.degToRad(48));
  assert.equal(view.getState().preset, '');
});
