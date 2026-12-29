import test from 'node:test';
import assert from 'node:assert/strict';
import {bagTemplate,bagLayout} from '../src/proof-bag-template.js';

test('both tote faces use 50 mm, with a 1 mm floor and saved overrides',()=>{
  const box={length:75,width:70,height:20};
  const bag=bagTemplate(box);
  assert.deepEqual(bag.margins,[49.5,44.5,49.5,44.5]);
  assert.deepEqual(bagLayout(bag,'individual').size,[1,1]);
  const saved={...bag,margins:[1,2,3,4]};
  assert.equal(bagTemplate(box,saved),saved);
  assert.deepEqual(bagTemplate({...box,length:300,width:200}).margins,[50,50,50,50]);
});
