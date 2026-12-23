import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createPlaneLock } from '../src/package-model/three/ar-plane-lock.js';

test('only consistent height across fresh frames permits a tap on that surface', () => {
  const lock = createPlaneLock();
  const hit = y => ({13:y});
  for (let i=0; i<8; i++) assert.equal(lock.sample(hit(.3), 1, i*60),false);
  for (let i=0; i<7; i++) assert.equal(lock.sample(hit(i%2 ? .2 : .205), i+2, 500+i*60), i===6);
  assert.equal(lock.accepts(hit(.203)),true);
  assert.equal(lock.accepts(hit(0)),false);
  assert.equal(lock.sample(hit(.2), 9, 1500),false);
  assert.equal(lock.accepts(hit(.2)),false);
  for (let i=0; i<12; i++) assert.equal(lock.sample(hit(i%2 ? .2 : .25), i+10, 1600+i*50),false);
  assert.equal(lock.sample(null, 22, 2200),false);
  assert.equal(lock.sample(hit(.2), undefined, 2300),false);
});
