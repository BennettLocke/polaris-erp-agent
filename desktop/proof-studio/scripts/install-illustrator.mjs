import { randomBytes } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, renameSync, unlinkSync, rmdirSync, lstatSync,readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const base=join(process.env.APPDATA,'Adobe','CEP','extensions');
const folder=join(base,'com.sjbz.proof');
const update=existsSync(folder);
if(update && (!process.argv.includes('--upgrade') || lstatSync(folder).isSymbolicLink() ||
    !readFileSync(join(folder,'CSXS','manifest.xml'),'utf8').includes('ExtensionBundleId="com.sjbz.proof"')))
  throw Error('已有面板，未覆盖：'+folder);
execFileSync(process.execPath,['scripts/proof-regions.mjs','--check']);
const signer=resolve('.tmp','ZXPSignCmd.exe');
const dir=mkdtempSync(join(tmpdir(),'sj-proof-'));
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
  sign('-sign',resolve('illustrator'),out,key,pass);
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
  backup=join(mkdtempSync(join(process.env.APPDATA,'SJBZ-previous-')),'com.sjbz.proof');
  renameSync(folder,backup);
  console.log('Backup:',backup);
}
try {renameSync(staging,folder);}
catch(error){
  if(backup && !existsSync(folder)) renameSync(backup,folder);
  throw error;
}
console.log(folder,out);
