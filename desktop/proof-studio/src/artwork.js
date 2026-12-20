import { Plane, Raycaster, Vector2, Vector3 } from 'three';
import { clamp } from './studio-profile.js';
import { field } from './panels.js';
import { findSurfaces, applyPlacement, placement } from './artwork-surface.js';
import { createPrint, updatePrint, rasterPNG, removePrint } from './artwork-paint.js';

const $ = id => document.getElementById('art-'+id);
const base = {size:60,x:0,y:0,rotation:0};
const startX = surface=>surface==='front' ? -60 : 0;
const finishes = {ink:'印刷',gold:'烫金',silver:'烫银'};
const limit = 8;
function makeLayer(surface,extra={}) {
  return {id:crypto.randomUUID(), surface, visible:true, finish:'gold', gloss:70, ink:'#fff1d2',
    text:'喜悦',font:'kai',layout:'plain',subtitle:'武夷岩茶',...base,x:startX(surface),...extra};
}
const example = face => makeLayer(face,{layout:'tea',size:78});

function layerButton(title,icon,click,disabled=false) {
  const button = document.createElement('button');
  button.title = title;
  button.setAttribute('aria-label',title);
  button.disabled = disabled;
  button.onclick = click;
  if (icon) {
    const i = document.createElement('i');
    i.dataset.lucide = icon;
    button.append(i);
  }
  return button;
}

