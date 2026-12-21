import { BufferGeometry, Mesh, LineBasicMaterial, LineLoop } from 'three';
import { composeMultiply, makePlate, proofGeometry, sampleInsideFace } from './proof-material.js';
import { bindProofLibrary, followsModel, boundaryLabel, saveFront } from './proof-library.js';
import { frontWindow } from './design-region.js';
import { proofColors, selectedColor } from './proof-colors.js';
import {proofBag} from './proof-bag.js';
import './proof.css';

const byId=id=>document.getElementById(id);
async function image(url) {
  const img=new Image();
  img.src=url;
  await img.decode();
  return img;
}

export function initProof(icons) {
  const viewer=byId('viewer');
  viewer.classList.add('proof');
  viewer.insertAdjacentHTML('afterbegin',`
    <header id="proof-bar">
      <span aria-hidden="true"></span>
      <div class="proof-switch"></div>
      <span role="status" id="proof-status">连接中…</span>
    </header>`);
  if(new URLSearchParams(location.search).has('models')) bindProofLibrary(icons);
  document.querySelector('.view-tools').insertAdjacentHTML('afterbegin',
    '<button id="edit-front" hidden title="设置正面设计区域" aria-label="设置正面设计区域" aria-pressed="false"><i data-lucide="crop"></i></button>'+
    '<button id="proof-outline" disabled title="显示或隐藏设计边界" aria-label="设计边界" aria-pressed="false"><i data-lucide="scan"></i></button>');
  icons();
}

