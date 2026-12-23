const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { before, test } = require("node:test");
const vm = require("node:vm");
const ts = require("typescript");
const studio = {};
let THREE, box;
before(async () => {
  THREE = await import("three");
  const filename = path.join(__dirname, "studio-render.ts");
  const source = ts.transpileModule(fs.readFileSync(filename, "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 }
  }).outputText;
  vm.runInNewContext(source, { exports: studio, require: id => id === "three" ? THREE : {} }, { filename });
  box = new THREE.Box3(new THREE.Vector3(-2, -1, -2), new THREE.Vector3(2, 1, 2));
});

const close = (a, b) => assert.ok(Math.abs(a - b) < 1e-10, a + " != " + b);

test("depth increases without changing framing or recalculating the same projection", () => {
  const fit = studio.frameBounds(box, 1.2, .5);
  const camera = new THREE.PerspectiveCamera(40, 1.2, fit.near, fit.far);
  camera.position.z = fit.distance;
  const point = new THREE.Vector3(1, .5, 1);
  camera.updateMatrixWorld();
  const initial = point.clone().project(camera);
  const update = studio.createDepthUpdater();
  update(camera, box);
  close(camera.near, fit.near * 25);
  assert.equal(camera.far, fit.far);
  assert.equal(camera.position.z, fit.distance);
  close(point.clone().project(camera).x, initial.x);
  close(point.clone().project(camera).y, initial.y);
  camera.updateProjectionMatrix = () => assert.fail("redundant projection update");
  update(camera, box);
});

test("close-ups use the nearest projected corner of a translated envelope, not the orbit center", () => {
  const bounds = box.clone().translate(new THREE.Vector3(4, -7, 2));
  const camera = new THREE.PerspectiveCamera();
  const update = studio.createDepthUpdater();
  const axis = new THREE.Vector3(-1, 1, -1).normalize();
  const corner = new THREE.Vector3(bounds.min.x, bounds.max.y, bounds.min.z);
  camera.position.copy(corner).addScaledVector(axis, .02);
  camera.lookAt(corner);
  update(camera, bounds);
  close(camera.near, .01);
  camera.position.copy(corner).addScaledVector(axis, -.1);
  update(camera, bounds);
  close(camera.near, .003);
});

test("switching envelopes restores box depth and invalid bounds keep the last safe projection", () => {
  const update = studio.createDepthUpdater();
  const camera = new THREE.PerspectiveCamera();
  camera.position.z = 20;
  update(camera, box);
  const near = camera.near;
  update(camera, box.clone().expandByPoint(new THREE.Vector3(8, 5, 2)));
  assert.ok(camera.near > near);
  update(camera, box);
  assert.equal(camera.near, near);
  update(camera, new THREE.Box3());
  update(camera, box.clone().expandByPoint(new THREE.Vector3(Infinity, 0, 0)));
  assert.equal(camera.near, near);
});
