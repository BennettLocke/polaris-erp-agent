import test from 'node:test';
import assert from 'node:assert/strict';
import * as T from 'three';
import { createRig } from '../src/rig.js';
import { readFileSync } from 'node:fs';

test('archive uses the frozen key and keeps pre-shadow profiles unlit by shadow maps', () => {
  const { settings } = JSON.parse(readFileSync(new URL('../../../src/services/business/model_render_default.json', import.meta.url)));
  const scene = new T.Scene(), ground = new T.Mesh(new T.PlaneGeometry(), new T.ShadowMaterial());
  scene.background = new T.Color();
  const renderer = {shadowMap:{}};
  const rig = createRig(scene, renderer, ground);
  rig.apply(settings);
  rig.fit(new T.Box3(new T.Vector3(-2,-1,-1), new T.Vector3(2,1,1)));
  const key = scene.children.find(x=>x.isSpotLight);
  assert.ok(ground.visible && key.castShadow && ground.position.y < -1);
  assert.equal(renderer.shadowMap.type, T.PCFShadowMap);
  assert.equal(key.shadow.radius, settings.shadows.radius);
  assert.equal(key.shadow.mapSize.x, settings.shadows.mapSize);
  delete settings.shadows;
  rig.apply(settings);
  assert.ok(!key.castShadow && !ground.visible && !renderer.shadowMap.enabled);
  rig.dispose();
});
