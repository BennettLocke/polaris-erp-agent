const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const {
  inspectPouch,
  checkPouchFile,
  pouchSpecs,
  regions,
  detectPouchSealStyle,
  describePouchModel,
} = require('./pouch-model.ts');

function makeDoc(spec) {
  return {
    meshes: Array.from({length:7}, (_, material) => ({primitives:[{material}]})),
    nodes: [
      ...Array.from({length:6}, (_, mesh) => ({mesh})),
      ...spec.map(([regionKey, name, width_mm]) => ({
        name, mesh: 6, extras: {guideOnly: true, regionKey, width_mm, height_mm: 150},
      })),
    ],
  };
}

function makeGlbFile(doc, name) {
  const rawJson = Buffer.from(JSON.stringify(doc), 'utf8');
  const pad = (4 - (rawJson.length % 4)) % 4;
  const jsonChunk = Buffer.concat([rawJson, Buffer.alloc(pad, 0x20)]);
  const header = Buffer.alloc(20);
  header.writeUInt32LE(0x46546c67, 0);
  header.writeUInt32LE(2, 4);
  header.writeUInt32LE(20 + jsonChunk.length, 8);
  header.writeUInt32LE(jsonChunk.length, 12);
  header.writeUInt32LE(0x4e4f534a, 16);
  return new File([Buffer.concat([header, jsonChunk])], name);
}

test('pouch accepts center_seal (22.5/27.5) and side_seal (39/11) and rejects invalid specs', async () => {
  const center = makeDoc(regions);
  const centerFaces = inspectPouch(center);
  assert.deepEqual(centerFaces.map(r => r.widthMm), [55, 22.5, 27.5, 25, 25]);
  assert.equal(detectPouchSealStyle(centerFaces), 'center_seal');

  const side = makeDoc(pouchSpecs.side_seal);
  const sideFaces = inspectPouch(side);
  assert.deepEqual(sideFaces.map(r => r.widthMm), [55, 39, 11, 25, 25]);
  assert.equal(detectPouchSealStyle(sideFaces), 'side_seal');
  const checkedSide = await checkPouchFile(makeGlbFile(side, 'side-v2.glb'));
  assert.deepEqual(checkedSide.map(r => r.widthMm), [55, 39, 11, 25, 25]);

  assert.throws(() => inspectPouch({...center, nodes: center.nodes.slice(1)}));
  assert.throws(() => inspectPouch({...center, nodes: center.nodes.slice(0, -1)}));
  assert.throws(() => inspectPouch({...center, nodes: center.nodes.concat(center.nodes[6])}));

  const mixedA = makeDoc(pouchSpecs.side_seal);
  mixedA.nodes[8].extras.width_mm = 27.5;
  assert.throws(() => inspectPouch(mixedA), /背面右侧设计区域/);

  const mixedB = makeDoc(pouchSpecs.center_seal);
  mixedB.nodes[8].extras.width_mm = 11;
  assert.throws(() => inspectPouch(mixedB), /背面右侧设计区域/);

  center.nodes[6].extras.width_mm = 54;
  assert.throws(() => inspectPouch(center), /正面设计区域/);
});

