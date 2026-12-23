const test = require('node:test');
const assert = require('node:assert/strict');
const {smart,combine,split,bounds,output} = require('../panel/layout.js');

function row(x,y,w=140,h=20,angle=0) {
  return {box:[x,y,x+w,y+h],angle,checked:true};
}
test('alternating columns, small horizontal jitter, and a separated icon caption',()=>{
  const l=Array.from({length:6},(_,i)=>row(41+i%3,50+30*i,i===5?285:130));
  const r=Array.from({length:5},(_,i)=>row(340,51+30*i,265));
  const label=row(41,310);
  const first=smart([...r,label,...l].reverse());
  assert.deepEqual(first,[l,r,[label]]);
  assert.deepEqual(bounds(l),[41,50,328,220]);
  l[1].checked=false;
  assert.equal(output(first)[0].length,5);
  r.forEach(a=>a.checked=false);
  assert.equal(output(first).length,2);
});
test('headings, rotated text, vertical captions, different baselines',()=>{
  const a=row(10,20,160,40), b=row(10,62), c=row(15,90,120,21), d=row(10,114,140,20,-90);
  const e=row(10,143,15,50), f=row(10,203,15,50);
  assert.deepEqual(smart([a,b,c,d,e,f]),[[a],[b,c],[d],[e],[f]]);
  assert.throws(()=>combine([[a],[d]],new Set([a,d])),/角度/);
});
test('manual partition never drops, duplicates, or mutates the original rows',()=>{
  const rows=[row(10,10),row(10,37),row(10,65),row(230,12)];
  const orig=smart(rows);
  const merged=combine(orig,new Set([rows[2],rows[0]]));
  assert.deepEqual(merged[0],[rows[0],rows[2]]);
  assert.equal(orig[0].length,3);
  assert.equal(merged.flat().length,4);
  assert.equal(new Set(merged.flat()).size,4);
  assert.equal(split(merged,merged[0]).length,4);
});
test('production selection capture never switches documents or alters source objects',()=>{
  const host=require('node:fs').readFileSync(require('node:path').join(__dirname,'../panel/host.jsx'),'utf8');
  assert.match(host,/s\.doc\.exportSelectionAsPNG\(/);
  assert.doesNotMatch(host,/documents\.add\(|\.imageCapture\(|\.activate\(/);
  // Only the confirmed "keep original" replacement may hide the source.
  const beforeReplace=host.slice(0,host.indexOf('function replaceImage('));
  const afterReplace=host.slice(host.indexOf('function restore('));
  assert.doesNotMatch(beforeReplace+afterReplace,/\.hidden\s*=|\.visible\s*=/);
});
