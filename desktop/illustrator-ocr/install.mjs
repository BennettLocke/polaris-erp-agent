import { randomBytes } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, renameSync, unlinkSync, rmdirSync,
  lstatSync, readFileSync, readdirSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const source = fileURLToPath(new URL('./panel', import.meta.url));
const bundle = 'com.sjbz.ocr';
const filename = 'SJBZ-OCR-1.3.0.zxp';
const out = join(homedir(), 'Downloads', filename);
const signer = process.env.ZXPSIGNCMD || join(homedir(), 'Downloads', 'glb-preview', '.tmp', 'ZXPSignCmd.exe');
function sign(...args) {
  const log = execFileSync(signer, args, {encoding:'utf8'});
  if (/error|failed|invalid/i.test(log)) throw Error(log);
  console.log(log.trim());
}
function pack() {
  if (existsSync(out)) throw Error('请先移走旧安装包：' + out);
  const dir = mkdtempSync(join(tmpdir(), 'sj-ocr-cert-'));
  const key = join(dir, 'signer.p12');
  const pass = randomBytes(22).toString('hex');
  try {
    sign('-selfSignedCert','CN','Fujian','SJBZ','SJBZOCR',pass,key,'-validityDays','1825');
    sign('-sign',source,out,key,pass);
  } finally {
    if (existsSync(key)) unlinkSync(key);
    rmdirSync(dir);
  }
  sign('-verify',out);
  console.log(out);
}
function check(dir) {
  if (lstatSync(dir).isSymbolicLink() ||
      !readFileSync(join(dir,'CSXS','manifest.xml'),'utf8').includes('ExtensionBundleId="'+bundle+'"'))
    throw Error('面板目录不匹配：' + dir);
  sign('-verify',dir);
}
function install() {
  sign('-verify',out);
  const root = join(process.env.APPDATA,'Adobe','CEP','extensions');
  const target = join(root,bundle);
  const stage = mkdtempSync(join(process.env.APPDATA,'SJBZ-ocr-stage-'));
  execFileSync('tar.exe',['-xf',out,'-C',stage]);
  check(stage);
  // Only install the signed version of this checkout's panel, not a different build.
  const files = dir => readdirSync(dir,{recursive:true}).filter(p=>lstatSync(join(dir,p)).isFile()).sort();
  const originals = files(source);
  // ZXPSignCmd adds the UCF type and signature, neither is panel source.
  if (readFileSync(join(stage,'mimetype'),'utf8') !== 'application/vnd.adobe.air-ucf-package+zip')
    throw Error('不支持的 Adobe 安装包格式');
  const packed = files(stage).filter(p=>p!=='mimetype' && !/^META-INF[\\/]signatures\.xml$/.test(p));
  if (originals.join('|') !== packed.join('|') ||
      originals.some(p=>!readFileSync(join(source,p)).equals(readFileSync(join(stage,p)))))
    throw Error('签名包与本地源码不同，已停止');
  mkdirSync(root,{recursive:true});
  let backup;
  if (existsSync(target)) {
    check(target);
    backup = join(mkdtempSync(join(process.env.APPDATA,'SJBZ-ocr-backup-')),bundle);
    renameSync(target,backup);
    console.log('备份：',backup);
  }
  try { renameSync(stage,target); }
  catch (e) {
    if (backup && !existsSync(target)) renameSync(backup,target);
    throw e;
  }
  console.log('已安装：',target);
}
if (process.platform !== 'win32' || !existsSync(signer)) throw Error('请设置 Windows ZXPSIGNCMD 路径');
switch (process.argv[2]) {
  case '--pack': pack(); break;
  case '--install': install(); break;
  default: throw Error('node install.mjs --pack | --install');
}