export function connectProof({model,parser,focus,source,faces,bagContext}) {
  const viewer=byId('viewer'),applyColors=proofColors(model,parser);
  const builtIn=source.id==='xiyue';
  model.traverse(node=>{
    for(const mat of [node.material].flat().filter(Boolean)) {
      if(faces.inner1 && mat.isMeshStandardMaterial) mat.onBeforeCompile=sampleInsideFace;
    }
  });
  document.title=source.name+' · Illustrator 打样';
  byId('model-name').textContent=source.name;
  byId('views').insertAdjacentHTML('afterend',`
    <div class="proof-options">
      <div class="proof-palette"><div id="proof-swatches" role="group" aria-label="盒色预览"></div>
        <span id="proof-color" role="status">读取配色…</span></div>
      <label><input type="checkbox" id="proof-art" checked>图案</label>
      <label><input type="checkbox" id="proof-grain" checked>底纹 <small></small></label>
      <label><input type="checkbox" id="proof-uv" checked>立体 UV <small></small></label>
    </div>`);
  const status=byId('proof-status');
  let bag,bagMode='';
  const modes=document.createElement('div');
  modes.id='proof-composition';
  modes.hidden=true;
  for(const [key,label] of [['','仅礼盒'],['bagFront','提袋正面'],['bagBack','提袋背面'],['both','组合展示']]){
    const button=document.createElement('button');
    button.textContent=label;button.dataset.mode=key;
    button.onclick=()=>key?display(key):select(first);
    modes.append(button);
  }
  document.querySelector('.stage-bottom').prepend(modes);
  function display(mode){
    bagMode=mode;
    viewer.dataset.composition=mode||'box';
    for(const b of modes.children)b.setAttribute('aria-pressed',String(b.dataset.mode===mode));
    if(!mode){
      if(bag){bag.group.visible=false;bagContext.restore();}
      return;
    }
    bagContext.prepare();
    bag.display(mode);
    for(const side of sides)byId('proof-'+side).setAttribute('aria-pressed','false');
    byId('filename').textContent='提袋 '+current.bag.board.join(' × ')+' mm · 可设计 '+current.bag.size.join(' × ')+' mm';
  }
  let plates=[], current=null, stopped=false, timer;
  const sides=Object.keys(faces);
  const first=sides[0],mapped=source.site?.mode==='mapped';
  const original=faces[first].region;
  if(source.site && source.regions?.every(r=>r.outline)){
    for(const region of source.regions){
      const face=faces[region.key];
      if(!face||String(face.region.board)!==String(region.board))throw Error('网站模板与本机模型不一致');
      face.region={...face.region,...region};
    }
  } else if(source.margins?.some(Number)) faces.front.region=frontWindow(original,source.margins);
  // The same mesh can carry several disconnected lids. Draw the untouched
  // triangles once and attach each extra print group to the animated parent.
  const assigned=new Map();
  for(const face of Object.values(faces)){
    const ids=assigned.get(face.part)??new Set();
    for(const i of face.region.triangles)ids.add(i);
    assigned.set(face.part,ids);
  }
  const parents=new Set();
  const surfaces=Object.values(faces).map(face=>{
    const part=face.part,geometry=proofGeometry(face,assigned.get(part));
    const extra=parents.has(part)?new Mesh(geometry,part.material):null;
    parents.add(part);
    if(extra)geometry.setDrawRange(0,geometry.groups[0].count);
    return {face,extra,paper:part.material,original:part.geometry,geometry};
  });
  let palette=null,previewKey='',paletteTimer,offline=false;
  const swatches=byId('proof-swatches'),colorLabel=byId('proof-color');
  function paint(){
    const choice=selectedColor(palette,current,previewKey);
    const applied=applyColors(palette,choice);
    bag?.paint(choice?.hex??current?.color);
    plates.forEach((plate,i)=>plate.material.color.copy(surfaces[i].paper.color));
    colorLabel.textContent=applied ? choice.label+' '+choice.hex+(offline?' · 离线':'') :
      palette?'材质未匹配 · 原色':offline?'配色离线 · 原色':'未配置 · 原色';
    colorLabel.title=palette?.productCode||'';
    for(const button of swatches.children)
      button.setAttribute('aria-pressed',String(applied && button.dataset.key===choice.key));
  }
  function drawPalette(){
    const draft=selectedColor(palette,current);
    const entries=palette?.colors.slice()||[];
    if(draft?.key==='custom') entries.unshift(draft);
    swatches.replaceChildren();
    for(const {key,hex,label,overrides} of entries){
      const button=document.createElement('button');
      button.dataset.key=key;
      button.className='swatch';
      button.style.setProperty('--swatch',hex);
      button.setAttribute('aria-label',label);
      button.title=[label+' '+hex,...Object.entries(overrides||{}).map(([i,h])=>'材质 #'+i+' '+h)].join('\n');
      button.onclick=()=>{previewKey=key==='custom'?'':key;paint();};
      swatches.append(button);
    }
    paint();
  }
  async function syncPalette(){
    try {
      const response=await fetch('/__proof/palette/'+source.id,{cache:'no-store'});
      if(!response.ok) throw Error();
      const next=await response.json();
      if(stopped) return;
      if(!offline && JSON.stringify(next)===JSON.stringify(palette) && colorLabel.textContent!=='读取配色…') return;
      offline=false;
      palette=next;
      drawPalette();
    }catch{
      if(!stopped){offline=true;paint();}
    }finally{
      if(!stopped) paletteTimer=setTimeout(syncPalette,30000);
    }
  }
  void syncPalette();
  const toggle=byId('proof-outline');
  const outline=new LineLoop(new BufferGeometry(),new LineBasicMaterial({color:0x00e8f5,toneMapped:false}));
  let selected, manualOutline=false,editing=false;
  function showOutline(enabled){
    outline.visible=enabled;
    bag?.showOutline(enabled);
    toggle.setAttribute('aria-pressed',String(enabled));
  }
  toggle.disabled=false;
  toggle.onclick=()=>{manualOutline=true;showOutline(!outline.visible);};
  showOutline(!builtIn);
  function drawBoundary(side,region) {
    const {center,x,y,z,part}=faces[side], [w,h]=region.board;
    outline.geometry.dispose();
    for(const child of [...outline.children]){child.geometry.dispose();outline.remove(child);}
    const line=ring=>new BufferGeometry().setFromPoints(ring.map(([u,v])=>
      center.clone().addScaledVector(x,(u-w/2)/1000).addScaledVector(y,(h/2-v)/1000).addScaledVector(z,.00065)));
    outline.geometry=line(region.outline);
    for(const hole of region.holes||[])outline.add(new LineLoop(line(hole),outline.material));
    part.add(outline);
    byId('filename').textContent=boundaryLabel(region.source)+'   '+region.size.join(' × ')+' mm';
    viewer.dataset.boundary=region.source;
  }
  function select(side,keepPose=false) {
    if(bagMode)display('');
    selected=side;
    drawBoundary(side,faces[side].region);
    for(const key of sides) byId('proof-'+key).setAttribute('aria-pressed',String(side===key));
    focus(faces[side],side,keepPose,editing);
  }
  for(const side of sides){
    const button=document.createElement('button');
    button.id='proof-'+side;
    button.textContent=mapped?faces[side].region.label:side==='front'?'正面':side==='back'?'背面':'小盒 '+side.slice(5);
    button.onclick=()=>select(side);
    document.querySelector('.proof-switch').append(button);
  }
  byId('reset').addEventListener('click',()=>bagMode?display(bagMode):select(first));
  const turnUpright=()=>{if(!bagMode && selected!==first) select(first,true);};
  byId('box-toggle').addEventListener('click',turnUpright,true);
  byId('openness').addEventListener('input',event=>{
    const value=event.target.value;
    turnUpright();
    event.target.value=value;
  },true);
  select(first);
  if(!builtIn && !source.site){
    const edit=byId('edit-front');
    edit.hidden=false;
    const form=document.createElement('form');
    form.id='front-window';
    form.hidden=true;
    form.innerHTML=`
      <div class="row"><strong>正面留白 · mm</strong><label><input type="checkbox" id="equal-margins">四边联动</label></div>
      <div class="margins">${['上','右','下','左'].map(label=>
        '<label>'+label+'<input type="number" min="0" max="1000" step="0.01" required></label>').join('')}</div>
      <div class="row"><output aria-live="polite"></output><button type="button">取消</button>
        <button type="submit" class="primary">另存模板</button></div>`;
    document.querySelector('.stage-bottom').prepend(form);
    const inputs=[...form.querySelectorAll('[type=number]')];
    const linked=byId('equal-margins'),save=form.querySelector('[type=submit]'),info=form.querySelector('output');
    const defaults=source.margins??[0,0,0,0];
    const values=()=>inputs.map(el=>el.valueAsNumber);
    function preview(){
      try{
        const margins=values();
        const next=margins.every(v=>v===0)?original:frontWindow(original,margins);
        drawBoundary('front',next);
        info.textContent=next.size.join(' × ')+' mm';
        info.dataset.error='false';
        save.disabled=JSON.stringify(next.outline)===JSON.stringify(faces.front.region.outline);
      }catch(error){
        info.textContent=error.message;
        info.dataset.error='true';
        save.disabled=true;
      }
    }
    let previousOutline,previousStatus;
    function setEditing(value){
      editing=value;
      viewer.classList.toggle('adjusting-front',value);
      modes.hidden=value||!bag;
      edit.setAttribute('aria-pressed',String(value));
      form.hidden=!value;
      if(value){
        previousOutline=outline.visible;
        previousStatus=status.textContent;
      }
      status.textContent=value?'设置正面':previousStatus;
      showOutline(value||previousOutline);
      for(const id of ['proof-outline','rotate','reset']) byId(id).disabled=value;
      for(const key of sides) byId('proof-'+key).disabled=value;
      select('front');
      if(value){
        inputs.forEach((el,i)=>el.value=defaults[i]);
        linked.checked=new Set(defaults).size===1;
        preview();
      }
    }
    form.oninput=event=>{
      if(linked.checked){
        const from=event.target===linked?inputs[0]:event.target;
        for(const input of inputs) if(input!==from) input.value=from.value;
      }
      preview();
    };
    edit.onclick=()=>setEditing(!editing);
    form.querySelector('[type=button]').onclick=()=>setEditing(false);
    form.onsubmit=async event=>{
      event.preventDefault();
      if(save.disabled) return;
      const margins=values();
      const fields=[edit,...form.querySelectorAll('input,button')];
      fields.forEach(el=>el.disabled=true);
      try {
        const id=await saveFront(source.id,margins);
        location.assign('?panel=proof&box='+id);
      }catch(error){
        fields.forEach(el=>el.disabled=false);
        info.dataset.error='true';
        info.textContent=error.message;
      }
    };
    const url=new URL(location.href);
    if(url.searchParams.get('edit')==='front'){
      url.searchParams.delete('edit');
      history.replaceState(null,'',url);
      setEditing(true);
    }
  }
  function update(){
    if(!current) return;
    const enabled=byId('proof-uv').checked;
    for(const plate of plates.concat(bag?.plates??[])) plate.set(byId('proof-grain').checked,
      enabled?current.uvHeight:0,enabled?current.uvGloss:0,byId('proof-art').checked);
  }
  for(const key of ['grain','uv','art']) byId('proof-'+key).onchange=update;
  async function poll(){
    if(stopped) return;
    try {
      if(editing) return;
      const response=await fetch('/__proof/state',{cache:'no-store'});
      if(!response.ok) throw Error('服务不可用');
      const state=await response.json();
      if(stopped||editing) return;
      if(!state) { status.textContent='等待 Illustrator 同步';return; }
      if(!followsModel(state,source.id)){status.textContent='仅看模型';return;}
      if(state.rev!==current?.rev){
        status.textContent='正在同步分版…';
        const keys=state.sides||sides;
        const keyFor=(side,i)=>mapped?faces[side].region.sheet:state.mode==='shared'&&i>=2?'inner1':side;
        if(sides.some((side,i)=>!keys.includes(keyFor(side,i))))
          throw Error('模型与画板不匹配');
        // Rebuild the bag as a pair, including the unchanged face when only one side changed.
        const bagChanged=state.bag && (!bag || state.mode!==current?.mode || state.bag.mode!==current?.bag?.mode ||
          state.grain!==current?.grain || state.bag.sheets.some(({id})=>!state.keys?.[id] || state.keys[id]!==current?.keys?.[id]));
        const sheets=await Promise.all(keys.map(async side=>{
          if(state.mode===current?.mode && state.keys?.[side] && state.keys[side]===current?.keys?.[side] && state.grain===current.grain &&
             (!side.startsWith('bag')||!bagChanged)) return null;
          const load=pass=>image('/__proof/'+state.rev+'/'+side+'-'+pass+'.png');
          const [art,manual,uv]=await Promise.all(['art','grain','uv'].map(load));
          return [art,manual,uv,await composeMultiply(manual,state.auto,load)];
        }));
        if(stopped||editing) return;
        const next=[];
        let nextBag;
        try { surfaces.forEach(({face,paper},i)=>{
          const key=keyFor(sides[i],i);
          const sheet=sheets[keys.indexOf(key)];
          const owner=sides.findIndex((side,j)=>keyFor(side,j)===key);
          const reuse=owner<i?next[owner].textures:null;
          next.push(sheet?makePlate(face,paper,sheet,state,reuse):plates[i]);
        });
          if(state.bag){
            nextBag=bagChanged?proofBag(bagContext,state.bag,new Map(keys.map((key,i)=>[key,sheets[i]])),state):bag;
          }
        }
        catch(error) { next.forEach((p,i)=>{if(p!==plates[i]) p.dispose();}); throw error; }
        surfaces.forEach(({face,geometry,paper,extra},i)=>{
          if(extra){extra.material=next[i].material;if(!extra.parent)face.part.add(extra);return;}
          face.part.geometry=geometry;
          face.part.material=[next[i].material,paper];
        });
        plates.forEach((p,i)=>{if(p!==next[i]) p.dispose();});
        plates=next;
        current=state;
        if(bag!==nextBag){
          const initial=!bag;
          if(bagMode&&!nextBag)select(first);
          bag?.dispose();
          bag=nextBag;
          modes.hidden=!bag;
          bag?.showOutline(outline.visible);
          if(bag && (initial||bagMode))display(bagMode||'both');
        }
        if(!manualOutline && !editing) showOutline(false);
        previewKey='';
        drawPalette();
        const uvInfo=byId('proof-uv').nextElementSibling;
        uvInfo.textContent=state.uvHeight.toFixed(2)+' mm · '+state.uvGloss+'%';
        uvInfo.title='厚度 '+state.uvHeight.toFixed(2)+' mm，光泽 '+state.uvGloss+'%';
        const hint=byId('proof-grain').nextElementSibling;
        const levels=state.auto?.map(v=>(v/100)+'%')||[];
        hint.textContent=levels.length>1?'自动 '+levels.length+' 档':levels.length?'自动 '+levels[0]:state.grain+'%';
        hint.title=(levels.length?'正片叠底 '+levels.join('、')+'；':'')+'手动底纹 '+state.grain+'%';
        update();
        viewer.dataset.proof=state.rev;
        viewer.dataset.design=state.mode||'shared';
      }
      status.textContent='已同步 '+new Date(Number(state.rev)).toLocaleTimeString('zh-CN',{hour12:false});
      status.dataset.ready='true';
    } catch(error) {
      status.title=error.message;
      status.textContent=current?'同步失败，保留上版':'暂未连接，重试中';
      status.dataset.ready='false';
    } finally { if(!stopped) timer=setTimeout(poll,1400); }
  }
  void poll();
  return ()=>{
    stopped=true;
    clearTimeout(timer);
    clearTimeout(paletteTimer);
    applyColors(null);
    bag?.dispose();modes.remove();
    outline.removeFromParent();
    outline.geometry.dispose();
    for(const child of outline.children)child.geometry.dispose();
    outline.material.dispose();
    plates.forEach(p=>p.dispose());
    for(const {face,original,geometry,paper,extra} of surfaces){
      extra?.removeFromParent();
      face.part.geometry=original;
      face.part.material=paper;
      geometry.dispose();
    }
  };
}
