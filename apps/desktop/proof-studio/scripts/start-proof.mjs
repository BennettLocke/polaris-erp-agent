import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { setTimeout as sleep } from 'node:timers/promises';

const root=fileURLToPath(new URL('../',import.meta.url));
const test=process.argv.includes('--design-test');
const port=test?'5298':'5188';
const home='http://127.0.0.1:'+port;
function start(file,args) {
  const child=spawn(file,args,{cwd:root,windowsHide:true,detached:true,stdio:'ignore'});
  child.unref();
}
async function ready(){
  try {
    const res=await fetch(home+'/__proof/website',{method:'POST',headers:{Origin:'null'},
      body:JSON.stringify({action:'ready'}),redirect:'error',signal:AbortSignal.timeout(1200)});
    const info=await res.json();
    return res.ok && info?.ready===true && !!info.designTest===test && (!test||info.adminLogin===true);
  } catch {return false;}
}
if(!await ready()){
  start(process.execPath,test?['scripts/start-design-test.mjs']:
    ['node_modules/vite/bin/vite.js','--host','127.0.0.1','--port',port,'--strictPort']);
  for(let i=0;i<25 && !await ready();i++) await sleep(350);
}
if(!await ready()) throw Error('本地预览服务未能启动，请检查 '+port+' 端口');
if(!process.argv.includes('--check')) start('rundll32.exe',['url.dll,FileProtocolHandler',home+'/?panel=proof']);
