import { randomBytes } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, renameSync, unlinkSync, rmdirSync, lstatSync,readFileSync,cpSync,writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const base=join(process.env.APPDATA,'Adobe','CEP','extensions');
const test=process.argv.includes('--design-test');
const bundle=test?'com.sjbz.proof.test':'com.sjbz.proof';
const folder=join(base,bundle);
const update=existsSync(folder);
if(!test && !update && existsSync(join(base,'com.sjbz.proof.test')))
  throw Error('已安装肆计包装设计，请使用 --design-test --upgrade，避免重复安装旧面板');
if(update && (!process.argv.includes('--upgrade') || lstatSync(folder).isSymbolicLink() ||
    !readFileSync(join(folder,'CSXS','manifest.xml'),'utf8').includes('ExtensionBundleId="'+bundle+'"')))
  throw Error('已有面板，未覆盖：'+folder);
execFileSync(process.execPath,['scripts/proof-regions.mjs','--check']);
const signer=resolve('.tmp','ZXPSignCmd.exe');
const dir=mkdtempSync(join(tmpdir(),'sj-proof-'));
const source=mkdtempSync(resolve('.tmp','proof-panel-'));
cpSync(resolve('illustrator'),source,{recursive:true});
if(test){
  for(const name of ['CSXS/manifest.xml','index.html','panel.js','website.js','catalog.js','host.jsx']){
    const path=join(source,name);
    const data=readFileSync(path,'utf8').replaceAll('com.sjbz.proof',bundle).replaceAll('5188','5298')
      .replaceAll('/SJBZ-Proof','/Adobe/SJBZ-Proof-Test').replaceAll('SJBZProof','SJBZTestProof')
      .replaceAll('肆计包装','肆计包装设计').replaceAll('2.3.0','2.3.2')
      .replaceAll('北极星账号','北极星管理员账号').replace('礼盒打样 <small>','肆计包装设计 <small>');
    writeFileSync(path,data);
  }
}
// Only the installer supplies executable paths; no document or network input.
const bridge=join(source,'website.js');
const launcher=[process.execPath,resolve('scripts/start-proof.mjs'),'--check'];
if(test) launcher.push('--design-test');
const code=readFileSync(bridge,'utf8');
if(!code.includes('const launcher=null;')) throw Error('缺少连接入口');
writeFileSync(bridge,code.replace('const launcher=null;',()=>'const launcher='+JSON.stringify(launcher)+';'));
const key=join(dir,'signer.p12');
const pass=randomBytes(22).toString('hex');
const out=resolve('.tmp','SJBZ-Proof-'+Date.now()+'.zxp');
function sign(...args) {
  const result=execFileSync(signer,args,{encoding:'utf8'});
  if(/error|failed|invalid/i.test(result)) throw Error(result);
  console.log(result.trim());
}
try {
  sign('-selfSignedCert','CN','Fujian','SJBZ','SJBZProof',pass,key,'-validityDays','1825');
  sign('-sign',source,out,key,pass);
} finally {
  if(existsSync(key)) unlinkSync(key);
  rmdirSync(dir);
}
sign('-verify',out);
mkdirSync(base,{recursive:true});
const staging=mkdtempSync(join(process.env.APPDATA,'SJBZ-install-'));
execFileSync('tar.exe',['-xf',out,'-C',staging]);
sign('-verify',staging);
let backup;
if(update){
  sign('-verify',folder);
  backup=join(mkdtempSync(join(process.env.APPDATA,'SJBZ-previous-')),bundle);
  renameSync(folder,backup);
  console.log('Backup:',backup);
}
try {renameSync(staging,folder);}
catch(error){
  if(backup && !existsSync(folder)) renameSync(backup,folder);
  throw error;
}
console.log(folder,out);
