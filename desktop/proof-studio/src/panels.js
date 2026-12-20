import { followSettings, wrap, clamp, lamp, preset, MAX_LIGHTS, kelvinColor, DEFAULT_STUDIO } from './studio-profile.js';

const $ = id => document.getElementById(id);
const action = (id, fn) => $(id).addEventListener('click', fn);
export function field(parent, id, label, min, max, step, suffix, change) {
  const row = document.createElement('div');
  row.className = 'field';
  row.innerHTML = `<label for="${id}">${label}<span><input type="number" id="${id}-n" aria-label="${label}" min="${min}" max="${max}" step="${step}">${suffix}</span></label>
    <input type="range" id="${id}" min="${min}" max="${max}" step="${step}" aria-label="${label}">`;
  $(parent).appendChild(row);
  const slider = $(id), numeric = $(id + '-n');
  slider.oninput = () => change(+slider.value);
  numeric.onchange = () => {
    if (Number.isFinite(numeric.valueAsNumber)) change(clamp(+numeric.value, min, max));
    numeric.value = slider.value;
  };
  numeric.onkeydown = event => { if (event.key === 'Enter') numeric.blur(); };
  return value => {
    row.hidden = value == null;
    if (row.hidden) return;
    slider.value = value;
    if (document.activeElement !== numeric) numeric.value = Number(value.toFixed(2));
  };
}

