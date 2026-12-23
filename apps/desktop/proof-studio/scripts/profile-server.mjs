import { randomBytes } from 'node:crypto';
import { lstat, mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { parseProfile, serializeProfile } from '../src/render-profile.js';

import { parseStudio, serializeStudio } from '../src/studio-profile.js';

export function createProfileMiddleware(root, studio = false) {
  const parse = studio ? parseStudio : parseProfile;
  const serialize = studio ? serializeStudio : serializeProfile;
  const token = randomBytes(32).toString('hex');
  const directory = join(root, 'profiles');
  const file = join(directory, studio ? 'studio-v2.json' : 'current.json');
  let queue = Promise.resolve();
  const safePaths = async () => {
    for (const path of [directory, file]) {
      const info = await lstat(path).catch((error) => { if (error.code !== 'ENOENT') throw error; return null; });
      if (info?.isSymbolicLink()) throw new Error('Profile path must not be a link');
    }
  };
  return async (req, res, next) => {
    const reply = (status, body) => { res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' }); res.end(JSON.stringify(body)); };
    let url;
    try { url = new URL(req.url, 'http://localhost'); }
    catch { return reply(400, { error: '无效的请求地址。' }); }
    if (url.pathname !== (studio ? '/__studio-profile' : '/__render-profile')) return next();
    const host = req.headers.host || '';
    const local = /^(127\.0\.0\.1|localhost):\d+$/.test(host) && ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(req.socket.remoteAddress);
    if (!local || (req.headers.origin && req.headers.origin !== `http://${host}`) || req.headers['sec-fetch-site'] === 'cross-site') return reply(403, { error: '仅允许本地页面访问。' });
    if (url.search) return reply(400, { error: '不接受文件路径参数。' });
    try {
      await safePaths();
      if (req.method === 'GET') {
        let text = await readFile(file, 'utf8').catch((error) => { if (error.code !== 'ENOENT') throw error; return null; });
        const migrated = studio && !text;
        if (migrated) {
          const legacy = join(directory, 'current.json');
          if ((await lstat(legacy).catch(() => null))?.isFile()) text = await readFile(legacy, 'utf8');
        }
        let profile = null;
        try { if (text) profile = JSON.parse(serialize(parse(text))); } catch { /* A bad local file must not prevent the studio from opening. */ }
        return reply(200, { token, file, profile, migrated });
      }
      if (req.method !== 'POST') return reply(405, { error: '不支持的操作。' });
      if (req.headers.origin !== `http://${host}` || req.headers['x-profile-token'] !== token) return reply(403, { error: '请刷新本地页面后再保存。' });
      const chunks = [];
      let size = 0;
      for await (const chunk of req) {
        size += chunk.length;
        if (size > 65536) { reply(413, { error: '方案文件过大。' }); return; }
        chunks.push(chunk);
      }
      let content;
      try { content = serialize(parse(Buffer.concat(chunks).toString('utf8'))); }
      catch (error) { return reply(400, { error: error.message }); }
      const pending = queue.then(async () => {
        await safePaths();
        await mkdir(directory, { recursive: true });
        const temporary = join(directory, `.current-${token}.tmp`);
        await writeFile(temporary, content, { flag: 'w' });
        await rename(temporary, file);
      });
      queue = pending.catch(() => {});
      await pending;
      reply(200, { saved: true, file });
    } catch { reply(500, { error: '本地方案保存失败，请检查文件权限。' }); }
  };
}

export function profilePlugin(root) {
  return { name: 'local-render-profile', configureServer(server) { server.middlewares.use(createProfileMiddleware(root, true)); server.middlewares.use(createProfileMiddleware(root)); } };
}
