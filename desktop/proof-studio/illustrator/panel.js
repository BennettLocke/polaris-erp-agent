(() => {
  const $=id=>document.getElementById(id);
  const url='http://127.0.0.1:5188/?panel=proof';
  const cep=window.__adobe_cep__;
  let palette=null,boxId='',docModel='',sku='',loading,requestId=0,useDefault=true;
  const saved=new Map();
  let busy=false,doc='',modified=false,opened=false;
  const builtin={id:'xiyue',name:'喜悦 · 半斤',count:0,board:'350 × 223',shared:true};
  let models=[builtin],design='shared';
  function selectModel(id,mode){
    const model=models.find(m=>m.id===id)||builtin;
    $('box').value=model.id;
    if(boxId!==model.id){
      boxId=model.id;
      sku='';
      useDefault=true;
      $('color').value='';
      palette=saved.get(boxId)||null;
      displayPalette('正在读取后台配色…');
      loadPalette();
    }
    $('box').title=model.name;
    design=model.mode==='mapped'?'mapped':model.shared?(mode||model.mode||'shared'):'individual';
    const total=model.total||2+(design==='shared'?Math.min(1,model.count):model.count);
    $('dimensions').textContent=model.board+' mm · '+total+' 张画板'+(model.faceCount?' · '+model.faceCount+' 个设计面':model.count?' · '+model.count+' 个小盒':'');
    $('dimensions').title=model.count?'小盒 '+model.small+' mm · '+model.clips+' 段动画':'';
    $('design').hidden=model.count<2;
    for(const button of document.querySelectorAll('[data-design]')){
      button.setAttribute('aria-pressed',String(button.dataset.design===design));
      button.disabled=busy || (button.dataset.design==='shared' && !model.shared);
    }
  }
  const readCatalog=proofCatalog(cep);
  let refreshing;
  async function refreshModels(force=true){
    if(refreshing) return refreshing;
    refreshing=readCatalog(force).then(result=>{
      if(!result) return;
      const {items,errors}=result;
      const warning=$('catalog-error');
      warning.hidden=!errors.length;
      warning.textContent=errors.length?'模型库：'+errors.slice(0,2).join('；')+(errors.length>2?' 等 '+errors.length+' 项':''):'';
      warning.title=errors.join('\n');
      if(errors.length && !items.length) return;
      const byId=new Map(items.map(item=>[item.id,item]));
      const custom=Array.from(byId.values()).sort((a,b)=>a.name.localeCompare(b.name,'zh') || a.id.localeCompare(b.id));
      const next=[builtin,...custom];
      if(JSON.stringify(next)===JSON.stringify(models)) return;
      const previous=$('box').value;
      if(previous!=='xiyue' && !byId.has(previous)){
        warning.hidden=false;
        warning.textContent='原选盒型不可用，请重新选择。'+warning.textContent;
      }
      models=next;
      const labels=new Set(),duplicates=new Set();
      for(const {name} of models){
        if(labels.has(name)) duplicates.add(name);
        labels.add(name);
      }
      $('box').options.length=0;
      for(const m of models) $('box').add(new Option(m.name+(duplicates.has(m.name)?' · '+m.id.slice(0,6):''),m.id));
      selectModel(previous,design);
    }).finally(()=>{refreshing=null;});
    return refreshing;
  }
  $('box').onchange=()=>{
    selectModel($('box').value);
    if(doc && docModel===boxId){modified=false;run('status');}
  };
  for(const button of document.querySelectorAll('[data-design]')) button.onclick=()=>selectModel($('box').value,button.dataset.design);
  $('library').onclick=()=>{
    const link=url+'&models=1';
    if(window.cep?.util?.openURLInDefaultBrowser) window.cep.util.openURLInDefaultBrowser(link);
    else message(link,true);
  };
  function tone(){
    const color=$('color').value.trim().toUpperCase();
    const choices=palette?.colors||[];
    const matching=choices.filter(p=>p.hex===color);
    const preset=sku?choices.find(p=>p.key===sku):matching.length===1?matching[0]:null;
    if(preset){
      sku=preset.key;
      $('color').value=preset.hex;
    }
    $('tone').textContent=preset?preset.label:color?'自定':'';
    for(const b of $('swatches').children) b.setAttribute('aria-pressed',String(b.dataset.key===sku));
  }
  function displayPalette(notice='',error=false){
    const info=$('palette-info');
    info.textContent=notice || (palette?palette.productCode+' · 后台配色':'未匹配到后台配色');
    info.className=error?'error':'';
    $('swatches').textContent='';
    if(useDefault && palette) sku=palette.defaultKey;
    for(const {key,label,hex,overrides} of palette?.colors||[]){
      const button=document.createElement('button');
      button.title=[label+'  '+hex,...Object.entries(overrides).map(([i,h])=>'材质 #'+i+'  '+h)].join('\n');
      button.setAttribute('aria-label',label);
      button.style.backgroundColor=hex; button.dataset.hex=hex; button.dataset.key=key;
      button.disabled=busy;
      button.onclick=()=>{
        sku=key;useDefault=false;tone();modified=true;
        if(doc && docModel===boxId) run('apply');
      };
      $('swatches').appendChild(button);
    }
    tone();
  }
  function loadPalette(){
    const id=boxId,seq=++requestId;
    const controller=new AbortController();
    const timer=setTimeout(()=>controller.abort(),18000);
    loading=fetch('http://127.0.0.1:5188/__proof/palette/'+id,{signal:controller.signal,cache:'no-store'})
      .then(r=>{if(!r.ok) throw Error();return r.json();})
      .then(data=>{
        if(seq!==requestId) return;
        if(data && !Array.isArray(data.colors)) throw Error();
        saved.set(id,data);
        palette=data;
        displayPalette();
      }).catch(()=>{
        if(seq===requestId) displayPalette(palette?'后台暂不可用 · 沿用上次配色':'未连接配色服务，请启动本地预览',true);
      }).finally(()=>{clearTimeout(timer);if(seq===requestId) loading=null;});
  }
  function message(text,error=false){
    $('status').className=error?'error':'';
    $('status').textContent=text;
  }
  function showPreview(){
    if(!window.cep?.util?.openURLInDefaultBrowser) return message(url,true);
    window.cep.util.openURLInDefaultBrowser(url);
    opened=true;
  }
  function lock(value){
    busy=value;
    document.body.classList.toggle('busy',value);
    for(const el of document.querySelectorAll('input,button,select')) el.disabled=value;
    if(!value) selectModel($('box').value,design);
  }
  function displayValue(input){
    const value=input.id==='uvHeight'?(input.value/100).toFixed(2)+' mm':input.value+'%';
    input.nextElementSibling.value=value;
    input.setAttribute('aria-valuetext',value);
  }
  function invoke(action,mode=''){
    const args=[action,$('color').value.trim(),$('grain').value,$('uvGloss').value,mode,doc,$('uvHeight').value];
    if(action==='new'||action==='sample') args.push($('box').value,design);
    if(sku && ['new','sample','apply','save','preview'].includes(action)){
      if(args.length===7) args.push('','');
      args.push(sku);
    }
    return new Promise(resolve=>cep.evalScript('SJBZProof.call('+args.map(v=>JSON.stringify(v)).join(',')+')',resolve));
  }
  function progress(){
    try {
      if(!window.cep?.fs?.readFile || !cep.getSystemPath) return;
      const path=decodeURI(cep.getSystemPath('userData')).replace(/^file:\/\/\//,'')+'/SJBZ-Proof/progress.txt';
      const read=()=>window.cep.fs.readFile(path).data?.replace(/^\uFEFF/,'');
      const previous=read()?.split('|')[0];
      return setInterval(()=>{
        const [rev,step,total]=(read()||'').split('|');
        if(rev && rev!==previous && Number(total)>0) message('正在同步分版 '+step+' / '+total);
      },160);
    } catch { return undefined; }
  }
  async function run(action,mode){
    if(busy) return;
    if(!cep) return message('请在 Illustrator 中打开面板',true);
    const creating=action==='new'||action==='sample';
    if(doc && docModel!==boxId && !creating && !['open','status'].includes(action)) return message('已切换盒型，请新建或切回当前稿件的盒型',true);
    const requested=$('box').value;
    lock(true);
    const timer=action==='preview'?progress():undefined;
    try {
      if(action==='status'||action==='open') await refreshModels();
      else if(refreshing) await refreshing;
      if((action==='new'||action==='sample') && requested!==$('box').value) return message('盒型已变化，请重新选择',true);
      if(creating && loading && !$('color').value) await loading;
      if(!['open','mark','status','boundary'].includes(action) && !/^#[0-9a-f]{6}$/i.test($('color').value.trim())) return message('请输入盒色，例如 #C11515',true);
      if(action!=='status') message(['preview','sample','new','open'].includes(action)?'正在同步画板…':'正在处理…');
      const result=await invoke(action,mode);
      if(result==='CANCEL') return message('已取消');
      const [code,color,grain,gloss,msg,rev,name,token,height,modelId,layout,key]=result.split('|');
      if(code!=='OK'){
        if(action==='status'){
          $('doc').textContent='未连接打样文档';
          doc='';docModel=''; modified=false;
          if(code!=='ERR') return message('脚本未连接，请重开面板',true);
          if(/模型|模板|轮廓|画板/.test(color)) return message(color,true);
          return message('新建或打开礼盒打样');
        }
        if(code==='ERR' && color.startsWith('当前文件已切换')) {
          lock(false);
          await run('status');
          return message('已切换文档，请重新执行操作',true);
        }
        return message(code==='ERR'?color:'脚本未连接，请重开面板',true);
      }
      if(action==='status' && token===doc && (modified || boxId!==docModel)) return;
      const switched=token!==doc;
      if(switched || ['open','new','sample','preview'].includes(action)) selectModel(modelId,layout);
      docModel=modelId||'xiyue';
      if(!['mark','boundary'].includes(action) || token!==doc){
        useDefault=false;sku=key||'';
        $('color').value=color;
        $('uvGloss').value=gloss; $('uvHeight').value=height; $('grain').value=grain;
        for(const input of document.querySelectorAll('input[type=range]')) displayValue(input);
        tone();
        modified=false;
      }
      doc=token;
      $('doc').textContent=decodeURIComponent(name);
      if(action!=='status' || switched) message(msg||'已连接打样文档');
      if(rev && !opened) showPreview();
    } catch(e){message(e.message,true);}
    finally {clearInterval(timer);lock(false);}
  }
  for(const button of document.querySelectorAll('[data-action]')) button.onclick=()=>run(button.dataset.action,button.dataset.mode);
  for(const input of document.querySelectorAll('input[type=range]')){
    input.oninput=()=>{modified=true;displayValue(input);};
    input.onchange=()=>{if(doc) run('apply');};
  }
  $('color').oninput=()=>{modified=true;useDefault=false;sku='';tone();};
  $('color').onkeydown=e=>{if(e.key==='Enter' && doc) run('apply');};
  $('browser').onclick=showPreview;
  proofWebsite(cep,async ({id,mode,name})=>{
    if(refreshing) await refreshing;
    await refreshModels(true);
    if(!models.some(m=>m.id===id)) throw Error('本地画板读取失败，请刷新模型库');
    const same=boxId===id;
    selectModel(id,mode);
    if(same) loadPalette();
    if(loading) await loading;
    message(name+' · 已选用');
  },lock);
  const refresh=()=>{if(!busy && !loading) loadPalette();run('status');};
  window.addEventListener('focus',refresh);
  document.querySelector('[data-action=status]').onclick=refresh;
  if(cep){
    const sync=setInterval(()=>{if(!document.hidden && !busy && !loading) loadPalette();},30000);
    window.addEventListener('unload',()=>clearInterval(sync));
    const timer=setInterval(()=>{
      if(!document.hidden && !busy) void refreshModels(false);
    },2500);
    window.addEventListener('unload',()=>clearInterval(timer));
  }
  selectModel('xiyue');
  run('status');
})();
