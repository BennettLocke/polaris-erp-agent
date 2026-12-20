(function () {
  'use strict';
  const $ = id => document.getElementById(id);
  const cep = window.__adobe_cep__;
  const node = window.cep_node || window;
  const client = window.SJClient(node);
  const enc = s => encodeURIComponent(s).replace(/'/g, '%27');
  let id = '', rows = [], bytes = null, busy = false, live = false;
  let zoom = 1, width = 0, height = 0, dialog = null, dirty = false, username = '';
  const status = (s, type = '') => { $('status').textContent = s; $('status').className = type; };

  function host(action, key = '', payload = '') {
    return new Promise((resolve, reject) => {
      // Never interpret a transcription as ExtendScript.
      const script = 'SJText.call(' + [action,key,payload].map(s => JSON.stringify(s)).join(',') + ')';
      cep.evalScript(script, value => {
        const parts = (value || '').split('|');
        if (parts[0] === 'error') return reject(new Error(decodeURIComponent(parts[1])));
        if (!['ok','image','text','fonts','done'].includes(parts[0])) return reject(new Error('Illustrator 未响应，请重新打开面板'));
        resolve(parts);
      });
    });
  }
  function selected() { return rows.filter(r => r.checked); }
  function renderState() {
    const auth = client.active(), list = selected(), any = !!rows.length;
    $('scan').disabled = busy;
    $('account').textContent = auth ? username : '登录';
    $('user').title = auth ? username : '登录北极星';
    $('user').disabled = busy || auth;
    $('exit').hidden = !auth; $('exit').disabled = busy;
    $('empty').hidden = !!id;
    $('kind').textContent = !id ? '未选取' : live ? '本地文字' : '加强版 OCR';
    $('stage').hidden = !bytes;
    $('confirm').hidden = !bytes || any;
    $('read').disabled = busy;
    $('results').hidden = !any;
    $('settings').hidden = live;
    $('all').checked = any && list.length === rows.length;
    $('all').indeterminate = !!list.length && list.length < rows.length;
    $('total').textContent = list.length + ' / ' + rows.length + ' 行';
    $('apply').disabled = busy || !list.length || list.some(r => !r.text.trim() || !Number.isFinite(r.angle) || Math.abs(r.angle)>180);
    $('copy').disabled = !list.length || busy;
    $('clear').disabled = busy;
    $('all').disabled = busy;
    $('font').disabled = busy; $('color').disabled = busy;
    for (const el of $('lines').querySelectorAll('textarea,input')) el.disabled = busy;
  }
  async function task(fn) {
    if (busy) return;
    busy = true; renderState();
    try { await fn(); }
    catch (e) { status(e.message || '操作失败','warn'); }
    finally { busy = false; renderState(); }
  }
  function reset() {
    id = ''; bytes = null; rows = []; dirty = live = false;
    $('lines').textContent = $('regions').textContent = '';
    $('preview').removeAttribute('src');
    zoom = 1;
    renderState();
  }
  function open(title, ok, message, fn, login = false) {
    dialog = fn;
    $('title').textContent = title; $('accept').textContent = ok;
    $('loginFields').hidden = !login; $('password').value = '';
    $('question').className = ''; $('question').textContent = message;
    $('shade').hidden = false;
    document.querySelector('main').inert = true;
    document.querySelector('footer').inert = true;
    document.querySelector('header').inert = true;
    (login ? $('name') : $('cancel')).focus();
  }
  function close() {
    $('shade').hidden = true; dialog = null; $('password').value = '';
    for (const tag of ['header','main','footer']) document.querySelector(tag).inert = false;
  }
  $('cancel').onclick = () => { if (!busy) close(); };
  document.addEventListener('keydown', e => {
    if (!dialog || busy) return;
    if (e.key === 'Escape') close();
    if (e.key === 'Enter' && e.target === $('password')) $('accept').click();
  });
  $('accept').onclick = () => {
    if (dialog && !busy) dialog();
  };
  function login() {
    open('登录北极星','登录','登录仅在本面板会话内有效。',()=>task(async()=>{
      const name = $('name').value.trim(), password = $('password').value;
      if (!name || !password) { $('question').textContent = '请填写账号和密码'; return; }
      $('password').value = '';
      $('accept').disabled = true; $('cancel').disabled = true;
      $('question').textContent = '正在登录…';
      try {
        username = await client.login(name,password);
        close(); status('登录成功，' + username,'done');
      } catch (e) { $('question').textContent=e.message; $('question').className='warn'; }
      finally { $('accept').disabled = false; $('cancel').disabled = false; }
    }),true);
  }
  $('user').onclick = login;
  $('exit').onclick = () => askDiscard(()=>task(async()=>{
    reset(); username = ''; $('name').value = '';
    await client.logout(); status('已退出');
  }));
  function askDiscard(fn) {
    if (busy || dialog) return;
    if (!dirty) return fn();
    open('放弃本次修改？','放弃修改','当前勾选及改过的文字将被清除。',()=>{ close(); fn(); });
  }
  $('clear').onclick = () => askDiscard(()=>{reset();status('已清除本次结果');});

  function resize(next) {
    if (!bytes || !width) return;
    const view = $('viewport');
    const scale = Math.min((view.clientWidth-1)/width,(view.clientHeight-1)/height);
    zoom = Math.max(1, Math.min(8,next));
    $('zoom').textContent = Math.round(zoom*100)+'%';
    const style = $('picture').style;
    style.width = Math.max(1,width*scale*zoom)+'px'; style.height = Math.max(1,height*scale*zoom)+'px';
    $('minus').disabled = zoom<=1; $('plus').disabled=zoom>=8;
    if (zoom===1) {view.scrollTop=0;view.scrollLeft=0;}
  }
  $('minus').onclick=()=>resize(zoom/1.5);
  $('plus').onclick=()=>resize(zoom*1.5);
  $('fit').onclick=()=>resize(1);
  window.addEventListener('resize',()=>resize(zoom));
  function activate(row) {
    for (const r of rows) {
      r.el.classList.toggle('active',r===row);
      if (r.region) r.region.classList.toggle('on',r===row);
    }
    if (row.region && zoom>1) row.region.scrollIntoView({block:'nearest',inline:'nearest'});
  }
  function toggle(row,yes) {
    row.checked=yes; row.check.checked=yes; dirty=true;
    if (row.region) row.region.classList.toggle('off',!yes);
  }
  function build(items) {
    $('lines').textContent = $('regions').textContent = '';
    rows = items.map((r,index)=>{
      const el = document.createElement('div');
      el.className=live?'line native':'line';
      const check=document.createElement('input'), number=document.createElement('span');
      check.type='checkbox';check.checked=true;
      check.setAttribute('aria-label','勾选第 '+(index+1)+' 行');
      number.className='n';number.textContent=index+1;
      const t=document.createElement('textarea');
      t.value=r.text; t.rows=Math.min(4,Math.max(1,Math.ceil(r.text.length/16),r.text.split(/\r?\n/).length));
      t.maxLength=live?12000:1000;
      t.setAttribute('aria-label','文字 '+(index+1));
      t.title='原文：'+(r.raw||r.text);
      const row={...r,index,el,check,checked:true,angle:0};
      check.onchange=()=>{toggle(row,check.checked);renderState();};
      t.onfocus=()=>activate(row);
      t.oninput=()=>{row.text=t.value;dirty=true;renderState();};
      el.append(check,number,t);
      if (!live) {
        const [l,y,right,bottom]=r.box;
        row.angle=(bottom-y>2.4*(right-l) && /^[A-Za-z0-9 .]+$/.test(r.text))?-90:0;
        const a=document.createElement('input');
        a.type='number';a.min='-180';a.max='180';a.value=row.angle;
        a.title='旋转角度（°），负数为顺时针';a.setAttribute('aria-label','第 '+(index+1)+' 行角度');
        a.oninput=()=>{row.angle=a.valueAsNumber;dirty=true;renderState();};
        a.onfocus=()=>activate(row);
        el.appendChild(a);
        const region=document.createElement('button');
        region.title=(index+1)+' · '+r.text;region.setAttribute('aria-label',region.title);
        Object.assign(region.style,{left:l/width*100+'%',top:y/height*100+'%',width:(right-l)/width*100+'%',height:(bottom-y)/height*100+'%'});
        region.onclick=()=>{t.focus();t.scrollIntoView({block:'nearest'});};
        $('regions').appendChild(region);row.region=region;
      }
      $('lines').appendChild(el);
      return row;
    });
    renderState();
  }

  $('scan').onclick=()=>askDiscard(()=>task(async()=>{
    reset(); status('正在读取选区…');
    try {
      const [type,token,...data]=await host('prepare');
      id=token;live=type==='text';
      if (live) {
        build(data.map(s=>({text:decodeURIComponent(s)})));
        status('原生文字 · 本地读取，保留原文本框样式'); return;
      }
      try {
        const fs=node.require('fs'), path=decodeURIComponent(data[0]);
        if (fs.statSync(path).size>8*1024*1024) throw Error('预览超过 8 MB，请缩小选区');
        bytes=fs.readFileSync(path);
      } finally { await host('release',id); }
      const img=$('preview');
      img.src='data:image/png;base64,'+bytes.toString('base64');
      await img.decode();
      width=img.naturalWidth;height=img.naturalHeight;
      $('pixels').textContent=width+' × '+height+' px';
      renderState();resize(1);
      status('仅本地预览，尚未上传');
    } catch(e) { reset(); throw e; }
  }));
  $('read').onclick=()=>{
    if (!client.active()) return login();
    if (busy || !bytes || rows.length) return;
    task(async()=>{
      await host('verify',id);
      status('正在识别选区…');
      const result=await client.recognize(bytes);
      if (result.width!==width || result.height!==height || !Array.isArray(result.lines))
        throw Error('返回的图像尺寸与选区不符，未写入');
      if (!result.lines.length) throw Error('没有识别到可定位的文字，请缩小选区');
      build(result.lines);
      status('识别完成 · '+rows.length+' 行，请核对繁简体和角度','done');
    });
  };
  $('all').onchange=()=>{
    for (const r of rows) toggle(r,$('all').checked);
    renderState();
  };
  $('copy').onclick=()=>{
    const temp=document.createElement('textarea');
    temp.value=selected().map(r=>r.text).join('\n');
    document.body.appendChild(temp);
    try {
      temp.select();
      if (!document.execCommand('copy')) throw Error();
      status('已复制 '+selected().length+' 行','done');
    } catch (_) { status('复制失败，可在文字框中手动选择','warn'); }
    finally { temp.remove(); }
  };
  $('apply').onclick=()=>task(async()=>{
    const items=selected();
    if (!id || !items.length) return;
    const body=[ $('color').value.slice(1), enc($('font').value) ];
    for(const r of items) {
      const fields=[enc(r.text),r.index];
      if(!live) fields.push(...r.box.map((v,i)=>v/(i%2?height:width)),r.angle);
      body.push(fields.join(','));
    }
    const payload=body.join('|');
    if (payload.length>240000) throw Error('文字过多，请先分区识别');
    status('正在生成新图层…');
    const result=await host('restore',id,payload);
    reset();
    status('已在「AI 识别文字」图层生成 '+result[1]+' 个文本框','done');
  });
  renderState();
  if (!cep) {status('请从 Illustrator 打开面板','warn');$('scan').disabled=true;return;}
  host('fonts').then(([, ...fonts])=>{
    const opts=document.createDocumentFragment();
    for (const entry of fonts) {
      const [key,label]=entry.split(',').map(decodeURIComponent);
      opts.appendChild(new Option(label,key,false,key==='MicrosoftYaHei'));
    }
    $('font').appendChild(opts);
  }).catch(()=>status('无法读取字体列表，将使用默认字体','warn'));
})();
