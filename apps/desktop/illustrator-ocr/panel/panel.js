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
        if (!['ok','image','text','fonts','done','source'].includes(parts[0])) return reject(new Error('Illustrator 未响应，请重新打开面板'));
        resolve(parts);
      });
    });
  }
  const layout=window.SJLayout;
  let mode='smart', manual=null, groups=[], marked=null;
  const outputs=()=>layout.output(groups);
  const selected=()=>outputs().flat();

  function renderGroups() {
    groups=live || mode==='lines' ? rows.map(r=>[r]) :
      mode==='manual' ? manual : layout.smart(rows);
    const list=$('lines');
    list.textContent='';
    for (const box of $('regions').querySelectorAll('.blockBox')) box.remove();
    let number=0, paragraph=0;
    groups.forEach(g=>{
      let box=null;
      if (g.length>1) {
        const head=document.createElement('div');
        head.className='blockTitle';
        head.textContent='段落 '+(++paragraph)+' · '+g.length+' 行';
        if (mode==='manual' && !marked) {
          const split=$('splitTool').content.firstElementChild.cloneNode(true);
          split.onclick=()=>{
            manual=layout.split(manual,g);
            dirty=true;
            renderGroups();
            status('已拆为 '+g.length+' 个文本框');
          };
          head.appendChild(split);
        }
        list.appendChild(head);
        const [l,y,right,bottom]=layout.bounds(g);
        box=document.createElement('span');
        box.className='blockBox';
        Object.assign(box.style,{left:l/width*100+'%',top:y/height*100+'%',
          width:(right-l)/width*100+'%',height:(bottom-y)/height*100+'%'});
        $('regions').prepend(box);
      }
      for (const row of g) {
        row.block=box;
        row.el.querySelector('.n').textContent=++number;
        row.check.setAttribute('aria-label','勾选第 '+number+' 行');
        row.el.querySelector('textarea').setAttribute('aria-label','文字 '+number);
        if (row.region) {
          row.region.title=number+' · '+row.text;
          row.region.setAttribute('aria-label',row.region.title);
          row.el.querySelector('input[type=number]').setAttribute('aria-label','第 '+number+' 行角度');
        }
        list.appendChild(row.el);
      }
    });
    renderState();
  }
  function choose(row,yes) {
    if (marked) {
      if (yes) marked.add(row);
      else marked.delete(row);
    } else toggle(row,yes);
    renderState();
  }
  for (const button of $('modes').children) {
    button.onclick=()=>{
      if (mode===button.dataset.mode || marked || busy) return;
      if (button.dataset.mode==='manual' && !manual) manual=groups.map(g=>g.slice());
      mode=button.dataset.mode;
      renderGroups();
      status('已切换至'+button.textContent);
    };
  }
  $('mark').onclick=()=>{
    marked=new Set();
    renderGroups();
    status('选择要合并到同一个文本框的行');
  };
  $('cancelMerge').onclick=()=>{marked=null; renderGroups(); status('已取消选行');};
  $('merge').onclick=()=>{
    try { manual=layout.combine(manual,marked); }
    catch(e) { status(e.message,'warn');return; }
    const count=marked.size;
    marked=null;
    dirty=true;
    renderGroups();
    status('已将 '+count+' 行合为一个段落','done');
  };
  $('separate').onclick=()=>{
    manual=rows.map(r=>[r]);
    dirty=true;
    renderGroups();
    status('已拆为单行');
  };
  function updateLayout() {
    if (manual) manual=manual.flatMap(g=>{
      const horizontal=g.filter(r=>r.angle===0);
      const rotated=g.filter(r=>r.angle!==0).map(r=>[r]);
      return horizontal.length ? [horizontal,...rotated] : rotated;
    });
    renderGroups();
  }
  function renderState() {
    const auth = client.active(), list = selected(), any = !!rows.length;
    $('textMode').disabled=$('hdMode').disabled=busy;
    $('textMode').setAttribute('aria-pressed',String(!upscale));
    $('hdMode').setAttribute('aria-pressed',String(upscale));
    $('apply').hidden=upscale;
    $('scan').disabled = busy;
    $('account').textContent = auth ? username : '登录';
    $('user').title = auth ? username : '登录北极星';
    $('user').disabled = busy || auth;
    $('exit').hidden = !auth; $('exit').disabled = busy;
    $('empty').hidden = upscale || !!id;
    $('kind').textContent = !id ? '未选取' : live ? '本地文字' : '加强版 OCR';
    hd.render(upscale,busy);
    $('stage').hidden = !bytes;
    $('confirm').hidden = !bytes || any;
    $('read').disabled = busy;
    $('results').hidden = !any;
    $('settings').hidden = live;
    const count=marked ? marked.size : list.length;
    $('all').checked = any && count === rows.length;
    $('all').indeterminate = count > 0 && count < rows.length;
    $('total').textContent = marked ? '待合并 '+count+' 行' :
      list.length+' / '+rows.length+' 行 · '+outputs().length+' 框';
    $('modes').hidden=live;
    $('manual').hidden=live || mode!=='manual';
    $('results').classList.toggle('manual',!$('manual').hidden);
    for (const b of $('modes').children) {
      b.setAttribute('aria-pressed',String(mode===b.dataset.mode));
      b.disabled=busy || !!marked;
    }
    $('mark').hidden=$('separate').hidden=!!marked;
    $('merge').hidden=$('cancelMerge').hidden=!marked;
    $('merge').textContent='合并 ('+count+')';
    $('merge').disabled=busy || count<2;
    $('mark').disabled=busy || rows.length<2;
    $('separate').disabled=busy || !groups.some(g=>g.length>1);
    $('cancelMerge').disabled=busy;
    $('lines').classList.toggle('picking',!!marked);
    for (const row of rows) {
      row.check.checked=marked ? marked.has(row) : row.checked;
      row.el.classList.toggle('chosen',!!marked && marked.has(row));
      if (row.region) row.region.classList.toggle('off',!row.check.checked);
    }
    $('apply').disabled = busy || !!marked || !list.length || list.some(r => !r.text.trim() || !Number.isFinite(r.angle) || Math.abs(r.angle)>180);
    $('copy').hidden=$('clear').hidden=!!marked;
    $('copy').disabled = !list.length || busy;
    $('clear').disabled = busy;
    $('all').disabled = busy;
    $('font').disabled = busy; $('color').disabled = busy;
    for (const el of $('lines').querySelectorAll('textarea,input,button')) el.disabled = busy || (!!marked && el.type!=='checkbox');
  }
  async function task(fn) {
    if (busy) return;
    busy = true; renderState();
    try { await fn(); }
    catch (e) { status(e.message || '操作失败','warn'); }
    finally { busy = false; renderState(); }
  }
  function reset() {
    hd.clear();
    id = ''; bytes = null; rows = []; dirty = live = false;
    groups=[]; manual=marked=null; mode='smart';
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
    document.querySelector('nav').inert = true;
    (login ? $('name') : $('cancel')).focus();
  }
  function close() {
    $('shade').hidden = true; dialog = null; $('password').value = '';
    for (const tag of ['nav','header','main','footer']) document.querySelector(tag).inert = false;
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
    if (hd.hasResult()) return open('放弃高清结果？','放弃结果','尚未替换的高清图将被清除。',()=>{close();fn();});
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
      if (r.block) r.block.classList.toggle('on',r.block===row.block);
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
      number.className='n';
      const t=document.createElement('textarea');
      t.value=r.text; t.rows=Math.min(4,Math.max(1,Math.ceil(r.text.length/16),r.text.split(/\r?\n/).length));
      t.maxLength=live?12000:1000;
      t.title='原文：'+(r.raw||r.text);
      const row={...r,index,el,check,checked:true,angle:0};
      check.onchange=()=>choose(row,check.checked);
      el.onclick=e=>{ if (marked && e.target!==check) choose(row,!check.checked); };
      t.onfocus=()=>activate(row);
      t.oninput=()=>{row.text=t.value;dirty=true;renderState();};
      el.append(check,number,t);
      if (!live) {
        const [l,y,right,bottom]=r.box;
        row.angle=(bottom-y>2.4*(right-l) && /^[A-Za-z0-9 .]+$/.test(r.text))?-90:0;
        const a=document.createElement('input');
        a.type='number';a.min='-180';a.max='180';a.value=row.angle;
        a.title='旋转角度（°），负数为顺时针';
        a.oninput=()=>{row.angle=a.valueAsNumber;dirty=true;renderState();};
        a.onfocus=()=>activate(row);
        a.onchange=()=>{if (mode!=='lines' || manual) updateLayout();};
        el.appendChild(a);
        const region=document.createElement('button');
        Object.assign(region.style,{left:l/width*100+'%',top:y/height*100+'%',width:(right-l)/width*100+'%',height:(bottom-y)/height*100+'%'});
        region.onclick=()=>{
          if (busy) return;
          if (marked) choose(row,!check.checked);
          else t.focus();
          el.scrollIntoView({block:'nearest'});
        };
        $('regions').appendChild(region);row.region=region;
      }
      return row;
    });
    renderGroups();
  }

  let upscale=false;
  const hd=window.SJUpscale({$,host,node,client,task,status,login,open,close});
  function switchMode(next) {
    if (next===upscale) return;
    askDiscard(()=>{upscale=next;reset();status('待获取选区');});
  }
  $('textMode').onclick=()=>switchMode(false);
  $('hdMode').onclick=()=>switchMode(true);
  $('scan').onclick=()=>askDiscard(()=>task(async()=>{
    reset(); status('正在读取选区…');
    if (upscale) return hd.capture();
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
    if (marked) marked=new Set($('all').checked ? rows : []);
    else for (const r of rows) toggle(r,$('all').checked);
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
    const items=outputs();
    if (!id || marked || !items.length) return;
    const body=[ $('color').value.slice(1), enc($('font').value) ];
    for(const group of items) {
      body.push(group.map(r=>{
        const fields=[enc(r.text),r.index];
        if(!live) fields.push(...r.box.map((v,i)=>v/(i%2?height:width)),r.angle);
        return fields.join(',');
      }).join(';'));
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
