// Loopback-only development harness. Compile the two uni-app pages with
// Vue, substituting a WebGL2 canvas and local copies of the exact GLBs.
import { build } from 'esbuild';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { basename, resolve } from 'node:path';
import { parse, compileTemplate } from '@vue/compiler-sfc';

const root = fileURLToPath(new URL('../', import.meta.url));
const threeHash = '2ab523358238923db1d0a737122ceb3abfa820c018105f45e4178265cdecb21f';
const models = [
  ['15', process.env.DESIGN_HALF,
    'cfe36c8537611662037f57233baf437ab30a278f248eb94ddd8fce725ade3e43'],
  ['16', process.env.DESIGN_THREE, threeHash],
];

export async function startPreview(port, offline, inspect = false) {
  const files = new Map();
  for (const [id, path, hash] of offline ? [] : models) {
    if (!path) throw Error('Set DESIGN_HALF and DESIGN_THREE to the local sample GLBs');
    const data = await readFile(path);
    if (createHash('sha256').update(data).digest('hex') !== hash) throw Error('Wrong sample GLB ' + id);
    files.set('/models/' + id, data);
  }
  if (!offline) files.set('/environment', await readFile(resolve(root, 'src/package-model/wxcomponents/three-scene/room-environment.bin')));
  const result = await build({
    absWorkingDir: root, bundle: true, write: false, entryPoints: { app: 'scripts/design-browser.js' },
    outdir: '.tmp/design-browser', format: 'esm', splitting: true, chunkNames: '[name]-[hash]',
    define: { 'process.env.NODE_ENV': '"production"', __OFFLINE_PROOF__: JSON.stringify(offline?.client ?? null) },
    plugins: [{ name: 'miniapp-sample', setup(builder) {
      // Give the automated comparison access to the real scene, without
      // shipping camera overrides or diagnostic hooks in the miniapp.
      if (inspect) builder.onLoad({ filter: /[\\/]box-scene\.js$/ }, async ({ path }) => {
        const src = await readFile(path, 'utf8');
        return { contents: src.replace('const runtime = {',
          'globalThis.inspectProof = { gltf, animation, model, pivot, renderer, camera, scene, faces }; const runtime = {') };
      });
      builder.onLoad({ filter: /\.vue$/ }, async ({ path }) => {
        const { descriptor } = parse(await readFile(path, 'utf8'));
        const source = descriptor.template.content
          .replace(/(<\/?)view\b/g, '$1div').replace(/(<\/?)text\b/g, '$1span')
          .replace(/<image\b/g, '<img').replaceAll('@tap', '@click');
        const { code, errors } = compileTemplate({ source, filename: path, id: 'demo' });
        if (errors.length) throw errors[0];
        const script = descriptor.script.content.replace('export default', 'const page =')
          .replace(/import \{ getAuthState \} from .+?;/, 'const getAuthState = () => ({});');
        return { loader: 'js', contents: script + '\n' + code +
          '\npage.render=render;page.css=' + JSON.stringify(descriptor.styles[0].content) + '; export default page;' };
      });
    } }],
  });
  for (const file of result.outputFiles) files.set('/' + basename(file.path), file.contents);
  const html = '<!DOCTYPE html><html lang="zh-CN"><meta charset="utf-8"><link rel="icon" href="data:,"><meta name="viewport" content="width=device-width,initial-scale=1"><title>礼盒设计单 · 本机演示</title>' +
    '<style>*{box-sizing:border-box;letter-spacing:0}body{margin:0;background:#f6f6f5;color:#18181b;font:14px "Microsoft YaHei",sans-serif}button,input{border:0;font:inherit;cursor:pointer;background:transparent}input{cursor:text;outline:0}button:disabled{opacity:.48}img{object-fit:contain}canvas{touch-action:none}#app{margin:auto}#app.orders{max-width:620px}.orders .sheet{max-width:620px;margin:auto auto 0}#bar{line-height:48px;text-align:center;font-weight:600;background:#fff}.orders .filters{top:0}@media(min-width:680px){.proof .heading{padding:16px 28px}}</style>' +
    '<div id="bar">设计单管理</div><div id="app"></div><script type="module" src="/app.js"></script></html>';
  const server = createServer(async (req, res) => {
    const path = req.url.split('?')[0];
    const ext = path.split('.').pop();
    let data = files.get(path);
    if (offline && req.headers.host !== '127.0.0.1:' + server.address().port) {
      res.writeHead(403).end();
      return;
    }
    if (offline?.routes.has(path)) {
      try {
        const asset = await offline.routes.get(path)();
        res.setHeader('Content-Type', asset.mime);
        data = asset.data;
      } catch (error) {
        console.error(error.message);
        res.writeHead(500).end();
        return;
      }
    } else if (path === '/' || path === '/pages/design/preview' || (!offline && path === '/pages/design/index')) {
      data = html;
      res.setHeader('Content-Type', 'text/html;charset=utf-8');
    } else if ((!offline || !path.startsWith('/static/proof/')) && /^\/static\/(icons\/lucide|proof)\/[a-z0-9-]+\.(png|jpg|svg)$/.test(path)) {
      const base = path.startsWith('/static/proof/') ? 'tests/fixtures' : 'src';
      data = await readFile(resolve(root, base + path)).catch(() => null);
      res.setHeader('Content-Type', 'image/' + ({ jpg: 'jpeg', svg: 'svg+xml' }[ext] || ext));
    } else if (ext === 'js') res.setHeader('Content-Type','text/javascript;charset=utf-8');
    const flat = offline?.client.proof.boards.some(board => board.src === path);
    res.setHeader('Cache-Control', flat ? 'private, max-age=60' : 'no-store');
    if (!data) res.statusCode = 404;
    res.end(data || '');
  });
  await new Promise((done, reject) => server.once('error', reject).listen(port, '127.0.0.1', done));
  return server;
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const offline = process.argv[3] === '--sj1045' && await (await import('./design-offline.mjs')).openOffline(process.argv[4]);
  const server = await startPreview(Number(process.argv[2]) || 5197, offline || null);
  console.log('http://127.0.0.1:' + server.address().port);
}
