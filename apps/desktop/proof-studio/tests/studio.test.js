import test from 'node:test';
import assert from 'node:assert/strict';
import { Scene, Color, Box3, Vector3 } from 'three';
import { createRig } from '../src/rig.js';
import { DEFAULT_STUDIO, parseStudio, serializeStudio, preset } from '../src/studio-profile.js';
import { DEFAULT_PROFILE, serializeProfile } from '../src/render-profile.js';
import { frameYawBounds } from '../src/camera.js';

test('legacy lights migrate once; V2 angle, zoom and motion persist', () => {
  const migrated = parseStudio(serializeProfile(DEFAULT_PROFILE));
  assert.equal(migrated.lights[0].azimuth,153);
  migrated.view = {...migrated.view, yaw:-30, pitch:15, zoom:1.13};
  migrated.motion.autoOpen = true;
  Object.assign(migrated,preset('trio',0));
  assert.deepEqual(parseStudio(serializeStudio(migrated)),migrated);
  for (const invalid of [{lights:Array(7).fill(migrated.lights[0])},{view:{...migrated.view,zoom:0}},
    {lights:[{...migrated.lights[0],type:'invalid'}]}, {exposure:12}]) {
    assert.throws(()=>parseStudio(serializeStudio({...migrated,...invalid})));
  }
});

test('real lights survive edit, solo, type change and removal', () => {
  const scene = new Scene();
  scene.background = new Color();
  const rig = createRig(scene,{shadowMap:{}},{material:{}});
  const p = {...DEFAULT_STUDIO, ...preset('dual',0)};
  rig.apply(p);
  assert.equal(scene.children.length,3);
  const [fill,key,second] = scene.children;
  assert.ok(key.position.x < 0 && second.position.x > 0);
  rig.apply(p,1);
  assert.equal(fill.intensity,0);
  assert.equal(scene.environmentIntensity,0);
  assert.equal(key.visible,false);
  assert.equal(second.visible,true);
  p.lights[1].type = 'spot';
  rig.apply(p);
  assert.equal(scene.children[2].isSpotLight,true);
  assert.equal(scene.children[1],key);
  assert.equal(scene.environmentIntensity,.8);
  rig.apply({...p,lights:[]});
  assert.equal(scene.children.length,1);
  rig.dispose();
  assert.equal(scene.children.length,0);
});

test('fit preserves the animated envelope for all azimuths', () => {
  const bounds = new Box3(new Vector3(-2,-1,-1),new Vector3(2,1,1));
  for (const aspect of [365/560,1,1.8]) {
    const {distance} = frameYawBounds(bounds,aspect,40,0);
    assert.ok(distance >= Math.sqrt(5) / (Math.tan(Math.PI/9)*aspect));
  }
});

test('Xiyue front is -Z for new files, legacy defaults and relative lights', () => {
  assert.equal(DEFAULT_STUDIO.view.front,180);
  const old = JSON.parse(serializeStudio(DEFAULT_STUDIO));
  delete old.frontAxis;
  old.settings.view.front = 0;
  const migrated = parseStudio(JSON.stringify(old));
  assert.equal(migrated.view.front,180);
  assert.deepEqual(migrated.lights,old.settings.lights);
  assert.deepEqual(parseStudio(serializeStudio(migrated)),migrated);
  assert.equal(parseStudio(serializeStudio(old.settings)).view.front,0);
  old.settings.view.front = 95;
  assert.equal(parseStudio(JSON.stringify(old)).view.front,95);
  assert.deepEqual(preset('dual',180).lights.map(l=>l.azimuth),[145,-125]);
});

test('old studio files gain follow modes once and explicit switches survive reload', () => {
  const saved = JSON.parse(serializeStudio({...DEFAULT_STUDIO,...preset('dual',180)}));
  for (const light of saved.settings.lights) {
    delete light.follow;
    delete light.anchorYaw;
    delete light.anchorPitch;
  }
  const p = parseStudio(JSON.stringify(saved));
  assert.deepEqual(p.lights.map(l=>l.follow),['horizontal','fixed']);
  p.lights[0].follow = 'fixed';
  p.lights[1].follow = 'full';
  assert.deepEqual(parseStudio(serializeStudio(p)),p);
  p.lights[1].follow = 'unknown';
  assert.throws(()=>parseStudio(serializeStudio(p)));
});