export function bindPanels({ get, angles, patch, shot, aim, solo, draw, icons, replay, onPanel }) {
  let selected = 0, isolated = -1;
  let openPanel = '';
  const rows = [];
  function open(key) {
    openPanel = key;
    $('inspector').hidden = !key;
    for (const btn of document.querySelectorAll('[data-panel]')) {
      const name = btn.dataset.panel;
      btn.setAttribute('aria-expanded', String(name === key));
      $(name === 'settings' ? name : name + '-panel').hidden = name !== key;
    }
    $('inspector').scrollTop = 0;
    if (key !== 'lighting' && isolated >= 0) isolate(-1);
    if (key === 'lighting' && rows.length) liveLights(get());
    onPanel?.(key);
  }
  document.querySelectorAll('[data-panel]').forEach(btn => btn.onclick = () => open(openPanel === btn.dataset.panel ? '' : btn.dataset.panel));
  action('panel-close', () => open(''));
  window.addEventListener('keydown', e => { if (e.key === 'Escape' && !$('schemes').open) open(''); });
  open(innerWidth >= 850 ? 'lighting' : '');
  const update = (key, changes) => patch({ [key]: { ...get()[key], ...changes } });
  const anchor = mode => followSettings(mode,{...get().view,...shot()});
  const editLamp = changes => {
    const current = get().lights[selected];
    if ('follow' in changes || 'azimuth' in changes || 'elevation' in changes) {
      // Re-anchor at the visible lamp position so switching modes never snaps it back.
      changes = { ...angles[selected], ...anchor(changes.follow ?? current.follow), ...changes };
    }
    const lights = get().lights.map((l, i) => i === selected ? { ...l, ...changes } : l);
    patch({ lights });
  };
  const levels = {};
  for (const [name, title, min, max, step, suffix] of [
    ['azimuth','方向',-180,180,1,'°'], ['elevation','高度',-90,90,1,'°'], ['intensity','强度',0,5,.01,''],
    ['distance','距离',3,18,.1,''], ['cone','光束半角',5,85,1,'°'],
  ]) levels[name] = field('lamp-fields','light-'+name,title,min,max,step,suffix,v => editLamp({[name]: v}));
  const temp = field('temperature','kelvin','色温',1000,12000,50,'K',k => editLamp({kelvin:k}));
  $('light-color').oninput = e => editLamp({ color:e.target.value, kelvin:0 });
  $('light-name').onchange = e => {
    const name = e.target.value.trim();
    if (name) editLamp({name});
    e.target.value = get().lights[selected].name;
  };
  $('light-follow').onchange = e => editLamp({follow:e.target.value});
  $('light-type').onchange = e => editLamp({type:e.target.value});
  function isolate(index) {
    isolated = index;
    solo(index);
    draw();
  }
  function choose(index) {
    selected = index;
    if (isolated >= 0) isolate(index);
    else draw();
  }
  function replaceLights(changes, index) {
    selected = index;
    isolated = -1;
    solo(-1);
    patch(changes);
  }
  action('add-light', () => {
    const {lights,view} = get();
    if (lights.length >= MAX_LIGHTS) return;
    const angle = wrap((angles.at(-1)?.azimuth ?? view.front - 140) + 105);
    replaceLights({lights:[...lights,lamp('灯光 ' + (lights.length + 1),angle,32,.7)]},lights.length);
  });
  action('duplicate', () => {
    const {lights} = get(), l = lights[selected];
    if (l && lights.length < MAX_LIGHTS) replaceLights({lights:[...lights, {...l,name:l.name.slice(0,20)+' 副本'}]},lights.length);
  });
  action('remove', () => replaceLights({lights:get().lights.filter((_,i) => i !== selected)}, Math.max(0,selected-1)));
  function lightingPreset(key, p, view) {
    const values = preset(key, p.view.front, view);
    const { mode, anchorYaw, yaw } = p.reflection;
    Object.assign(values.reflection, { mode, anchorYaw, yaw });
    return values;
  }
  $('lighting-preset').onchange = e => replaceLights(lightingPreset(e.target.value,get(),{...get().view,...shot()}),0);
  action('lighting-reset', () => replaceLights(preset('miniapp',get().view.front,{...get().view,...shot()}),0));
  function makeRow(i) {
    const row = document.createElement('div'), marker = document.createElement('button');
    row.className = 'light-row';
    row.innerHTML = `<button title="选中灯光"><b>${i+1}</b><span></span><small></small></button><button title="单独查看此灯" aria-label="单独查看此灯"><i data-lucide="focus"></i></button><input type="checkbox" role="switch" aria-label="启用灯光 ${i+1}">`;
    const [pick, only, toggle] = row.children;
    pick.onclick = () => choose(i);
    only.onclick = () => { selected = i; isolate(isolated === i ? -1 : i); };
    toggle.onchange = () => { selected = i; isolated = -1; solo(-1); editLamp({enabled:toggle.checked}); };
    marker.textContent = i+1;
    marker.dataset.index = i;
    marker.onclick = () => choose(i);
    $('markers').appendChild(marker);
    $('light-list').appendChild(row);
    return {row,pick,only,toggle,marker};
  }
  let dragging;
  function drag(e) {
    const box = $('dial').getBoundingClientRect();
    const x = e.clientX - box.x - box.width/2, y = e.clientY - box.y - box.height/2;
    if (Math.hypot(x,y) > 6) editLamp({azimuth:wrap(Math.round(Math.atan2(x,y)*180/Math.PI + get().view.front))});
  }
  $('dial').onpointerdown = e => {
    if (e.button !== 0) return;
    dragging = e.pointerId;
    $('dial').setPointerCapture(dragging);
    if (e.target.dataset.index != null) choose(+e.target.dataset.index);
    else drag(e);
  };
  $('dial').onpointermove = e => { if (dragging === e.pointerId) drag(e); };
  $('dial').onlostpointercapture = () => { dragging = null; };
  $('dial').onwheel = e => {
    e.preventDefault();
    editLamp({elevation:clamp(angles[selected].elevation - Math.sign(e.deltaY)*2,-90,90)});
  };
  function liveLights(p) {
    if (openPanel !== 'lighting' || p.lights.length !== angles.length) return;
    for (let i = 0; i < angles.length; i++) {
      const { azimuth, elevation } = angles[i];
      const marker = rows[i]?.marker;
      if (!marker) continue;
      const rad = (azimuth - p.view.front) * Math.PI / 180;
      let overlaps = 0;
      for (let j = 0; j < i; j++) if (Math.abs(wrap(angles[j].azimuth - azimuth)) < 16) overlaps++;
      const r = 48 - (overlaps % 3) * 14;
      marker.style.left = (50+r*Math.sin(rad))+'%';
      marker.style.top = (50+r*Math.cos(rad))+'%';
      marker.title = p.lights[i].name+' · '+Math.round(azimuth)+'°';
      if (i === selected) {
        levels.azimuth(azimuth);
        levels.elevation(elevation);
      }
    }
  }
  function showLights(p) {
    const {lights} = p;
    selected = clamp(selected,0,Math.max(0,lights.length-1));
    $('light-count').textContent = lights.length + ' / ' + MAX_LIGHTS;
    $('duplicate').disabled = $('add-light').disabled = lights.length >= MAX_LIGHTS;
    $('editor').hidden = !lights.length;
    const matches = key => {
      const values = lightingPreset(key, p, p.view);
      if (p.lights.length) {
        values.lights[0].anchorYaw = p.lights[0].anchorYaw;
        values.lights[0].anchorPitch = p.lights[0].anchorPitch;
      }
      return Object.keys(values).every(k => JSON.stringify(values[k]) === JSON.stringify(p[k]));
    };
    $('lighting-preset').value = ['miniapp','dual','trio','studio','side','rim'].find(matches) || 'custom';
    while (rows.length > lights.length) {
      const {row,marker} = rows.pop(); row.remove(); marker.remove();
    }
    if (rows.length < lights.length) {
      while (rows.length < lights.length) rows.push(makeRow(rows.length));
      icons();
    }
    lights.forEach((l,i) => {
      const {row,pick,only,toggle,marker} = rows[i];
      const active = i === selected;
      const color = l.kelvin ? kelvinColor(l.kelvin) : l.color;
      row.classList.toggle('selected',active);
      pick.querySelector('span').textContent = l.name;
      pick.querySelector('small').textContent = l.intensity.toFixed(2);
      pick.querySelector('b').style.background = color;
      only.setAttribute('aria-pressed',String(i===isolated));
      toggle.checked = l.enabled;
      marker.setAttribute('aria-pressed',String(active));
      marker.classList.toggle('muted',!l.enabled);
      if (!active) return;
      if (document.activeElement !== $('light-name')) $('light-name').value = l.name;
      $('light-type').value = l.type;
      $('light-follow').value = l.follow;
      for (const [key,set] of Object.entries(levels)) set(l[key]);
      levels.distance(l.type === 'directional' ? null : l.distance);
      levels.cone(l.type === 'spot' ? l.cone : null);
      $('light-color').value = color;
      $('light-color-value').textContent = color.toUpperCase();
      temp(l.kelvin || 6500);
    });
  }

  const cameraFields = {};
  for (const [name,title,min,max,step,suffix] of [['yaw','水平角度',-180,180,.1,'°'],['pitch','俯视角度',-75,90,.1,'°'],['zoom','缩放比例',12.5,800,.5,'%']]) {
    cameraFields[name] = field('camera-fields', name, title, min,max,step,suffix, value => {
      aim({...shot(),[name]:name==='zoom' ? value / 100 : value});
    });
  }
  function cameraUI() {
    liveLights(get());
    const v = shot();
    cameraFields.yaw(v.yaw);
    cameraFields.pitch(v.pitch);
    cameraFields.zoom(v.zoom*100);
    for (const button of document.querySelectorAll('[data-view]')) {
      const key = button.dataset.view;
      const active = key === 'top' ? v.pitch > 89.9 : Math.abs(wrap(v.yaw - Number(key))) < .1 && v.pitch < 89.9;
      button.setAttribute('aria-pressed',String(active));
    }
  }
  action('front', () => {
    const v = shot();
    update('view',{front:wrap(get().view.front+v.yaw),...v,yaw:0});
  });
  action('capture', () => {
    update('view',shot());
    $('capture').querySelector('span').textContent = '已设为默认视角';
    setTimeout(() => { $('capture').querySelector('span').textContent = '设为默认视角'; },1500);
  });
  action('recommended', () => aim(DEFAULT_STUDIO.view));
  document.querySelectorAll('[data-view]').forEach(b => b.onclick = () => {
    const key = b.dataset.view;
    aim({...shot(), yaw:key==='top'?0:+key, pitch:key==='top'?90:32, offset:[0,0,0]});
  });
  const sync = [];
  for (const button of $('environment-modes').querySelectorAll('button')) {
    const mode = button.dataset.environment;
    button.onclick = () => {
      if (mode === get().reflection.mode) return;
      const anchorYaw = mode === 'follow' ? wrap(get().view.front + shot().yaw) : 0;
      update('reflection', { mode, anchorYaw });
    };
    sync.push(p => {
      button.setAttribute('aria-pressed', String(mode === p.reflection.mode));
      button.disabled = !p.reflection.enabled;
    });
  }
  for (const [parent,id,title,group,name,min,max,step,suffix] of [
    ['reflection-fields','light-environment','反射强度','reflection','intensity',0,2,.01,''],
    ['reflection-fields','environment-yaw','旋转角度','reflection','yaw',-180,180,1,'°'],
    ['fill-fields','light-fill','补光强度','fill','intensity',0,2,.01,''],
    ['exposure-fields','exposure','曝光',null,'exposure',.1,3,.01,''],
    ['shadow-fields','shadow-opacity','阴影浓度','shadows','opacity',0,1,.01,''],
    ['spin-fields','speed','转速','motion','speed',.5,30,.1,'°/s'],
    ['motion-fields','delay','开盒延迟','motion','delay',0,10,.1,'s'],
    ['motion-fields','rate','开合速度','motion','rate',.25,3,.05,'×'],
  ]) {
    const set = field(parent,id,title,min,max,step,suffix,v => group ? update(group,{[name]:v}) : patch({[name]:v}));
    sync.push(p => set(group ? p[group][name] : p[name]));
  }
  for (const [id,group,name] of [
    ['environment-enabled','reflection','enabled'],['fill-enabled','fill','enabled'],['shadow-enabled','shadows','enabled'],
    ['fill-sky',null,'fillSky'],['fill-ground',null,'fillGround'],['background-color',null,'background'],
    ['lock','view','locked'],['spin','motion','spin'],['reverse','motion','reverse'],['auto-open','motion','autoOpen'],
  ]) {
    const el = $(id), prop = el.type === 'checkbox' ? 'checked' : 'value';
    el.oninput = () => group ? update(group,{[name]:el[prop]}) : patch({[name]:el[prop]});
    sync.push(p => { el[prop] = group ? p[group][name] : p[name]; });
  }
  const yawLabel = document.querySelector('label[for="environment-yaw"]');
  sync.push(p => { yawLabel.firstChild.textContent = p.reflection.mode === 'follow' ? '起始角度' : '旋转角度'; });
  action('rotate', () => update('motion',{spin:!get().motion.spin}));
  action('replay',replay);
  document.querySelectorAll('.swatch').forEach(b => b.onclick = () => patch({background:b.dataset.color}));
  return {
    open,
    clearSolo() { isolated = -1; solo(-1); },
    cameraUI,
    refresh(p) {
      showLights(p);
      sync.forEach(fn => fn(p));
      cameraUI();
      const {yaw,pitch,zoom} = p.view;
      $('default-view').textContent = `水平 ${+yaw.toFixed(1)}° · 俯视 ${+pitch.toFixed(1)}° · ${Math.round(zoom*100)}%`;
      $('rotate').setAttribute('aria-pressed',String(p.motion.spin));
      document.querySelectorAll('.swatch').forEach(b => b.setAttribute('aria-pressed',String(p.background === b.dataset.color)));
    }
  };
}
