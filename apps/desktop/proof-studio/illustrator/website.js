function proofWebsite(cep,choose,lock,refreshPalette,catalogChanged){
  const $=id=>document.getElementById(id);
  const url='http://127.0.0.1:5188/__proof/website';
  const launcher=null;
  const connect=$('connect');
  let items=[],working=false,background,starting,next=0,delay=5000;
  function status(state){
    connect.dataset.state=state;
    connect.querySelector('span').textContent=({
      connecting:'连接中…',online:'已连接',login:'登录网站',offline:'连接网站'
    })[state];
    connect.title=state==='online'?'重新连接并刷新网站配色':'连接网站并刷新配色';
  }
  function info(text,error=false){
    $('site-info').textContent=text;
    $('site-info').className=error?'error':'';
  }
  function expand(open){
    $('site').hidden=!open;
    $('site-toggle').setAttribute('aria-expanded',String(open));
    $('site-password').value='';
  }
  async function send(body){
    const controller=new AbortController();
    const timer=body.action==='ready'?setTimeout(()=>controller.abort(),1800):undefined;
    try {
      const res=await fetch(url,{method:'POST',body:JSON.stringify(body),cache:'no-store',
        redirect:'error',signal:controller.signal});
      if(res.status>=500 || res.status===404) throw Error('预览服务版本不匹配');
      return await res.json();
    }finally{clearTimeout(timer);}
  }
  function bridge(start){
    return starting??=connectBridge(start).finally(()=>{starting=null;});
  }
  async function connectBridge(start){
    let ready;
    try{ready=await send({action:'ready'});}
    catch(e){
      if(!start || !(e instanceof TypeError))throw e;
      if(!launcher || !window.cep?.process?.createProcess)throw Error('请先启动配套预览服务，再点连接网站');
      info('正在启动预览服务…');
      const process=window.cep.process.createProcess(...launcher);
      if(process.err || process.data<=0)throw Error('无法启动预览服务，请检查插件安装');
      const deadline=Date.now()+11000;
      while(!ready&&Date.now()<deadline){
        await new Promise(resolve=>setTimeout(resolve,300));
        try{ready=await send({action:'ready'});}catch(error){if(!(error instanceof TypeError||error.name==='AbortError'))throw error;}
      }
      if(!ready)throw Error('启动超时，请检查本机 '+new URL(url).port+' 端口后重试');
    }
    if(ready?.ready!==true || !!ready.designTest!==(new URL(url).port==='5298'))
      throw Error('预览服务与当前面板不匹配，未连接');
    if(ready.designTest && ready.adminLogin!==true)
      throw Error('请重启本地预览服务，再使用网站管理员账号登录');
    $('show-publish').hidden=!ready.designTest;
    return ready;
  }
  function render(){
    const text=$('site-query').value.trim().toLowerCase();
    const list=$('site-list');
    list.textContent='';
    for(const item of items){
      if(![item.title,...item.codes].some(x=>x.toLowerCase().includes(text))) continue;
      const button=document.createElement('button');
      const details=document.createElement('small');
      button.textContent=item.codes[0]+' '+item.title;
      const inner=item.boards.length-2;
      details.textContent=item.mode==='mapped'?item.boards.length+' 个设计面 · '+item.sheets+' 张画板 · V'+item.revision:item.boards[0].join(' × ')+' mm'+(inner?' · '+inner+' 个小盒':'')+' · V'+item.revision;
      button.appendChild(details);
      button.title='选用 '+item.title;
      button.onclick=()=>run('import',item);
      list.appendChild(button);
    }
    info(list.children.length?'':text?'没有匹配的盒型':'暂无已启用的打样模型');
  }
  async function request(body,start=false){
    if(background && body.action!=='sync')await background;
    if(!cep?.getSystemPath || !window.cep?.fs?.readFile) throw Error('请在 Illustrator 面板中使用网站选盒');
    const ready=await bridge(start);
    if(body.action==='capabilities')return ready;
    const root=decodeURI(cep.getSystemPath('userData')).replace(/^file:\/\/\//i,'').replace(/\\/g,'/').replace(/\/$/,'');
    const file=window.cep.fs.readFile(root+'/SJBZ-Proof/website-key.txt');
    if(file.err || !/^[a-f0-9]{64}$/.test(file.data)) throw Error('本地服务未连接，请重试');
    const data=await send({...body,key:file.data});
    if(data.login)status('login');
    if(data.error && !(data.login && start))throw Error(data.error);
    return data;
  }
  function updateList(data){
    const login=!!data.login;
    status(login?'login':'online');
    $('site-auth').hidden=!login;
    $('site-search').hidden=login;
    items=data.items||[];
    catalogChanged(login?null:items);
    if(login){
      $('site-list').textContent=''; $('site-query').value='';
      info(data.error||'',!!data.error);
    }else render();
    if(!document.body.classList.contains('publishing'))refreshPalette();
    delay=5000;
    next=Date.now()+30000;
  }
  request.sync=()=>{
    if(!cep||working||background||Date.now()<next||document.hidden||
       document.body.matches('.busy,.publishing'))return;
    if(connect.dataset.state!=='online')status('connecting');
    background=request({action:'sync'},true).then(data=>{
      if(!data.login&&!Array.isArray(data.items))throw Error('网站未返回盒型列表');
      if(!working)updateList(data);
    }).catch(()=>{
      if(!working)status('offline');
      next=Date.now()+delay;
      delay=Math.min(delay*2,60000);
    }).finally(()=>{background=null;});
  };
  async function run(action,item){
    if(working)return;
    working=true;
    lock(true);
    status('connecting');
    info(action==='import'?'正在校验模型和画板…':'正在连接北极星…');
    try{
      const body={action};
      if(action==='login'){
        body.username=$('site-user').value.trim();
        body.password=$('site-password').value;
      }
      if(item) Object.assign(body,{assetId:item.assetId,spuId:item.spuId,sha256:item.sha256,revision:item.revision});
      $('site-password').value='';
      const data=await request(body,true);
      if(action==='logout'||data.login){
        updateList({...data,login:true});
        return;
      }
      if(data.id){
        status('online');
        await choose(data);
        expand(false);
      } else if(data.items){
        updateList(data);
      }else{
        throw Error('网站未返回盒型列表，请重试');
      }
    }catch(error){
      status('offline');
      info(error instanceof TypeError?'预览服务未连接，请重试':error.message,true);
    }finally{$('site-password').value='';working=false;lock(false);}
  }
  connect.onclick=()=>{expand(true);run('list');};
  $('site-toggle').onclick=()=>{
    expand($('site').hidden);
    if(!$('site').hidden) run('list');
  };
  $('site-query').oninput=render;
  $('site-reload').onclick=()=>run('list');
  $('site-logout').onclick=()=>run('logout');
  $('site-login').onclick=()=>run('login');
  $('site-password').onkeydown=e=>{if(e.key==='Enter'&&!$('site-login').disabled) run('login');};
  request.ensure=()=>bridge(true);
  request.offline=()=>{if(!working)status('offline');};
  return request;
}
