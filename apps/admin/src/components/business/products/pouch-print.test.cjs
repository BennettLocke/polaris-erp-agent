const {test} = require("node:test");
const assert = require("node:assert/strict");
const ts = require("typescript");
const source = require("node:fs").readFileSync(require("node:path").join(__dirname, "pouch-print.ts"), "utf8");
const code = ts.transpileModule(source, {compilerOptions:{module:ts.ModuleKind.CommonJS}}).outputText;
const helpers = {};
require("node:vm").runInNewContext(code, {exports:helpers});

test("print mode switches palettes without mixing stock and factory colors", () => {
  const config = {small_machine:{colors:["red"]}, factory_print:{colors:["blue"]}};
  assert.deepEqual(helpers.palette(config,"small_machine"), ["red"]);
  assert.deepEqual(helpers.palette(config,"factory_print"), ["blue"]);
});

test("tier insertion closes the last range and preserves the other channel", () => {
  const config = {small_machine:{tiers:[{min_qty:500,max_qty:null}]},factory_print:{min_qty:3000,tiers:[]}};
  helpers.addTier(config,"factory_print");
  assert.equal(helpers.range(config.factory_print.tiers[0]), "3000 及以上");
  assert.equal(config.factory_print.tiers[0].plate_fee, 0);
  assert.equal(config.small_machine.tiers[0].max_qty, null);
  helpers.addTier(config,"small_machine");
  assert.equal(helpers.range(config.small_machine.tiers[0]), "500 – 1499");
  assert.equal(config.small_machine.tiers[1].min_qty, 1500);
  assert.equal(config.small_machine.tiers[1].double_side_price, 0);
});
test('back seam mirrors on the two rear UV panels',()=>{
  const face={widthMm:32,heightMm:178,sealMarginsMm:{backSeam:4,top:9,bottom:9,left:2,right:3}};
  assert.deepEqual({...helpers.safeWindow({...face,id:"backLeft"})},{x:2,y:9,width:23,height:160});
  assert.deepEqual({...helpers.safeWindow({...face,id:"backRight"})},{x:6,y:9,width:23,height:160});
});
