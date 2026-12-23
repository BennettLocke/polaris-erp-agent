// Layouts contain the original rows. Changing modes never discards edits or resubmits OCR.
(function (root) {
  'use strict';
  function bounds(rows) {
    const boxes = rows.map(r => r.box);
    return [Math.min(...boxes.map(b=>b[0])), Math.min(...boxes.map(b=>b[1])),
      Math.max(...boxes.map(b=>b[2])), Math.max(...boxes.map(b=>b[3]))];
  }
  function order(a,b) { return a.box[1]-b.box[1] || a.box[0]-b.box[0]; }
  function horizontal(r) {
    return r.angle === 0 && r.box[2]-r.box[0] >= (r.box[3]-r.box[1])*0.75;
  }
  function smart(rows) {
    const groups = [];
    for (const row of rows.slice().sort(order)) {
      let best = null, score = Infinity;
      if (horizontal(row)) {
        const [x,y,right,bottom] = row.box, height = bottom-y;
        for (const group of groups) {
          const prev = group[group.length-1];
          if (!horizontal(prev)) continue;
          const [l,t,r,b] = prev.box, h = b-t, avg = (height+h)/2, gap = y-b;
          if (gap < -avg*0.18 || gap > avg*1.25 || Math.min(h,height) < 0.65*Math.max(h,height)) continue;
          if (Math.min(right,r)-Math.max(x,l) < 0.55*Math.min(r-l,right-x)) continue;
          // Anchor each column to the first line so small offsets don't accumulate across a label.
          const start = group[0].box[0];
          const offset = Math.max(Math.abs(x-l),Math.abs(x-start));
          if (offset > avg*0.92) continue;
          const distance = (offset*2+Math.max(0,gap))/avg;
          if (distance < score) { best=group; score=distance; }
        }
      }
      if (best) best.push(row);
      else groups.push([row]);
    }
    return groups;
  }
  function combine(groups, picked) {
    const merged = groups.flat().filter(r=>picked.has(r)).sort(order);
    if (merged.length<2) throw Error('请至少选择两行');
    if (merged.some(r=>r.angle!==0)) throw Error('合并前请将所选行的角度设为 0°');
    const rest = groups.map(g=>g.filter(r=>!picked.has(r))).filter(g=>g.length);
    return rest.concat([merged]).sort((a,b)=>order(a[0],b[0]));
  }
  function split(groups, target) {
    return groups.flatMap(g=>g===target ? g.map(r=>[r]) : [g]);
  }
  function output(groups) {
    return groups.map(g=>g.filter(r=>r.checked)).filter(g=>g.length);
  }
  const api = { smart, bounds, combine, split, output };
  if (typeof window==='undefined') module.exports=api;
  else root.SJLayout=api;
})(this);
