const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const {inspectPouch, checkPouchFile, regions} = require('./pouch-model.ts');

test('pouch rejects missing, duplicate and wrong-sized regions and non-film slots', () => {
  const doc = {
    meshes: Array.from({length:7}, (_, material) => ({primitives:[{material}]})),
    nodes: [...Array.from({length:6}, (_,mesh) => ({mesh})),
      ...regions.map(([regionKey,name,width_mm]) => ({name,mesh:6,extras:{guideOnly:true,regionKey,width_mm,height_mm:150}}))]
  };
  assert.equal(inspectPouch(doc).length,5);
  assert.throws(() => inspectPouch({...doc,nodes:doc.nodes.slice(1)}));
  assert.throws(() => inspectPouch({...doc,nodes:doc.nodes.slice(0,-1)}));
  assert.throws(() => inspectPouch({...doc,nodes:doc.nodes.concat(doc.nodes[6])}));
  doc.nodes[6].extras.width_mm = 54;
  assert.throws(() => inspectPouch(doc));
});

test('V5 GLB full-film dimensions', {skip:!process.env.POUCH_GLB}, async () => {
  const faces = await checkPouchFile(new File([fs.readFileSync(process.env.POUCH_GLB)], 'v5.glb'));
  assert.deepEqual(faces.map(r => r.widthMm), [55,22.5,27.5,25,25]);
  assert.ok(faces.every(r => r.heightMm === 150 && r.bleedMm === 0 && r.insetMm === 0));
});
