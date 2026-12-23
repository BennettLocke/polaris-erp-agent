import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { createBoxAnimation } from '../src/box-animation.js';

function setup() {
  const root = new THREE.Group();
  const hinge = new THREE.Object3D(); hinge.name = 'Hinge';
  const cover = new THREE.Object3D(); cover.name = 'Cover';
  root.add(hinge, cover);
  const clips = [
    new THREE.AnimationClip('hinge', 1.25, [new THREE.NumberKeyframeTrack('Hinge.position[x]', [0, 1.25], [10, 0])]),
    new THREE.AnimationClip('cover', 2.5, [new THREE.NumberKeyframeTrack('Cover.position[y]', [0, 2.5], [20, 0])]),
  ];
  return { root, hinge, cover, animation: createBoxAnimation(root, clips) };
}

test('starts at the final closed pose, with all component clips applied', () => {
  const { hinge, cover, animation } = setup();
  assert.equal(animation.getState().pose, 'closed');
  assert.equal(animation.getState().time, 2.5);
  assert.equal(animation.getState().clipCount, 2);
  assert.equal(hinge.position.x, 0);
  assert.equal(cover.position.y, 0);
});

test('reverse opening and forward closing preserve the original shared timeline', () => {
  const { hinge, cover, animation } = setup();
  animation.toggle(); animation.update(1);
  assert.equal(animation.getState().time, 1.5);
  assert.equal(hinge.position.x, 0, 'short clips hold their final pose, rather than stretching to 2.5 seconds');
  assert.ok(Math.abs(cover.position.y - 8) < 1e-5);
  animation.update(10);
  assert.equal(animation.getState().pose, 'open');
  assert.equal(hinge.position.x, 10);
  assert.equal(cover.position.y, 20);
  animation.toggle(); animation.update(10);
  assert.equal(animation.getState().pose, 'closed');
  assert.equal(hinge.position.x, 0);
  assert.equal(cover.position.y, 0);
});

test('toggling in mid-motion reverses smoothly without a jump or duplicate action', () => {
  const { animation } = setup();
  animation.toggle(); animation.update(.6);
  const time = animation.getState().time;
  animation.toggle();
  assert.equal(animation.getState().time, time);
  animation.update(.2);
  assert.ok(Math.abs(animation.getState().time - (time + .2)) < 1e-6);
});

test('scrubbing pauses playback, clamps endpoints, and remains usable after repeated toggles', () => {
  const { animation } = setup();
  animation.toggle(); animation.seek(.5); animation.update(.3);
  assert.equal(animation.getState().time, .5);
  assert.equal(animation.getState().moving, false);
  animation.seek(-10); assert.equal(animation.getState().pose, 'open');
  animation.seek(99); assert.equal(animation.getState().pose, 'closed');
  for (let index = 0; index < 10; index++) { animation.toggle(); animation.update(3); }
  assert.equal(animation.getState().pose, 'closed');
});

test('sampling animation bounds can restore the closed pose without changing playback', () => {
  const { animation, cover } = setup();
  animation.sample(0); assert.equal(cover.position.y, 20);
  animation.sample(2.5); assert.equal(cover.position.y, 0);
  assert.equal(animation.getState().moving, false);
});

test('models without animation have no fake open-close behavior and disposal stops updates', () => {
  assert.equal(createBoxAnimation(new THREE.Group(), []), null);
  const { animation, cover } = setup();
  animation.dispose(); animation.toggle(); animation.update(1);
  assert.equal(cover.position.y, 0);
});
