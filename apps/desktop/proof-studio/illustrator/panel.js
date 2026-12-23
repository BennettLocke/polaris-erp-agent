(() => {
  const $=id=>document.getElementById(id);
  const url='http://127.0.0.1:5188/?panel=proof';
  const cep=window.__adobe_cep__;
  let palette=null,boxId='',docModel='',sku='',loading,requestId=0,useDefault=true;
  const saved=new Map();
  let busy=false,doc='',modified=false,opened=false;
  const builtin={id:'xiyue',name:'喜悦 · 半斤',count:0,board:'350 × 223',shared:true};
  let models=[builtin],design='shared';
  const empty={id:'',name:'请选择网站盒型'};
  function options(){
    const select=$('box');
    select.options.length=0;
    for(const m of models){
      if(m.site || m.id===docModel)select.add(new Option(m.name,m.id));
    }
    if(!select.options.length)select.add(new Option(empty.name,''));
  }
  let docBag='',docDesign='',remote=null;
  function checkRevision(model){
    const note=$('site-note');
    const latest=remote?.find(item=>item.spuId===model?.spuId);
    const stale=!!(remote && model?.assetId && (!latest || latest.revision!==model.revision ||
      latest.assetId!==model.assetId || latest.sha256!==model.sha256));
    note.hidden=!stale;
    note.textContent=!stale?'':latest?'网站模板已更新至 V'+latest.revision+'，新稿请重新选盒':'网站已停用此模板，仅可编辑旧稿';
    for(const el of document.querySelectorAll('[data-action=new],[data-action=sample]'))el.disabled=busy||!model?.site||stale;
  }
  const bagMode=$('bag-mode');
  bagMode.onchange=()=>selectModel(boxId,design);
  function selectModel(id,mode){
    const model=models.find(m=>m.id===id && (m.site||m.id===docModel))||
      models.find(m=>m.site)||models.find(m=>m.id===docModel)||empty;
    $('box').value=model.id;
    checkRevision(model);
    $('box').disabled=busy||!model.id;
    $('bag-row').hidden=!model.id;
    if(!model.id){
      boxId=sku='';palette=loading=null;requestId++;
      $('color').value='';$('box').title='';
      $('design').hidden=$('bag-size').hidden=true;
      $('dimensions').textContent='';
      displayPalette('请从网站选盒');
      return;
    }
    if(boxId!==model.id){
      bagMode.value=model.id===docModel?docBag:'';
      boxId=model.id;
      sku='';
      useDefault=true;
      $('color').value='';
      palette=saved.get(boxId)||null;
      displayPalette('正在读取后台配色…');
      loadPalette();
    }
    $('box').title=model.name;
    design=model.mode==='mapped'?'mapped':model.shared&&model.mode!=='individual'?(mode||'shared'):'individual';
    const bag=bagMode.value;
    const total=(model.total||2+(design==='shared'?Math.min(1,model.count):model.count))+(bag==='shared'?1:bag?2:0);
    $('bag-add').hidden=!doc||docModel!==boxId||!bag||!!docBag||docDesign!==design;
    $('bag-size').hidden=!bag;
    if(bag){
      try{
        const r=sjBagRegion(model.bag,model.board.split(' × ').map(Number));
        $('bag-size').textContent='袋面 '+r.board.join(' × ')+' · 可设计 '+r.size.join(' × ')+' mm';
      }catch(e){$('bag-size').textContent=e.message;}
    }
    const faces=model.faceCount || (model.count?model.count+2:0);
    const inserts=model.count?' · 小盒 '+model.count+' 个 · '+model.small+' mm':'';
    $('dimensions').textContent=model.board+' mm · '+total+' 张画板'+(faces?' · '+faces+' 个设计面':'')+inserts;
    $('dimensions').title=model.count?'小盒 '+model.small+' mm · '+model.clips+' 段动画':'';
    $('design').hidden=model.count<2;
    for(const button of document.querySelectorAll('[data-design]')){
      button.setAttribute('aria-pressed',String(button.dataset.design===design));
      button.disabled=busy || (button.dataset.design==='shared' && (!model.shared||model.mode==='individual'));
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
      warning.textContent=errors.length?'画板缓存：'+errors.slice(0,2).join('；')+(errors.length>2?' 等 '+errors.length+' 项':''):'';
      warning.title=errors.join('\n');
      if(errors.length && !items.length) return;
      const byId=new Map(items.map(item=>[item.id,item]));
      const custom=Array.from(byId.values()).sort((a,b)=>a.name.localeCompare(b.name,'zh') || a.id.localeCompare(b.id));
      const next=[builtin,...custom];
      if(JSON.stringify(next)===JSON.stringify(models)) return;
      const previous=$('box').value;
      if(previous && previous!=='xiyue' && !byId.has(previous)){
        warning.hidden=false;
        warning.textContent='原选盒型不可用，请重新选择。'+warning.textContent;
      }
      models=next;
      options();
      selectModel(previous,previous&&byId.has(previous)?design:undefined);
    }).finally(()=>{refreshing=null;});
    return refreshing;
  }
  $('box').onchange=()=>{
    selectModel($('box').value);
    if(doc && docModel===boxId){modified=false;run('status');}
  };
  for(const button of document.querySelectorAll('[data-design]')) button.onclick=()=>selectModel($('box').value,button.dataset.design);
  function tone(){
    const color=$('color').value.trim().toUpperCase();
    const choices=palette?.colors||[];
    const matching=choices.filter(p=>p.hex===color);
    const preset=sku?choices.find(p=>p.key===sku):matching.length===1?matching[0]:null;
    const changed=!useDefault && sku && color && palette && preset?.hex!==color;
    if(preset && !changed){
      sku=preset.key;
      $('color').value=preset.hex;
    }
    $('tone').textContent=preset?preset.label:color?'自定':'';
    const info=$('palette-info');
    if(palette && !info.dataset.notice){
      info.textContent=changed?'网站配色已变更，稿件保持原色':(preset?.code||palette.productCode)+' · 后台配色';
    }
    for(const b of $('swatches').children) b.setAttribute('aria-pressed',String(b.dataset.key===sku));
  }
  function displayPalette(notice='',error=false){
    const info=$('palette-info');
    info.dataset.notice=notice;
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
        sku=key;$('color').value=hex;useDefault=false;tone();modified=true;
        if(doc && docModel===boxId) run('apply');
      };
      $('swatches').appendChild(button);
    }
    tone();
  }
  function loadPalette(){
    if(!boxId)return;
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
        if(seq!==requestId)return;
        website.offline();
        displayPalette(palette?'暂用上次配色 · 请重新连接网站':'配色不可用，请点击上方「连接网站」',true);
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
    if(['new','sample','appendBag'].includes(action)) args.push($('box').value,design,sku,bagMode.value);
    else if(sku && ['apply','save','preview'].includes(action)) args.push('','',sku);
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
    if(creating && !models.some(m=>m.id===boxId && m.site))return message('请从网站选盒',true);
    if(action==='preview'&&!doc)return message('请先新建或打开打样稿',true);
    if(doc && docModel!==boxId && !creating && !['open','status'].includes(action)) return message('已切换盒型，请新建或切回当前稿件的盒型',true);
    const requested=$('box').value;
    lock(true);
    const timer=action==='preview'?progress():undefined;
    try {
      if(action==='status'||action==='open') await refreshModels();
      else if(refreshing) await refreshing;
      if((action==='new'||action==='sample') && requested!==$('box').value) return message('盒型已变化，请重新选择',true);
      if(action==='preview' || creating){
        await website.ensure();
        if(!loading&&!palette)loadPalette();
        if(loading&&!$('color').value)await loading;
      }
      if(!['open','mark','status','boundary'].includes(action) && !/^#[0-9a-f]{6}$/i.test($('color').value.trim())) return message('请输入盒色，例如 #C11515',true);
      if(action!=='status') message(['preview','sample','new','open'].includes(action)?'正在同步画板…':'正在处理…');
      const result=await invoke(action,mode);
      if(result==='CANCEL') return message('已取消');
      const [code,color,grain,gloss,msg,rev,name,token,height,modelId,layout,key,bag]=result.split('|');
      if(code!=='OK'){
        if(action==='status'){
          $('doc').textContent='未打开打样稿';
          const previous=boxId;
          doc='';docModel='';docBag='';docDesign=''; modified=false;
          options();selectModel(previous,models.some(m=>m.id===previous&&m.site)?design:undefined);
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
      docModel=modelId||'xiyue';
      docBag=bag||'';
      docDesign=layout;
      if(switched || ['open','new','sample','preview'].includes(action)){
        options();selectModel(docModel,layout);
      }
      if(switched||creating||action==='appendBag'||action==='open')bagMode.value=docBag;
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
  $('browser').onclick=async()=>{
    lock(true);
    try{await website.ensure();loadPalette();showPreview();}
    catch(e){message(e.message,true);}
    finally{lock(false);}
  };
  const website=proofWebsite(cep,async ({id,mode,name})=>{
    if(refreshing) await refreshing;
    await refreshModels(true);
    if(!models.some(m=>m.id===id&&m.site)) throw Error('网站画板读取失败，请重新选盒');
    const same=boxId===id;
    selectModel(id,mode);
    if(same) loadPalette();
    if(loading) await loading;
    message(name+' · 已选用');
  },lock,loadPalette,
    items=>{remote=items;checkRevision(models.find(m=>m.id===boxId));});
  if($('show-publish')&&typeof website==='function'){
    let ready,order,source,pending;
    const mode=$('publish-mode');
    const receiptKey=()=> 'sj:design-test:'+source.doc.split(':').pop();
    function close(){
      $('publish-pane').hidden=true;
      document.body.classList.remove('publishing');
      pending=order=ready=source=null;
    }
    function form(){
      const update=mode.value==='update';
      $('lookup-row').hidden=mode.value==='new';
      $('customer').readOnly=update;
      $('order-hint').textContent=!order||mode.value==='new'?'':order.orderNo+' · V'+order.versionNo+
        (update?' · 原分享将显示新版本':' · 原单不变');
      $('commit').textContent=update&&order?'发布 V'+(order.versionNo+1):'确认发布';
      if(order&&mode.value!=='new'){
        $('customer').value=order.customer;
        $('internal').value=order.internalName;
        $('title').value=order.title;
      }
    }
    async function lookup(){
      order=null;
      form();
      const row=await website({action:'lookup',number:$('order-number').value.trim()});
      order=row;
      form();
    }
    const task=fn=>async()=>{
      if(busy)return;
      lock(true);
      try{await fn();}catch(e){message(e.message||'网站连接失败',true);}
      finally{lock(false);}
    };
    $('show-publish').onclick=task(async()=>{
      if(!doc||docModel!==boxId||!sku)throw Error('请用测试站盒型创建文档并选择网站颜色');
      if(docBag!==bagMode.value||docDesign!==design)throw Error('请选择当前稿件的画板模式，或先追加提袋');
      source={doc,model:boxId,sku,hex:$('color').value,bag:docBag,design:docDesign};
      message('正在核对网站配置…');
      ready=await website({action:'prepare',model:boxId,skuKey:sku,hex:source.hex});
      $('publish-summary').textContent=[ready.box,ready.color,ready.designer,
        docBag==='individual'?'提袋正反独立':docBag?'提袋正反共用':'不加提袋'].join(' · ');
      let record;
      try{record=JSON.parse(localStorage.getItem(receiptKey())||'null');}catch{}
      mode.value=record?'update':'new';
      $('customer').value=$('internal').value=$('title').value='';
      $('order-number').value=record?.orderNo||'';
      $('publish-pane').hidden=false;
      document.body.classList.add('publishing');
      form();
      message('仅发布当前稿的预览分版');
      if(record){
        await lookup();
        if(order.versionId!==record.versionId){
          order=null;form();
          throw Error('网站已有新版本，请核对后重新查找，或另存新单');
        }
      }
    });
    $('close-publish').onclick=()=>{close();message('已取消');};
    mode.onchange=form;
    $('order-number').oninput=()=>{order=null;form();};
    $('lookup').onclick=task(async()=>{await lookup();message('已读取原单');});
    $('commit').onclick=task(async()=>{
      if(!ready||doc!==source.doc||boxId!==source.model||sku!==source.sku||$('color').value!==source.hex)
        throw Error('文档或颜色已变更，请重新确认');
      const fields={action:mode.value,customer:$('customer').value.trim(),internalName:$('internal').value.trim(),title:$('title').value.trim()};
      if(!fields.customer||!fields.internalName||!fields.title)throw Error('请填写客户、内部名称和对外标题');
      if(mode.value==='update'){
        if(!order)throw Error('请先查找并核对原单');
        Object.assign(fields,{orderId:order.orderId,baseVersionId:order.versionId});
      }
      if(pending&&JSON.stringify(fields)!==JSON.stringify(pending.fields))throw Error('重试请保留原内容；如需修改请取消后重新发布');
      if(!pending){
        if(mode.value==='clone'&&!order)throw Error('请先查找原单，或选择新建设计单');
        message('正在重新导出当前画板…');
        const [ok,err,,,,rev,,identity,,model,layout,key,bag='']=(await invoke('preview')).split('|');
        if(ok!=='OK'||identity!==source.doc||model!==source.model||key!==source.sku||bag!==source.bag||layout!==source.design||!rev)
          throw Error(ok==='ERR'?err:'导出信息不符，请重新发布');
        const requestId=Array.from(crypto.getRandomValues(new Uint32Array(4))).join('-');
        pending={action:'publish',fields,model,rev,requestId,catalogVersion:ready.catalogVersion};
      }
      message('正在校验并发布到测试站…');
      $('commit').textContent='重试上次发布';
      const result=await website(pending);
      if(!result?.orderNo||!result.versionId)throw Error('未收到发布确认，请重试');
      try{localStorage.setItem(receiptKey(),JSON.stringify({orderNo:result.orderNo,versionId:result.versionId}));}catch{}
      close();
      message('已发布 '+result.orderNo+' · V'+result.versionNo);
    });
  }
  const refresh=()=>{website.sync();run('status');};
  window.addEventListener('focus',refresh);
  document.querySelector('[data-action=status]').onclick=refresh;
  if(cep){
    website.sync();
    const sync=setInterval(website.sync,2500);
    window.addEventListener('unload',()=>clearInterval(sync));
    const timer=setInterval(()=>{
      if(!document.hidden && !busy) void refreshModels(false);
    },2500);
    window.addEventListener('unload',()=>clearInterval(timer));
  }
  selectModel('');
  run('status');
})();
