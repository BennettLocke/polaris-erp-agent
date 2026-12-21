// The desktop library publishes the small SJM1 file last. Only read it once
// per ID; the GLB itself stays on disk, even during automatic refresh.
function proofCatalog(cep) {
  const idPattern=/^[0-9a-f]{64}$/;
  const cache=new Map();
  let signature, nextRetry=0;
  function local(force){
    const fs=window.cep?.fs;
    if(!fs?.readdir || !fs.readFile || !cep.getSystemPath) throw Error('面板文件接口不可用');
    const base=decodeURI(cep.getSystemPath('userData')).replace(/^file:\/\/\//i,'').replace(/\\/g,'/').replace(/\/$/,'');
    if(!base) throw Error('无法定位用户目录');
    const path=base+'/SJBZ-Proof/models';
    const list=fs.readdir(path);
    if(list.err || !Array.isArray(list.data)) throw Error('目录读取失败 ('+list.err+')');
    const names=new Set(list.data);
    const ids=list.data.filter(n=>n.endsWith('.txt') && idPattern.test(n.slice(0,-4))).map(n=>n.slice(0,-4)).sort();
    const key=ids.map(id=>id+(names.has(id+'.glb')?'+':'-')).join('');
    if(!force && signature===key) return null;
    const items=[],errors=new Map();
    for(const id of ids){
      try{
        if(!names.has(id+'.glb')) throw Error('缺少 GLB');
        if(force || !cache.has(id)){
          const file=fs.readFile(path+'/'+id+'.txt');
          if(file.err) throw Error('模板读取失败 ('+file.err+')');
          const {name,shared,clips,regions,mapped,faceCount,bag,site}=sjParseTemplate(file.data);
          const [,,,,sha256,,asset,revision,mode,spu]=file.data.split('\n',1)[0].split('|');
          cache.set(id,{id,name,shared,clips,...(mode==='individual'?{mode}:{}),count:mapped?0:regions.length-2,...(mapped?{mode,faceCount,total:regions.length}:{}),
            site,...(site?{assetId:+asset,revision:+revision,spuId:+spu,sha256}:{}),
            bag,board:regions[0].board.join(' × '),small:regions[2]?.board.join(' × ')||''});
        }
        items.push(cache.get(id));
      } catch(e){
        cache.delete(id);
        errors.set(id,id.slice(0,6)+'：'+e.message);
      }
    }
    for(const id of cache.keys()) if(!names.has(id+'.txt')) cache.delete(id);
    return {items,errors,key};
  }

  function host(){
    return new Promise((resolve,reject)=>{
      const timer=setTimeout(()=>reject(Error('脚本读取超时')),4000);
      cep.evalScript('SJBZProof.models(true)',result=>{
        clearTimeout(timer);
        try{
          const items=[],errors=[];
          const rows=String(result).split(/\r\n?|\n/);
          if(rows[0]==='SJM1') rows.shift();
          else if(!rows[0] || !idPattern.test(rows[0].split('|')[0])) throw Error('脚本未返回列表，请重开面板');
          for(const row of rows){
            if(!row) continue;
            const [id,name,count,shared,board,small,clips,faces,total,bag,origin]=row.split('|');
            if(id==='ERR'){errors.push(decodeURIComponent(name));continue;}
            if(!idPattern.test(id) || !board || !name) throw Error('脚本返回的模板无效');
            items.push({id,name:decodeURIComponent(name),site:origin==='site',bag,count:Number(count),shared:shared==='1',board,small,clips:Number(clips),...(Number(faces)?{mode:"mapped",faceCount:Number(faces),total:Number(total)}:{})});
          }
          resolve({items,errors});
        }catch(e){reject(e);}
      });
    });
  }

  return async function read(force){
    if(!force && Date.now()<nextRetry) return null;
    let direct;
    try {direct=local(force);}
    catch(e){direct={items:[],errors:new Map([['directory',e.message]])};}
    if(!direct) return null;
    signature=undefined;
    nextRetry=0;
    if(direct.items.length && !direct.errors.size){
      signature=direct.key;
      return {items:direct.items,errors:[]};
    }
    // Avoid a stream of Illustrator calls if the panel has no filesystem API.
    nextRetry=Date.now()+5000;
    try{
      const backup=await host();
      if(backup.items.length) direct.errors.delete('directory');
      for(const item of backup.items) direct.errors.delete(item.id);
      if(!backup.errors.length && !backup.items.length){
        nextRetry=0;
        signature='';
        direct.errors.delete('directory');
      }
      return {items:backup.items.concat(direct.items),errors:[...new Set([...direct.errors.values(),...backup.errors])]};
    } catch(e){
      return {items:direct.items,errors:[...direct.errors.values(),e.message]};
    }
  };
}
