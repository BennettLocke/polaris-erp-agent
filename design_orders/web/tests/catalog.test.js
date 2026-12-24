import test from 'node:test';
import assert from 'node:assert/strict';
import {BoxGeometry, Mesh, MeshStandardMaterial, Scene} from 'three';
import {GLTFExporter} from 'three/addons/exporters/GLTFExporter.js';
import {catalogModel} from '../scripts/proof-models.mjs';
import {execFileSync} from 'node:child_process';
import {mkdtempSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {digest, standardLayout} from '../scripts/design-package.mjs';

test('catalog import binds both box faces without a desktop service', async t => {
  // GLTFExporter uses FileReader to turn its own Blob into an ArrayBuffer.
  const original = globalThis.FileReader;
  t.after(() => {
    if (original) globalThis.FileReader = original;
    else delete globalThis.FileReader;
  });
  globalThis.FileReader = class {
    async readAsArrayBuffer(blob) {
      this.result = await blob.arrayBuffer();
      this.onloadend();
    }
  };
  const scene = new Scene();
  for (const [name, y] of [['顶盖', .02], ['底盖', -.02]]) {
    const mesh = new Mesh(new BoxGeometry(.22, .04, .15), new MeshStandardMaterial());
    mesh.name = name;
    mesh.position.y = y;
    scene.add(mesh);
  }
  const bytes = Buffer.from(await new GLTFExporter().parseAsync(scene, {binary:true}));
  const item = {title:'sample', assetId:1, revision:1, spuId:2, mode:'individual',
    margins:[0,0,0,0], boards:[[220,150],[220,150]], sha256:digest(bytes)};
  const model = await catalogModel(bytes,item);
  const layout = await standardLayout(bytes,model,{model:model.id,mode:item.mode,sides:['front','back']});
  assert.deepEqual(layout.faceToBoard,{front:'front',back:'back'});
  assert.deepEqual(layout.layout.surfaces.map(s=>s.binding.node),[0,1]);
  const root = mkdtempSync(join(tmpdir(),'catalog-test-'));
  t.after(() => rmSync(root,{recursive:true,force:true}));
  const path = join(root,'sample.glb');
  writeFileSync(path,bytes);
  const output = execFileSync(process.execPath,['scripts/design-template.mjs',path],{
    input:JSON.stringify(item), cwd:new URL('../',import.meta.url)
  });
  assert.deepEqual(JSON.parse(output).layout,JSON.parse(JSON.stringify(layout.layout)));
  await assert.rejects(catalogModel(bytes,{...item,boards:[]}),/画板/);
});
