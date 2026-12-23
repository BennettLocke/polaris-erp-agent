// CEP's Node context keeps the website session out of browser storage.
(function (root) {
  'use strict';
  function client(node) {
    const https = node.require('https');
    const Buffer = node.require('buffer').Buffer;
    let cookie = '', until = 0;
    function clear() { cookie = ''; until = 0; }
    function active() {
      if (Date.now() >= until) clear();
      return !!cookie;
    }
    function request(path, method, payload, png, multiple) {
      const headers = { Accept: multiple ? 'image/png, application/json' : 'application/json' };
      if (cookie) headers.Cookie = cookie;
      if (payload) {
        headers['Content-Type'] = png ? 'image/png' : 'application/json';
        headers['Content-Length'] = Buffer.byteLength(payload);
      }
      if (multiple) {
        headers['X-SJ-Upscale']='confirm';
        headers['X-SJ-Multiple']=String(multiple);
      } else if (png) headers['X-SJ-OCR'] = 'confirm';
      return new Promise((resolve, reject) => {
        const req = https.request({ hostname: 'ai.513sjbz.com', path: '/api/' + path, method, headers, agent: false }, res => {
          const next = (res.headers['set-cookie'] || []).map(v => v.split(';')[0]).join('; ');
          res.on('error', () => reject(new Error('连接中断，未自动重试')));
          if (multiple && res.statusCode===200 && res.headers['content-type']?.split(';')[0]==='image/png') {
            let size=0;
            const chunks=[];
            res.on('data', chunk=>{
              size+=chunk.length;
              if (size>272*1024*1024) return req.destroy(new Error('response size'));
              chunks.push(chunk);
            });
            res.on('end', ()=>{
              if (next) cookie=next;
              resolve(Buffer.concat(chunks));
            });
            return;
          }
          let text = '';
          res.setEncoding('utf8');
          res.on('data', s => {
            text += s;
            if (text.length > 2100000) req.destroy(new Error('response size'));
          });
          res.on('end', () => {
            let body;
            try { body = JSON.parse(text); } catch (_) { body = {}; }
            if (res.statusCode === 401 || res.statusCode === 403) clear();
            if (res.statusCode !== 200 || body.code !== 0 || multiple) {
              const login = path === 'web-auth/login';
              const msg = login ? '登录失败，请核对账号和密码' :
                res.statusCode === 401 ? '登录已过期，请重新登录' :
                res.statusCode === 404 ? '网站处理接口尚未上线' :
                res.statusCode === 413 ? '选区过大，请分开识别' :
                body.msg || '网站当前不可用，未自动重试';
              return reject(new Error(msg));
            }
            if (next) cookie = next;
            resolve(body.data);
          });
        });
        req.setTimeout(png ? 100000 : 20000, () => req.destroy(new Error('timeout')));
        req.on('error', e => reject(new Error(e.message === 'timeout' ?
          '请求超时，结果待核对，未自动重试' : '无法连接北极星，请检查网络')));
        req.end(payload);
      });
    }
    return {
      active,
      async login(username, password) {
        clear();
        try {
          await request('web-auth/login', 'POST', JSON.stringify({username, password}));
          until = Date.now() + 8 * 3600 * 1000;
          if (!active()) throw Error('未取得登录凭证');
          const user = await request('design/ocr', 'GET');
          return user.name || username;
        } catch (e) { clear(); throw e; }
      },
      async logout() {
        try { if (active()) await request('web-auth/logout', 'POST', '{}'); }
        finally { clear(); }
      },
      enlarge(bytes, multiple) {
        if (!active()) throw Error('请先登录北极星');
        if (!Number.isFinite(multiple) || multiple<=1 || multiple>30 || Number(multiple.toFixed(2))!==multiple)
          throw Error('请输入有效倍率，最多两位小数');
        return request('design/upscale','POST',bytes,true,multiple);
      },
      recognize(bytes) {
        if (!active()) throw Error('请先登录北极星');
        return request('design/ocr', 'POST', bytes, true);
      }
    };
  }
  root.SJClient = client;
})(window);
