import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { setTimeout as sleep } from 'node:timers/promises';

const root=fileURLToPath(new URL('../',import.meta.url));
const home='http://127.0.0.1:5188';
function start(file,args) {
  const child=spawn(file,args,{cwd:root,windowsHide:true,detached:true,stdio:'ignore'});
  child.unref();
}
async function ready(){
  try {
    const res=await fetch(home+'/__proof/state',{signal:AbortSignal.timeout(1200)});
    return res.ok && res.headers.get('content-type')?.includes('application/json');
  } catch {return false;}
}
if(!await ready()){
  start(process.execPath,['node_modules/vite/bin/vite.js','--host','127.0.0.1','--port','5188','--strictPort']);
  for(let i=0;i<25 && !await ready();i++) await sleep(350);
}
if(!await ready()) throw Error('本地预览服务未能启动，请检查 5188 端口');
if(!process.argv.includes('--check')) start('rundll32.exe',['url.dll,FileProtocolHandler',home+'/?panel=proof']);
