function proofWebsite(cep,choose,lock){
  const $=id=>document.getElementById(id);
  const url='http://127.0.0.1:5188/__proof/website';
  let items=[];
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
    // A local capability is read through CEP, never a URL or browser storage.
    const res=await fetch(url,{method:'POST',body:JSON.stringify(body),cache:'no-store',redirect:'error'});
    if(res.status>=500 || res.status===404) throw Error('请启动新版本地预览服务');
    return res.json();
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
  async function request(body){
    if(!cep?.getSystemPath || !window.cep?.fs?.readFile) throw Error('请在 Illustrator 面板中使用网站选盒');
    const ready=await send({action:'ready'});
    if(body.action==='capabilities')return ready;
    const root=decodeURI(cep.getSystemPath('userData')).replace(/^file:\/\/\//i,'').replace(/\\/g,'/').replace(/\/$/,'');
    const file=window.cep.fs.readFile(root+'/SJBZ-Proof/website-key.txt');
    if(file.err || !/^[a-f0-9]{64}$/.test(file.data)) throw Error('本地服务未连接，请重试');
    const data=await send({...body,key:file.data});
    if(data.error)throw Error(data.error);
    return data;
  }
  async function run(action,item){
    lock(true);
    info(action==='import'?'正在校验模型和画板…':'正在连接北极星…');
    try{
      if(!cep?.getSystemPath || !window.cep?.fs?.readFile) throw Error('请在 Illustrator 面板中使用网站选盒');
      await send({action:'ready'});
      const root=decodeURI(cep.getSystemPath('userData')).replace(/^file:\/\/\//i,'').replace(/\\/g,'/').replace(/\/$/,'');
      const file=window.cep.fs.readFile(root+'/SJBZ-Proof/website-key.txt');
      if(file.err || !/^[a-f0-9]{64}$/.test(file.data)) throw Error('本地服务未连接，请重试');
      const body={action,key:file.data};
      if(action==='login'){
        body.username=$('site-user').value.trim();
        body.password=$('site-password').value;
      }
      if(item) Object.assign(body,{assetId:item.assetId,spuId:item.spuId,sha256:item.sha256,revision:item.revision});
      $('site-password').value='';
      const data=await send(body);
      if(action==='logout'||data.login){
        $('site-auth').hidden=false;
        $('site-search').hidden=true;
        items=[]; $('site-list').textContent=''; $('site-query').value='';
        info('');
      }
      if(data.error) throw Error(data.error);
      if(data.id){
        await choose(data);
        expand(false);
      } else if(data.items){
        $('site-auth').hidden=true;
        $('site-search').hidden=false;
        items=data.items;
        render();
      }
    }catch(error){
      info(error instanceof TypeError?'请确认本地预览服务已启动':error.message,true);
    }finally{$('site-password').value='';lock(false);}
  }
  $('site-toggle').onclick=()=>{
    expand($('site').hidden);
    if(!$('site').hidden) run('list');
  };
  $('site-query').oninput=render;
  $('site-reload').onclick=()=>run('list');
  $('site-logout').onclick=()=>run('logout');
  $('site-login').onclick=()=>run('login');
  $('site-password').onkeydown=e=>{if(e.key==='Enter') run('login');};
  return request;
}
