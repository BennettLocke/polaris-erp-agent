const endpoint='/__proof/models';
const params=new URLSearchParams(location.search);
const pinned=params.get('box');
export const boundaryLabel=source=>({named:'模型轮廓',auto:'自动识别',manual:'手动留白'}[source]);
export async function saveFront(id,margins){
  const {token}=await (await fetch(endpoint,{cache:'no-store'})).json();
  const result=await fetch(endpoint+'/'+id+'/front',{method:'POST',
    headers:{'X-Proof-Token':token,'Content-Type':'application/json'},body:JSON.stringify(margins)});
  const data=await result.json();
  if(!result.ok || !data.id) throw Error(data.error||'模板保存失败');
  return data.id;
}
export async function studioModels(select,entries){
  try {
    const result=await fetch(endpoint,{cache:'no-store'});
    if(!result.ok || !result.headers.get('content-type')?.includes('application/json')) return;
    const {items}=await result.json();
    for(const {id,name} of items){
      if(entries[id]) continue;
      entries[id]={url:endpoint+'/'+id+'.glb',name:name+'.glb',pose:'closed'};
      select.add(new Option(name+' · '+id.slice(0,6),id),select.querySelector('[value=custom]'));
    }
  }catch{ /* The standalone lighting studio also works without a model service. */ }
}
export async function proofSource(){
  const selected=pinned || (await (await fetch('/__proof/state',{cache:'no-store'})).json())?.model;
  if(!selected || selected==='xiyue') return {id:'xiyue',name:'喜悦 · 半斤',url:'/models/xiyue-half.glb'};
  const {items}=await (await fetch(endpoint)).json();
  const source=items.find(item=>item.id===selected);
  if(!source) throw Error('本机未找到此模型，请重新导入原 GLB');
  return {...source,url:endpoint+'/'+source.id+'.glb'};
}
export function followsModel(state,id){
  const match=(state.model||'xiyue')===id;
  if(!match && !pinned) location.reload();
  return match;
}

export function bindProofLibrary(icons){
  const dialog=document.createElement('dialog');
  dialog.id='proof-library';
  dialog.setAttribute('aria-labelledby','models-title');
  dialog.innerHTML=`
    <div class="row"><strong id="models-title">本地模型库</strong><span class="spacer"></span>
      <button id="import-model" class="primary"><i data-lucide="upload"></i>导入 GLB</button>
      <input type="file" id="proof-file" accept=".glb" hidden>
      <button id="close-models" title="关闭" aria-label="关闭"><i data-lucide="x"></i></button>
    </div>
    <div id="model-list"></div>
    <div class="row"><span id="model-message" role="status"></span><span class="spacer"></span>
      <a href="?panel=proof">跟随 Illustrator</a></div>`;
  document.body.appendChild(dialog);
  const byId=id=>document.getElementById(id);
  const list=byId('model-list'), input=byId('proof-file'), add=byId('import-model'), message=byId('model-message');
  let token;
  function report(text,error=false){
    message.textContent=text;
    message.dataset.error=String(error);
  }
  async function refresh(selected){
    const result=await fetch(endpoint,{cache:'no-store'});
    if(!result.ok) throw Error('无法连接本地模型库');
    const data=await result.json();
    token=data.token;
    list.replaceChildren();
    for(const item of [{id:'xiyue',name:'喜悦 · 半斤',clips:3,regions:[
      {board:[350,223],size:[326,199]},{board:[350,223],size:[350,223]}]},...data.items]){
      const row=document.createElement('section');
      const details=document.createElement('div'),title=document.createElement('b');
      title.textContent=item.name;
      const badge=document.createElement('small');
      badge.textContent=(item.id==='xiyue'?'内置':item.id.slice(0,6))+' · '+item.clips+' 段动画';
      details.append(title,badge);
      for(const [i,r] of item.regions.entries()){
        const line=document.createElement('small');
        const label=r.label||['正面','背面'][i]||'小盒 '+(i-1);
        line.textContent=label+'  '+r.board.join(' × ')+' mm'+(String(r.board)!==String(r.size)?'  ·  可设计 '+r.size.join(' × ')+' mm':'')+
          (r.source?'  ·  '+boundaryLabel(r.source):'');
        details.appendChild(line);
      }
      if(item.site?.mode==='mapped'){
        const summary=document.createElement('small');
        summary.textContent='网站映射 · '+new Set(item.regions.map(r=>r.sheet)).size+' 张画板';
        details.append(summary);
      }else if(item.regions.length>2){
        const modes=document.createElement('small');
        modes.textContent=item.shared?'统一设计 3 张  /  独立设计 '+item.regions.length+' 张':'独立设计 '+item.regions.length+' 张';
        details.append(modes);
      }
      const view=document.createElement('a');
      view.href='?panel=proof&box='+item.id;
      view.textContent='查看模型';
      const actions=document.createElement('div');
      const light=document.createElement('a');
      light.href='?model='+item.id;
      light.textContent='调光';
      actions.append(view);
      if(item.id!=='xiyue' && !item.site){
        const edit=document.createElement('a');
        edit.href=view.href+'&edit=front';
        edit.textContent='设置正面';
        actions.append(edit);
      }
      actions.append(light);
      row.append(details,actions);
      list.append(row);
      if(selected===item.id) row.dataset.selected='true';
    }
    list.querySelector('[data-selected]')?.scrollIntoView({block:'nearest'});
    icons();
  }
  async function open(){
    dialog.showModal();
    report('读取中…');
    add.disabled=true;
    try {await refresh(pinned);report('');}
    catch(error){report(error.message,true);}
    finally{add.disabled=false;}
  }
  byId('close-models').onclick=()=>dialog.close();
  dialog.onclose=()=>{
    if(!params.has('models')) return;
    params.delete('models');
    history.replaceState(null,'','?'+params);
  };
  add.onclick=()=>input.click();
  input.onchange=async()=>{
    const file=input.files[0];input.value='';
    if(!file) return;
    add.disabled=true;report('正在识别设计区域…');
    try {
      const res=await fetch(endpoint,{method:'POST',headers:{'X-Proof-Token':token,'X-Model-Name':encodeURIComponent(file.name)},body:file});
      const imported=await res.json();
      if(!res.ok) throw Error(imported.error||'导入失败，请刷新后重试');
      await refresh(imported.id);
      report('已入库 · '+imported.regions.length+' 个设计区域');
    }catch(error){report(error.message,true);}
    finally{add.disabled=false;}
  };
  // Compatibility for bookmarks to the standalone import tool.
  icons();
  if(params.has('models')) void open();
}
