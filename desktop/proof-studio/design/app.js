import {createIcons,PackageOpen,LogOut,ChevronLeft,ChevronRight,Search,Box,X,RotateCcw,RefreshCw} from 'lucide';
import {adminLogin} from './admin-login.js';
createIcons({icons:{PackageOpen,LogOut,ChevronLeft,ChevronRight,Search,Box,X,RotateCcw,RefreshCw}});
const $=q=>document.querySelector(q), dialog=$('dialog');
const date=d=>new Date(d).toLocaleString('zh-CN',{hour12:false});
let page=1,detail,view,seq=0,rows=0;
function node(parent,tag,label){
  const el=document.createElement(tag);
  if(label!==undefined)el.textContent=label;
  parent.append(el);
  return el;
}
function clear(){
  seq++;
  view?.dispose();view=null;
  $('#stage').replaceChildren();
  $('#controls').hidden=$('#restore').hidden=true;
}
function login(show){
  $('#login').hidden=!show;
  $('main').hidden=$('#logout').hidden=show;
  if(show){dialog.close();clear();$('tbody').replaceChildren();detail=null;rows++;}
}
async function api(path,body={}){
  const r=await fetch('./api/'+path,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body),redirect:'error'});
  if(r.status===401||r.status===403)login(true);
  const j=await r.json();
  if(j.code!==0)throw Error(j.msg||'加载失败');
  return j.data;
}
function guard(fn){
  return async e=>{
    $('#error').hidden=true;
    try{await fn(e);}catch(err){
      if(dialog.open)dialog.close();
      $('#error').hidden=false;$('#error').textContent=err.message;
    }
  };
}
async function list(){
  const token=++rows;
  const designer=$('#designer').value;
  const result=await api('design/list',{page,pageSize:12,keyword:$('#query').value,designer,status:$('#status').value});
  if(rows!==token)return;
  login(false);
  $('#designer').replaceChildren(new Option('全部设计师',''),...result.designers.map(v=>new Option(v,v)));
  $('#designer').value=designer;
  $('#count').textContent=result.total+' 单';
  $('#empty').hidden=!!result.total;
  $('tbody').replaceChildren();
  for(const o of result.items){
    const row=node($('tbody'),'tr'),first=node(row,'td');
    const thumb=node(first,'img');thumb.alt='';thumb.loading='lazy';thumb.src=o.thumbnail.url;
    const title=node(first,'span',o.internalName);node(title,'small',o.orderNo);
    node(row,'td',o.customer);
    node(node(row,'td',o.boxLabel+' · '+o.color),'small',o.productCode);
    node(row,'td',o.designer);
    node(row,'td','V'+o.versionNo);
    node(row,'td',o.status==='disabled'?'已停用':'已发布');
    node(row,'td',date(o.updatedAt));
    const open=guard(()=>show(o.orderId));
    node(node(row,'td'),'button','查看').onclick=open;
    thumb.onclick=open;
  }
  const pages=Math.max(1,Math.ceil(result.total/12));
  $('#page').textContent=page+' / '+pages;
  $('#prev').disabled=page<=1;$('#next').disabled=page>=pages;
}
async function show(orderId,versionId){
  clear();
  const ticket=seq;
  const result=await api('design/detail',{orderId,versionId});
  if(ticket!==seq)return;
  detail=result;
  const {manifest:m,history,order}=detail;
  $('#name').textContent=m.title+' · V'+m.versionNo;
  const sheets=$('#sheets'),bag=m.carryBag;
  sheets.replaceChildren(new Option('其他稿件',''));
  sheets.options[0].disabled=true;
  for(const id of Object.keys(m.boards).filter(k=>k.startsWith('inner')).sort((a,b)=>+a.slice(5)-Number(b.slice(5))))
    sheets.add(new Option(m.mode==='shared'?'小盒共用':'小盒 '+id.slice(5),id));
  if(bag?.enabled)for(const {id} of bag.sheets){
    if(!bag.boards[id].blank)sheets.add(new Option(bag.mode==='shared'?'提袋共用':id==='bagFront'?'提袋正面':'提袋背面',id));
  }
  sheets.hidden=sheets.length===1;
  $('dl').replaceChildren();$('#versions').replaceChildren();
  const current=history.find(v=>v.versionId===m.versionId);
  for(const [label,value] of Object.entries({'单号':order.orderNo,'客户':order.customer,'内部名称':current.internalName,'盒型':m.boxLabel,'颜色':m.color.label,'设计师':current.designer})){
    node($('dl'),'dt',label);node($('dl'),'dd',value);
  }
  for(const v of history){
    const b=node($('#versions'),'button','V'+v.versionNo+(v.versionId===order.versionId?' · 当前':'')+(v.restoredFrom?' · 恢复自 V'+history.find(x=>x.versionId===v.restoredFrom).versionNo:''));
    node(b,'small',date(v.publishedAt)+' · '+v.designer);
    b.classList.toggle('active',v.versionId===m.versionId);
    b.onclick=guard(()=>show(orderId,v.versionId));
  }
  if(bag?.enabled){
    const {width,height,depth}=bag.dimensions;
    node($('dl'),'dt','提袋');
    node($('dl'),'dd',[width,height,depth].join(' × ')+' mm');
    node($('dl'),'dt','袋面');
    node($('dl'),'dd',!bag.printed?'素袋':bag.mode==='shared'?'正反共用':'正反独立');
  }
  if(!dialog.open)dialog.showModal();
  await side('front');
}
async function side(key){
  clear();
  const ticket=seq,stage=$('#stage'),m=detail.manifest;
  $('#restore').hidden=m.versionId===detail.order.versionId;
  for(const b of document.querySelectorAll('[data-side]'))b.classList.toggle('active',b.dataset.side===key);
  stage.textContent='加载中…';
  const extra=!['front','back','model'].includes(key);
  $('#sheets').value=extra?key:'';
  $('#sheets').classList.toggle('active',extra);
  const files=key==='model'?Object.keys(m.resources):[(m.boards[key]??m.carryBag.boards[key]).flat];
  const {resources}=await api('design/resources',{versionId:m.versionId,resourceIds:files});
  if(ticket!==seq)return;
  if(key!=='model'){
    const img=new Image();img.src=resources[files[0]].url;img.alt=m.title;
    await img.decode();if(seq===ticket)stage.replaceChildren(img);
    return;
  }
  const {mount}=await import('./viewer.js');
  if(seq!==ticket)return;
  const current=await mount(stage,{...m,resources},()=>ticket===seq);
  if(seq!==ticket){current?.dispose();return;}
  view=current;
  $('#controls').hidden=false;$('#toggle').textContent='打开礼盒';
  $('#composition').hidden=!m.carryBag?.enabled;
  const inserts=$('#inserts');
  const inner=m.layout.surfaces.filter(s=>/^inner\d+$/.test(s.id));
  inserts.replaceChildren(new Option('整盒','box'),...inner.map(({id})=>new Option('小盒 '+id.slice(5),id)));
  inserts.hidden=!inner.length;
  display('box');
}
function display(mode){
  const insert=mode.startsWith('inner');
  $('#inserts').value=insert?mode:'box';
  $('#toggle').hidden=mode==='bag'||insert;
  $('#flip').hidden=mode==='both'||insert;
  $('#flip').textContent=mode==='bag'?'查看背面':'翻面';
  for(const b of document.querySelectorAll('[data-mode]'))b.classList.toggle('active',b.dataset.mode===mode);
  view.display(mode);
}
$('#inserts').onchange=e=>display(e.target.value);
for(const b of document.querySelectorAll('[data-mode]'))b.onclick=()=>display(b.dataset.mode);
$('#sheets').onchange=guard(e=>side(e.target.value));
$('#restore').onclick=guard(async()=>{
  const {order,manifest}=detail;
  if(!confirm('恢复 V'+manifest.versionNo+' 为新版本？原版本将保留。'))return;
  const result=await api('design/restore',{orderId:order.orderId,baseVersionId:order.versionId,versionId:manifest.versionId,requestId:crypto.randomUUID()});
  await show(result.orderId);await list();
});
$('#toggle').onclick=()=>{$('#toggle').textContent=view.toggle()?'合上礼盒':'打开礼盒';};
$('#flip').onclick=()=>{
  const back=view.flip();
  if($('#toggle').hidden)$('#flip').textContent=back?'查看正面':'查看背面';
};
$('#reset').onclick=()=>view.reset();
dialog.onclose=clear;
$('#close').onclick=()=>dialog.close();
for(const b of document.querySelectorAll('[data-side]'))b.onclick=guard(()=>side(b.dataset.side));
$('#login').onsubmit=guard(async e=>{
  e.preventDefault();const password=$('#password').value;$('#password').value='';
  const auth=await adminLogin(fetch,$('#username').value,password);
  await api('web-auth/login',auth);await list();
});
$('#filter').onsubmit=guard(e=>{e.preventDefault();page=1;return list();});
$('#status').onchange=$('#designer').onchange=()=>$('#filter').requestSubmit();
$('#prev').onclick=guard(()=>{page--;return list();});
$('#next').onclick=guard(()=>{page++;return list();});
$('#logout').onclick=guard(async()=>{await api('web-auth/logout');login(true);});
list().catch(()=>login(true));
