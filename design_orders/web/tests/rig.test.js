import test from 'node:test';
import assert from 'node:assert/strict';
import * as T from 'three';
import { createRig } from '../src/rig.js';
import { readFileSync } from 'node:fs';

test('archive respects frozen lamps without enabling projected shadows', () => {
  const { settings } = JSON.parse(readFileSync(new URL('../../../src/services/business/model_render_default.json', import.meta.url)));
  const scene = new T.Scene(), renderer = {};
  scene.background = new T.Color();
  const rig = createRig(scene, renderer);
  for (const shadows of [undefined, { ...settings.shadows, enabled: true }]) {
    rig.apply({ ...settings, shadows, exposure: .91 });
    assert.equal(renderer.toneMappingExposure, .91);
    assert.equal(scene.children.filter(x => x.isSpotLight).length, 1);
    assert.ok(scene.children.every(x => !x.castShadow));
  }
  rig.dispose();
});
