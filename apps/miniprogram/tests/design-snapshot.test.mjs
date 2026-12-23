import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as T from 'three';
import { proofFaces } from '../src/package-model/three/proof/faces.js';
import { applyProof } from '../src/package-model/three/proof/plate.js';
import { createProofPresets } from '../src/package-model/three/proof/presets.js';

function panel() {
  const mesh = new T.Mesh(new T.PlaneGeometry(.35,.223).rotateX(-Math.PI/2), new T.MeshStandardMaterial());
  mesh.name = 'renamed';
  const parser = { associations: new Map([[mesh, { nodes: 3, meshes: 4, primitives: 0 }]]) };
  const binding = { node:3, mesh:4, primitive:0, nodeName:'not the mesh name', units:'m', space:'mesh-local',
    center:[0,0,0], normal:[0,1,0], right:[-1,0,0], up:[0,0,1] };
  const surfaces = [{ id:'front', board:[350,223], binding }];
  return { mesh, parser, binding, surfaces };
}

test('snapshot resolves only matching primitive and frame, independent of display names', () => {
  const { mesh, parser, binding, surfaces } = panel();
  assert.equal(proofFaces(mesh, parser, surfaces).front.part, mesh);
  for (const override of [{node:2},{mesh:3},{primitive:1},{right:[1,0,0]},{center:[.01,0,0]},{units:'mm'}]) {
    assert.throws(() => proofFaces(mesh, parser, [{ ...surfaces[0], binding:{...binding,...override} }]));
  }
});

test('snapshot samples straight channels, preserves zero finish, and rejects a truncated plate', async () => {
  const { mesh, parser, surfaces } = panel();
  const faces = proofFaces(mesh, parser, surfaces);
  const proof = { surfaces, faces:{front:'A'}, board:[350,223],
    finish:{ uvHeightMm:0, uvGlossPct:0, grainContrast:0 },
    plates:{ A:{art:'ink', mask:'data', multiply:null, width:1, height:1} } };
  const calls = [];
  let bytes = new Uint8Array(3);
  const api = { getFileSystemManager: () => ({ readFile({filePath, success}) {
    calls.push(filePath);
    success({data:bytes.buffer});
  } }) };
  await assert.rejects(applyProof(faces, proof, [], {}, api), /分版数据/);
  bytes = new Uint8Array([45,128,250,72]);
  calls.length = 0;
  await applyProof(faces, proof, [], {}, api);
  assert.deepEqual(calls, ['proof-plates/ink.rgba', 'proof-plates/data.rgba']);
  const [mat] = mesh.material;
  const shader = { uniforms:{}, fragmentShader:'', vertexShader:'' };
  mat.onBeforeCompile(shader);
  const u = shader.uniforms;
  assert.deepEqual([u.sjGloss.value, u.sjStrength.value.y, u.sjContrast.value], [0,0,0]);
  assert.equal(u.sjMultiply.value, null);
  assert.equal(u.sjMasks.value.colorSpace, T.NoColorSpace);
  assert.deepEqual(u.sjMasks.value.image.data, bytes);
  assert.equal(mat.map.colorSpace, T.SRGBColorSpace);
  assert.equal(mat.map.channel, 1);
  assert.equal(mat.map.flipY, true);
  const uv = mesh.geometry.attributes.uv1;
  assert.equal(uv.getX(0), 1);
  assert.ok(Math.abs(uv.getY(0)) < 1e-6);
});

test('back preset turns the frozen model upright; interrupted orbit, reset and open cannot leave it inverted', () => {
  const controls = new T.EventDispatcher();
  let angle = 0, state = { yaw:0, pitch:0, zoom:1 };
  const presets = createProofPresets({ controls, front:180, getState:()=>state, restore:s=>state=s,
    fitZoom:()=>1, flipModel:a=>angle=a });
  presets.select('back');
  presets.update(.7);
  assert.equal(angle, Math.PI);
  assert.ok(state.pitch > 0);
  controls.dispatchEvent({ type:'start' });
  assert.ok(presets.flipped);
  presets.select('inside');
  presets.update(.7);
  assert.equal(angle, 0);
  presets.select('back');
  presets.update(.25);
  assert.ok(angle > 0 && angle < Math.PI);
  presets.reset();
  assert.equal(angle, 0);
});
