import test from 'node:test';
import assert from 'node:assert/strict';
import { Group, Mesh, BoxGeometry, MeshPhysicalMaterial, MeshStandardMaterial, MeshNormalMaterial, Texture, Color } from 'three';

const colors = await import('../src/material-colors.js').catch((error) => {
  if (error.code === 'ERR_MODULE_NOT_FOUND') return null;
  throw error;
});

test('material colors have an independent preview controller', () => {
  assert.equal(typeof colors?.createMaterialColors, 'function', 'material color controls are not implemented');
});

function fixture() {
  assert.ok(colors, 'material colors must exist');
  const root = new Group();
  const shell = new MeshPhysicalMaterial({ color: '#ffffff', roughness: .72, metalness: .1, clearcoat: .4 });
  shell.name = '外壳';
  shell.map = new Texture();
  shell.normalMap = new Texture();
  shell.roughnessMap = new Texture();
  shell.normalScale.set(1.5, 1.5);
  const lining = new MeshStandardMaterial({ color: '#c09863' });
  lining.name = '内衬';
  root.add(new Mesh(new BoxGeometry(), shell), new Mesh(new BoxGeometry(), shell), new Mesh(new BoxGeometry(), [shell, lining]));
  return { root, shell, lining, controller: colors.createMaterialColors(root) };
}

test('deduplicates shared materials while preserving stable names and usage counts', () => {
  const { controller } = fixture();
  const entries = controller.list();
  assert.equal(entries.length, 2);
  assert.deepEqual(entries.map((entry) => [entry.name, entry.meshCount]), [['外壳', 3], ['内衬', 1]]);
  assert.notEqual(entries[0].id, entries[1].id);
  assert.equal(entries[0].color, '#ffffff');
  assert.equal(entries[0].hasColorMap, true);
  assert.equal(entries[0].modified, false);
});

test('changes only the selected material in sRGB and keeps every texture and physical property', () => {
  const { shell, lining, controller } = fixture();
  const before = { map: shell.map, normalMap: shell.normalMap, roughnessMap: shell.roughnessMap, roughness: shell.roughness, metalness: shell.metalness, clearcoat: shell.clearcoat, normalScale: shell.normalScale.clone() };
  assert.equal(controller.set(controller.list()[0].id, '#2B67C8'), true);
  assert.equal(shell.color.getHexString(), '2b67c8');
  assert.equal(controller.list()[0].color, '#2b67c8');
  assert.equal(controller.list()[0].modified, true);
  assert.equal(lining.color.getHexString(), 'c09863');
  for (const [key, value] of Object.entries(before)) {
    if (key === 'normalScale') assert.ok(shell[key].equals(value));
    else assert.equal(shell[key], value, key);
  }
});

test('supports all-material colors and restores the exact original linear colors individually or together', () => {
  const { controller, shell, lining } = fixture();
  const shellOriginal = new Color().setRGB(.134567891, .202345678, .309876543);
  shell.color.copy(shellOriginal);
  const fresh = colors.createMaterialColors(fixtureRoot(shell, lining));
  const liningOriginal = lining.color.clone();
  fresh.set('all', '#111111');
  assert.equal(shell.color.getHexString(), '111111');
  assert.equal(lining.color.getHexString(), '111111');
  assert.ok(fresh.list().every((entry) => entry.modified));
  assert.equal(fresh.reset(fresh.list()[0].id), true);
  assert.ok(shell.color.equals(shellOriginal), 'no hex rounding on restoration');
  assert.equal(lining.color.getHexString(), '111111');
  fresh.reset('all');
  assert.ok(lining.color.equals(liningOriginal));
  assert.ok(fresh.list().every((entry) => !entry.modified));
  assert.ok(controller.list().length > 0);
});

function fixtureRoot(...materials) {
  const root = new Group();
  root.add(new Mesh(new BoxGeometry(), materials));
  return root;
}

test('invalid colors, missing targets and unsupported materials leave the model untouched', () => {
  const { controller, shell } = fixture();
  const original = shell.color.clone();
  for (const value of ['red', '#12', '#1234567', '', null, {}, 'url(x)']) assert.equal(controller.set(controller.list()[0].id, value), false);
  assert.equal(controller.set('missing', '#123456'), false);
  assert.equal(controller.reset('missing'), false);
  assert.ok(shell.color.equals(original));
  const unsupported = colors.createMaterialColors(fixtureRoot(new MeshNormalMaterial()));
  assert.deepEqual(unsupported.list(), []);
  assert.equal(unsupported.set('all', '#123456'), false);
});

test('replacing models creates isolated color state and safely labels unnamed or duplicate materials', () => {
  const first = fixture();
  first.controller.set('all', '#ff0000');
  const materials = [new MeshStandardMaterial(), new MeshStandardMaterial(), new MeshStandardMaterial()];
  materials[1].name = materials[2].name = '同名';
  const second = colors.createMaterialColors(fixtureRoot(...materials));
  const entries = second.list();
  assert.equal(entries.length, 3);
  assert.ok(entries[0].name.length > 0);
  assert.notEqual(entries[1].name, entries[2].name);
  assert.ok(entries.every((entry) => entry.color === '#ffffff' && !entry.modified));
  const snapshot = second.list();
  snapshot[0].color = '#ff00ff';
  assert.equal(second.list()[0].color, '#ffffff', 'UI snapshots cannot mutate material state');
});
