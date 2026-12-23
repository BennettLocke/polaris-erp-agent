// Generate only fictional tea packaging. No customer artwork is read or shipped.
import { createRequire } from 'node:module';
import { mkdir, writeFile } from 'node:fs/promises';
import { sampleProof } from '../src/api/design-demo.js';
import { PNG } from 'pngjs';

const require = createRequire(import.meta.url);
const { chromium } = require(require.resolve('playwright', { paths: [process.cwd(), process.env.PROOF_STUDIO || (process.env.USERPROFILE + '/Downloads/glb-preview')] }));
const folder = new URL('../src/static/proof/', import.meta.url);
const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe', args: ['--enable-unsafe-swiftshader'] });

function draw({ name, title, board, color }) {
  const inner = name.startsWith('inner'), back = name.endsWith('back');
  const half = board[0] === 350;
  const w = inner ? 312 : back ? 640 : 928, h = Math.round(w * board[1] / board[0]);
  const make = () => {
    const canvas = document.createElement('canvas');
    canvas.width = w; canvas.height = h;
    return canvas.getContext('2d', { willReadFrequently: true });
  };
  const ink = make(), mask = make(), tint = make(), flat = make(), varnish = make();
  const path = new Path2D();
  if (inner || back) path.rect(0, 0, w, h);
  else if (half) path.roundRect(12*w/350, 12*w/350, w-24*w/350, h-24*w/350, 9.5*w/350);
  else path.rect(6.8*w/280, 0, w-13.6*w/280, h-6.8*w/280);
  mask.fillStyle = '#000';
  mask.fill(path);
  tint.fillStyle = 'white';
  tint.fillRect(0, 0, w, h);
  for (const ctx of [ink, tint, varnish]) ctx.clip(path);
  const gold = '#FFE0A1';
  function label(ctx, str, y, size, font = 'KaiTi', x = w/2) {
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.font = size + 'px "' + font + '", serif';
    ctx.fillText(str, x, y);
  }
  ink.fillStyle = gold;
  ink.strokeStyle = gold;
  ink.lineWidth = 1.5;
  if (back) {
    label(ink, '武 夷 岩 茶', h*.41, 34);
    ink.fillRect(w*.46, h*.5, w*.08, 2);
    label(ink, 'W U Y I    R O C K    T E A', h*.58, 13, 'Georgia');
    label(ink, '福建 · 武夷山', h*.82, 16);
  } else {
    // Mountains are printed without white underbase. The 30% opacity lives only in this layer.
    tint.globalAlpha = .30;
    tint.fillStyle = '#372136';
    for (const [x,y] of [[.24,.57],[.8,.50],[.54,.69],[.08,.73]]) {
      tint.beginPath();
      for (let i = 0; i <= w; i++) {
        const t = i/w;
        const ridge = y + Math.abs(t-x)*.66 + Math.sin(t*24+y*9)*.024 + Math.cos(t*70)*.006;
        tint.lineTo(i, h * ridge);
      }
      tint.lineTo(w,h);tint.lineTo(0,h);tint.closePath();tint.fill();
    }
    const r = inner ? 26 : 36;
    ink.beginPath();ink.arc(w*.5,h*.215,r,0,Math.PI*2);ink.stroke();
    ink.beginPath();
    ink.moveTo(w*.5-r,h*.215);
    ink.lineTo(w*.5-r*.3,h*.215-r*.46);
    ink.lineTo(w*.5+r*.1,h*.215);
    ink.lineTo(w*.5+r*.48,h*.215-r*.23);
    ink.lineTo(w*.5+r,h*.215+r*.14);
    ink.stroke();
    if (inner) {
      const tea = ['水仙','肉桂','大红袍'][Number(name.slice(-1))-1];
      for(const [i, c] of [...tea].entries()) label(ink,c,h*.38+77*i,66);
      label(ink,'武 夷 岩 茶',h*.82,23);
    } else {
      label(ink, title, h*.452, 130);
      label(ink, 'W U Y I     R O C K     T E A', h*.61, 22, 'Georgia');
      label(ink, '山 场 甄 选    ·    武 夷 岩 茶', h*.819, 24);
      ink.strokeRect(w*.46,h*.696,w*.08,1);
    }
    varnish.drawImage(ink.canvas,0,0);
    mask.save();mask.clip(path);
    mask.globalCompositeOperation = 'lighter';
    mask.filter = 'blur(1.6px)';
    varnish.globalCompositeOperation = 'source-in';
    varnish.fillStyle = '#00ff00';varnish.fillRect(0,0,w,h);
    mask.drawImage(varnish.canvas,0,0);
    mask.filter = 'none';
    varnish.fillStyle = '#0000ff';varnish.fillRect(0,0,w,h);
    mask.drawImage(varnish.canvas,0,0);
    mask.restore();
  }
  flat.fillStyle = color; flat.fillRect(0,0,w,h);
  flat.globalCompositeOperation = 'multiply';
  flat.drawImage(tint.canvas,0,0);
  flat.globalCompositeOperation = 'source-over';
  flat.drawImage(ink.canvas,0,0);
  const files = { '.png': ink.canvas.toDataURL(), '-mask.png': mask.canvas.toDataURL(),
    flat: flat.canvas.toDataURL('image/jpeg', .9) };
  if (!back) files['-multiply.png'] = tint.canvas.toDataURL();
  return files;
}

try {
  await mkdir(folder, { recursive: true });
  const page = await browser.newPage();
  const saved = new Set();
  let bytes = 0;
  for (const key of ['rock', 'cloud', 'mist']) for (const version of [1,2]) {
    const proof = sampleProof(key, version);
    for (const board of proof.boards) {
      const name = proof.model.config.proof.faces[board.id];
      const flat = board.src.split('/').pop();
      if (saved.has(flat)) continue;
      const files = await page.evaluate(draw, { name, title: proof.title, color: proof.color, board: board.size });
      for (const [suffix, data] of Object.entries(files)) {
        const file = suffix === 'flat' ? flat : name + suffix;
        if (saved.has(file)) continue;
        let content = Buffer.from(data.split(',')[1], 'base64');
        if (file.endsWith('.png')) {
          const image = PNG.sync.read(content);
          // Avoid storing thousands of almost identical anti-alias colours on
          // single-ink plates. Keep the original board and relief resolution.
          if (file.endsWith('-mask.png')) {
            for (let i = 0; i < image.data.length; i++) {
              image.data[i] = Math.min(255, Math.round(image.data[i] / 17) * 17);
            }
          } else if (!file.endsWith('-multiply.png')) {
            for (let i = 0; i < image.data.length; i += 4) {
              image.data[i] = 255; image.data[i + 1] = 224; image.data[i + 2] = 161;
            }
          }
          content = PNG.sync.write(image, { deflateLevel: 9, deflateStrategy: 0 });
        }
        await writeFile(new URL(file, folder), content);
        saved.add(file);
        bytes += content.length;
      }
    }
  }
  console.log(saved.size, 'proof assets:', bytes, 'bytes');
} finally { await browser.close(); }