test('orbit reuses lights, preserves height, and never moves fixed lamps or reflections', () => {
  const scene = new Scene();
  scene.background = new Color();
  const rig = createRig(scene,{shadowMap:{}},{material:{}});
  const p = {...DEFAULT_STUDIO,...preset('dual',180)};
  const saved = serializeStudio(p);
  rig.apply(p);
  const [fill, main, secondary] = scene.children;
  const start = main.position.clone(), fixed = secondary.position.clone();
  rig.orient(-65,75);
  assert.ok(main.position.distanceTo(new Vector3(start.z,start.y,-start.x)) < 1e-9);
  assert.ok(secondary.position.equals(fixed));
  assert.equal(scene.environmentRotation.y,Math.PI);
  for (let n=0;n<360;n++) rig.orient(n,0);
  rig.orient(205,32);
  assert.ok(main.position.distanceTo(start)<1e-9);
  assert.equal(scene.children[0],fill);
  assert.equal(scene.children[1],main);
  assert.equal(scene.children[2],secondary);
  assert.equal(serializeStudio(p),saved);
  rig.dispose();
});

test('full follow preserves the camera-relative light across yaw, pitch and wrap', () => {
  const scene = new Scene();
  scene.background = new Color();
  const rig = createRig(scene,{shadowMap:{}},{material:{}});
  const p = structuredClone(DEFAULT_STUDIO);
  Object.assign(p.lights[0],{follow:'full',azimuth:145,elevation:38});
  rig.apply(p);
  const light = scene.children[1];
  const toCamera = (yaw,pitch) => light.position.clone()
    .applyAxisAngle(new Vector3(0,1,0),-yaw*Math.PI/180)
    .applyAxisAngle(new Vector3(1,0,0),pitch*Math.PI/180);
  const original = toCamera(-155,32);
  for (const [yaw,pitch] of [[179,15],[-179,-60],[22,90],[345,0]]) {
    rig.orient(yaw,pitch);
    assert.ok(toCamera(yaw,pitch).distanceTo(original)<1e-9);
    assert.ok(Math.abs(light.position.length()-7)<1e-9);
  }
  rig.dispose();
});

test('legacy reflections retain studio settings and new modes survive round trips', () => {
  const p = structuredClone(DEFAULT_STUDIO);
  p.reflection = { enabled: true, intensity: 1.2, yaw: -56 };
  const migrated = parseStudio(serializeStudio(p));
  assert.deepEqual(migrated.reflection, {...p.reflection, mode:'studio', anchorYaw:0});
  assert.equal(parseStudio(serializeProfile(DEFAULT_PROFILE)).reflection.mode,'studio');
  for (const mode of ['soft','follow']) {
    Object.assign(migrated.reflection,{mode,anchorYaw:160});
    assert.deepEqual(parseStudio(serializeStudio(migrated)), migrated);
  }
  for (const extra of [{mode:'unknown',anchorYaw:0},{mode:'follow'},{mode:'soft',anchorYaw:181}]) {
    assert.throws(() => parseStudio(serializeStudio({...p,reflection:{...p.reflection,...extra}})));
  }
});

test('environment follows horizontal orbit without drift or changing light controls', () => {
  const scene = new Scene();
  scene.background = new Color();
  const reads = [];
  const rig = createRig(scene,{shadowMap:{}},{material:{}},{get(mode) { reads.push(mode); return mode; }});
  const p = structuredClone(DEFAULT_STUDIO);
  Object.assign(p.reflection,{mode:'follow',anchorYaw:170,yaw:45});
  const saved = serializeStudio(p);
  rig.apply(p);
  for (let i=0; i<200; i++) rig.orient(i,65);
  for (const [yaw,pitch,expected] of [[-170,15,65],[-170,85,65],[170,0,45],[350,42,-135]]) {
    rig.orient(yaw,pitch);
    assert.ok(Math.abs(scene.environmentRotation.y - expected * Math.PI/180) < 1e-8);
  }
  assert.deepEqual(reads,['follow']);
  assert.equal(serializeStudio(p),saved);
  p.reflection.mode = 'soft';
  rig.apply(p);
  rig.orient(0,0);
  assert.equal(scene.environment,'soft');
  assert.equal(scene.environmentRotation.y,Math.PI/4);
  rig.dispose();
});