test('describePouchModel dynamically renders center_seal, side_seal, and unbound specs', () => {
  const empty = describePouchModel(null);
  assert.equal(empty.sealStyle, null);
  assert.match(empty.subtitle, /中封侧风琴（22\.5 \/ 27\.5 mm）/);
  assert.match(empty.subtitle, /侧封侧风琴（39 \/ 11 mm）/);
  assert.equal(empty.rows.find(r => r.id === 'backLeft').size, '22.5 / 39 × 150');
  assert.equal(empty.rows.find(r => r.id === 'backRight').size, '27.5 / 11 × 150');

  const legacyCenter = describePouchModel({modelFamily: 'pouch'});
  assert.equal(legacyCenter.sealStyle, 'center_seal');
  assert.match(legacyCenter.subtitle, /^中封侧风琴（22\.5 \/ 27\.5 mm）/);
  assert.equal(legacyCenter.rows.find(r => r.id === 'backLeft').size, '22.5 × 150');
  assert.equal(legacyCenter.rows.find(r => r.id === 'backRight').size, '27.5 × 150');

  const sideFromRegions = describePouchModel({
    modelFamily: 'pouch',
    designRegions: inspectPouch(makeDoc(pouchSpecs.side_seal)),
  });
  assert.equal(sideFromRegions.sealStyle, 'side_seal');
  assert.match(sideFromRegions.subtitle, /^侧封侧风琴（39 \/ 11 mm）/);
  assert.equal(sideFromRegions.rows.find(r => r.id === 'backLeft').size, '39 × 150');
  assert.equal(sideFromRegions.rows.find(r => r.id === 'backRight').size, '11 × 150');
});

test('V3 custom seals retain their code and declared dimensions', () => {
  const spec = describePouchModel({modelFamily:'pouch',schemaVersion:3,sealStyle:'quad_seal',
    designRegions:[{id:'front',name:'正面',widthMm:67,heightMm:181}]});
  assert.equal(spec.sealStyle, 'quad_seal');
  assert.match(spec.subtitle, /quad_seal/);
  assert.equal(spec.rows[0].size, '67 × 181');
});

test('V5 GLB full-film dimensions', {skip:!process.env.POUCH_GLB}, async () => {
  const faces = await checkPouchFile(new File([fs.readFileSync(process.env.POUCH_GLB)], 'v5.glb'));
  assert.deepEqual(faces.map(r => r.widthMm), [55,22.5,27.5,25,25]);
  assert.ok(faces.every(r => r.heightMm === 150 && r.bleedMm === 0 && r.insetMm === 0));
});

test('Side-seal V2 GLB full-film dimensions', {skip:!process.env.POUCH_SIDE_SEAL_GLB}, async () => {
  const faces = await checkPouchFile(new File([fs.readFileSync(process.env.POUCH_SIDE_SEAL_GLB)], 'side-v2.glb'));
  assert.deepEqual(faces.map(r => r.widthMm), [55,39,11,25,25]);
  assert.equal(detectPouchSealStyle(faces), 'side_seal');
  assert.ok(faces.every(r => r.heightMm === 150 && r.bleedMm === 0 && r.insetMm === 0));
});

test('V3 uses declared UV slots and sizes even without guide meshes', async()=>{
  const areas=regions.map(([regionKey],i)=>({regionKey,width_mm:32+i,heightMm:177+i,sealMargins_mm:{top:7},materialIndex:8-i,uvChannel:0}));
  const doc={asset:{extras:{schemaVersion:3,packageType:'pouch',designAreas:areas.reverse()}}};
  const result=await checkPouchFile(makeGlbFile(doc,'v3.glb'));
  assert.deepEqual(result.map(r=>r.materialIndex),[8,7,6,5,4]);
  assert.equal(result[3].heightMm,180);
  assert.equal(result[4].sealMarginsMm.top,7);
  areas[0].materialIndex=8;
  assert.throws(()=>inspectPouch(doc));
});

test('preview follows V3 paper finish and ignores extra V2 tint targets', () => {
  const {previewSlots} = require('./pouch-model.ts');
  const slots = [0,1,2,3,4,5,7];
  const doc = {materials:Array(9),asset:{extras:{schemaVersion:3,
    paperFinish:{skuMaterials:slots, fixedMaterials:[6], liningMaterials:[8]}}}};
  assert.deepEqual(previewSlots(doc),slots);
  for (const invalid of [6,8,-1,9,1.5]) assert.throws(()=>previewSlots(doc,[...slots,invalid]));
  assert.deepEqual(previewSlots(makeDoc(pouchSpecs.center_seal),slots),slots.slice(0,6));
});
