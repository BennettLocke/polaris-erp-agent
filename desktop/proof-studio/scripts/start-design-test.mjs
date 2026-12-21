import {createServer} from 'vite';
import {join} from 'node:path';
import {proofPlugin} from './proof-server.mjs';

if (!process.env.APPDATA) throw Error('缺少本地测试目录');
const root=join(process.env.APPDATA,'Adobe','SJBZ-Proof-Test');
const server=await createServer({
  configFile:false,plugins:[proofPlugin(root,{designTest:true,palette:async()=>null})],
  server:{host:'127.0.0.1',port:5298,strictPort:true,hmr:false,
    fs:{deny:['.env','.env.*','*.{crt,pem,p12,zxp}','**/.git/**','**/.tmp/**','**/node_modules/.vite/**/package.json']}},
});
await server.listen();
server.printUrls();