export function createArtwork({renderer,camera,focus,icons}) {
  const test = new URLSearchParams(location.search).get('coverage');
  const testLayer = (surface,pattern,image={})=>makeLayer(surface,{
    pattern, ...image, fit:'cover', x:0, size:100, finish:'ink', ink:pattern==='solid'?'#00c6ad':'#ffffff',
  });
  if (test) {
    $('title').textContent = '满版测试';
    $('test').hidden = false;
    for (const key of ['add','layers','example']) $(key).hidden = true;
    $('link').textContent = '返回图案编辑';
    $('link').href = '?model=xiyue&panel=art';
    $('link').target = '_self';
  }
  const canvas = renderer.domElement;
  const anisotropy = Math.min(8,renderer.capabilities.getMaxAnisotropy());
  const prints = new Map(), past = [], future = [];
  const fields = {};
  let faces = new Map(), layers = [], selected, root, storageKey, drag;
  let active = false, initialized = false, editKey, lastEdit, timer, dirty = false;
  const current = () => layers.find(l=>l.id===selected);
  const status = (s,error=false) => {
    $('message').textContent = s;
    $('message').classList.toggle('material-color-error',error);
  };
  function save() {
    clearTimeout(timer);
    if (!dirty || !storageKey) return;
    try {
      localStorage.setItem(storageKey,JSON.stringify(layers));
      dirty = false;
      status('已保存到本机浏览器');
    } catch { status('空间不足，图案未保存',true); }
  }
  function scheduleSave() {
    if (test) return;
    dirty = true;
    clearTimeout(timer);
    status('保存中…');
    timer = setTimeout(save,400);
  }
  function position(layer) {
    const mesh = prints.get(layer.id);
    if (!mesh) return;
    mesh.renderOrder = 10+layers.length-layers.indexOf(layer);
    applyPlacement(mesh,faces.get(layer.surface),layer);
  }
  function paint(layer) {
    let mesh = prints.get(layer.id);
    if (!mesh) {
      mesh = createPrint();
      prints.set(layer.id,mesh);
      if (layer.png) {
        const image = new Image();
        mesh.userData.original = image;
        image.onload = () => {
          if (prints.get(layer.id)===mesh) paint(layers.find(l=>l.id===layer.id));
        };
        image.onerror = () => {
          if (prints.get(layer.id)===mesh) status('图案读取失败',true);
        };
        image.src = layer.png;
        return;
      }
    }
    const image = mesh.userData.original;
    if (image && !image.naturalWidth) return;
    updatePrint(mesh,layer,image,anisotropy,faces.get(layer.surface));
    position(layer);
  }
  function refresh() {
    for (const [id,mesh] of prints) {
      if (!layers.some(l=>l.id===id)) {
        removePrint(mesh);
        prints.delete(id);
      }
    }
    layers.forEach(paint);
    $('layers').replaceChildren();
    layers.forEach((layer,i)=>{
      const row = document.createElement('div');
      const pick = layerButton('选择图层 '+(i+1),layer.png?'image':'type',()=>select(layer.id,true));
      const text = document.createElement('span');
      const subtitle = document.createElement('small');
      pick.append(text,subtitle);
      row.append(pick,
        layerButton(layer.visible?'隐藏图层':'显示图层',layer.visible?'eye':'eye-off',()=>{
          changeLayers(layers.map(l=>l.id===layer.id?{...l,visible:!l.visible}:l),layer.id);
        }),
        layerButton('上移一层','arrow-up',()=>move(i,i-1),i===0),
        layerButton('下移一层','arrow-down',()=>move(i,i+1),i===layers.length-1),
        layerButton('删除图层','trash-2',()=>{
          const rest = layers.filter(l=>l.id!==layer.id);
          changeLayers(rest,selected===layer.id?rest[0]?.id:selected);
        }));
      $('layers').append(row);
    });
    icons();
    sync();
  }
  function sync() {
    $('undo').disabled = !past.length;
    $('redo').disabled = !future.length;
    $('add-image').disabled = $('add-text').disabled = layers.length>=limit;
    $('example').disabled = layers.length>=limit;
    const layer = current();
    for (const [i,l] of layers.entries()) {
      const row = $('layers').children[i];
      row.classList.toggle('selected',l===layer);
      row.classList.toggle('muted',!l.visible);
      const label = l.png?l.filename:(l.text || '未命名');
      row.querySelector('span').textContent = label;
      row.querySelector('small').textContent = faces.get(l.surface).label+' · '+finishes[l.finish];
    }
    $('properties').hidden = !layer;
    if (!layer) return;
    for (const key of ['surface','font','layout','text','subtitle','ink']) {
      if ($(key).value!==layer[key]) $(key).value = layer[key];
    }
    $('type').hidden = !!layer.png || !!test;
    const fit = layer.fit || 'safe';
    for (const b of $('fit').children) b.setAttribute('aria-pressed',String(b.dataset.fit===fit));
    $('fields').hidden = $('position').hidden = fit==='cover';
    if (test) {
      for (const b of $('pattern').children) b.setAttribute('aria-pressed',String(b.dataset.pattern===(layer.pattern||'png')));
      $('original').setAttribute('aria-pressed',String(!layer.visible));
      status(layer.filename || '临时测试 · 不保存');
      $('finish-title').hidden = $('finish').hidden = layer.pattern==='grid';
    }
    $('subtitle').hidden = layer.layout!=='tea';
    $('ink-row').hidden = !!layer.png || layer.pattern==='grid' || layer.finish!=='ink';
    $('hex').textContent = layer.ink.toUpperCase();
    $('finish').style.setProperty('--ink',layer.png?'#324249':layer.ink);
    for(const b of $('finish').children) b.setAttribute('aria-pressed',String(b.dataset.finish===layer.finish));
    $('warning').hidden = !layer.png || layer.transparent || layer.finish==='ink';
    for(const [key,set] of Object.entries(fields)) set(key==='gloss' && layer.finish==='ink' ? null : layer[key]);
  }
  function viewFace(square=false) {
    if (current()) focus(faces.get(current().surface),square===true);
  }
  function select(id,view=false) {
    selected = id;
    editKey = null;
    sync();
    if (view) viewFace();
  }
  function move(from,to) {
    const next = layers.slice();
    next.splice(to,0,...next.splice(from,1));
    changeLayers(next,next[to].id);
  }
  function snapshot() { return {layers,selected}; }
  function remember(key) {
    const now = performance.now();
    if (!key || editKey!==key || (!drag && now-lastEdit>650)) past.push(snapshot());
    if (past.length>32) past.shift();
    editKey = key;
    lastEdit = now;
    future.length = 0;
  }
  function changeLayers(next,id) {
    remember();
    layers = next;
    selected = id;
    refresh();
    scheduleSave();
  }
  function modify(changes,key) {
    const layer = current();
    if (!layer) return;
    remember(key);
    const updated = {...layer,...changes};
    layers = layers.map(l=>l===layer ? updated : l);
    paint(updated);
    sync();
    scheduleSave();
  }
  function history(from,to) {
    if (!from.length) return;
    const face = current()?.surface;
    editKey = null;
    to.push(snapshot());
    ({layers,selected} = from.pop());
    refresh();
    if (current()?.surface!==face) viewFace();
    scheduleSave();
  }
  function add(layer) {
    if (layers.length>=limit) return;
    const viewing = current()?.surface;
    changeLayers([layer,...layers],layer.id);
    if (layer.surface!==viewing) viewFace();
  }
  const surface = () => current()?.surface ?? faces.keys().next().value;
  $('undo').onclick = ()=>history(past,future);
  $('redo').onclick = ()=>history(future,past);
  $('add-text').onclick = ()=>{
    add(makeLayer(surface(),{text:'茶礼',layout:'plain',size:32,finish:'ink',y:layers.length?-85:0}));
    $('text').select();
  };
  $('example').onclick = ()=>add(example(faces.keys().next().value));
  $('add-image').onclick = ()=>$('file').click();
  $('square').onclick = ()=>viewFace(true);
  $('original').onclick = ()=>modify({visible:!current().visible});
  for (const b of $('pattern').children) b.onclick = ()=>{
    const pattern = b.dataset.pattern;
    if (pattern==='png') return $('file').click();
    const layer = testLayer(surface(),pattern);
    changeLayers([layer],layer.id);
  };
  for (const b of $('fit').children) b.onclick = ()=>{
    const fit = b.dataset.fit;
    if (fit===(current().fit || 'safe')) return;
    const shrink = test && fit==='edge' && current().fit==='cover' && current().size===100;
    modify({fit,visible:true,...(shrink ? {size:60} : {})});
  };
  $('file').onchange = async e=>{
    const file = e.target.files[0];
    e.target.value = '';
    if (!file) return;
    const model = root, target = surface();
    try {
      const image = await rasterPNG(file);
      if (model!==root) return;
      if (test) {
        const layer = testLayer(target,null,{...image,filename:file.name});
        changeLayers([layer],layer.id);
      } else add(makeLayer(target,{...image,filename:file.name,finish:'ink'}));
    } catch(e) {
      if (model===root) status(e.name==='Error'?e.message:'无法读取 PNG',true);
    }
  };
  $('surface').onchange = e=>{modify({surface:e.target.value,x:test?0:startX(e.target.value),y:0,visible:true});viewFace();};
  $('focus').onclick = ()=>viewFace();
  for(const key of ['font','layout','text','subtitle','ink']) $(key).oninput=e=>modify({[key]:e.target.value},key);
  for(const button of $('finish').children) button.onclick=()=>modify({finish:button.dataset.finish});
  $('center').onclick = ()=>modify({x:0,y:0});
  $('reset').onclick = ()=>modify({...base,x:startX(current().surface)});
  for (const [key,label,min,max,suffix] of [
    ['gloss','光泽',0,100,'%'],['size','大小',5,100,'%'],['rotation','旋转',-180,180,'°'],
    ['x','水平位置',-100,100,'%'],['y','垂直位置',-100,100,'%'],
  ]) fields[key] = field(key==='gloss'?'art-gloss':'art-fields','art-'+key+'-value',label,min,max,1,suffix,v=>modify({[key]:v},key));

  const ray = new Raycaster();
  function point(e) {
    const r = canvas.getBoundingClientRect();
    ray.setFromCamera(new Vector2((e.clientX-r.left)/r.width*2-1,1-(e.clientY-r.top)/r.height*2),camera);
  }
  function hit(e) {
    point(e);
    const hits = ray.intersectObject(root,true);
    let top;
    for (const h of hits) {
      if (!h.object.visible) continue;
      const layer = layers.find(l=>prints.get(l.id)===h.object);
      if (layer) {
        if (!top || top.hit.object.renderOrder<h.object.renderOrder) top = {layer,hit:h};
      } else if (h.object.isMesh && h.object.name!=='open') break;
    }
    if (top && top.layer.fit!=='cover') return top;
  }
  canvas.addEventListener('pointerdown',e=>{
    if (!active || !initialized || !e.isPrimary || e.button!==0 || $('panel').closest('[inert]')) return;
    const found = hit(e);
    if (!found) return;
    e.stopImmediatePropagation();
    const {layer,hit:h} = found;
    select(layer.id);
    const face = faces.get(layer.surface);
    const plane = new Plane().setFromNormalAndCoplanarPoint(face.z.clone().transformDirection(face.part.matrixWorld),h.point);
    const start = face.part.worldToLocal(h.point.clone());
    const p = placement(face,h.object.userData.aspect,layer);
    drag = {face,plane,start,p,id:e.pointerId};
    canvas.setPointerCapture(e.pointerId);
    canvas.style.cursor = 'grabbing';
  },true);
  canvas.addEventListener('pointermove',e=>{
    if (!active || !initialized) return;
    if (!drag) {
      if (e.buttons===0) canvas.style.cursor = hit(e)?'grab':'';
      return;
    }
    if (e.pointerId!==drag.id) return;
    point(e);
    const {face,plane,start,p} = drag;
    const world = ray.ray.intersectPlane(plane,new Vector3());
    if (!world) return;
    const delta = face.part.worldToLocal(world).sub(start);
    const percent = (n,span)=>span>1e-10 ? Math.round(clamp(n/span*100,-100,100)) : 0;
    modify({x:percent(p.u+delta.dot(face.x),p.dx),y:percent(p.v+delta.dot(face.y),p.dy)},'drag');
  });
  function endDrag() {
    if (drag && canvas.hasPointerCapture(drag.id)) canvas.releasePointerCapture(drag.id);
    canvas.style.cursor = '';
    drag = null;
    editKey = null;
  }
  canvas.addEventListener('lostpointercapture',endDrag);
  function enter(open) {
    active = open;
    endDrag();
    if (!open || !faces.size) return;
    if (!initialized) {
      initialized = true;
      let stored;
      if (test) stored = [testLayer(faces.has(test)?test:surface(),'grid')];
      else try {
        const parsed = JSON.parse(localStorage.getItem(storageKey));
        if (Array.isArray(parsed) && parsed.length<=limit && parsed.every(l=>faces.has(l.surface) &&
          Object.hasOwn(finishes,l.finish) && (!l.png || l.png.startsWith('data:image/png;base64,')))) stored = parsed;
      } catch { /* Local drafts are optional. */ }
      layers = stored ?? [example(surface())];
      selected = layers[0]?.id;
      status(stored?'已载入本机图案':'本机草稿');
      refresh();
    }
    viewFace();
  }
  function dispose() {
    endDrag();
    save();
    dirty = false;
    prints.forEach(removePrint);
    prints.clear();
    initialized = false;
    layers = [];
    selected = undefined;
    past.length = future.length = 0;
    root = null;
  }
  function attach(model,key) {
    dispose();
    root = model;
    storageKey = 'glb-preview:artwork:v1:'+key;
    faces = findSurfaces(root);
    $('toggle').disabled = !faces.size;
    $('toggle').title = faces.size?'图案编辑':'未找到适配的礼盒表面';
    $('surface').replaceChildren(...Array.from(faces.values(),f=>new Option(f.label,f.id)));
    if (active && faces.size) enter(true);
    return faces.size>0;
  }
  return {attach,dispose,enter};
}
