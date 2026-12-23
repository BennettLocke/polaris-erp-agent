import { DEFAULT_STUDIO, parseStudio, serializeStudio } from './studio-profile.js';

const $ = id => document.getElementById(id);
const draftKey = 'glb-preview:studio:v2';
const libraryKey = draftKey + ':library';
const legacyKey = 'glb-preview:miniapp-profile:v1';

export function createLibrary(get, restore) {
  let saved = '', token, reference, comparison;
  const status = (message, error = false) => {
    $('profile-status').dataset.error = String(error);
    $('profile-status').textContent = message;
    if ($('schemes').open) $('library-status').textContent = message;
  };
  const refresh = () => status(saved === serializeStudio(get()) ? '已保存到本地文件' : '未保存到文件');
  const ready = (async () => {
    const initial = get();
    let draft, legacy, diskLegacy;
    try {
      const text = localStorage.getItem(draftKey);
      legacy = localStorage.getItem(legacyKey);
      if (text) draft = parseStudio(text);
    } catch { /* Fall back to the disk copy. */ }
    try {
      const res = await fetch('/__studio-profile', {cache:'no-store'});
      const data = await res.json();
      if (!res.ok) throw Error();
      token = data.token;
      if (data.migrated && data.profile) diskLegacy = parseStudio(JSON.stringify(data.profile));
      if (data.profile && !data.migrated) {
        saved = serializeStudio(parseStudio(JSON.stringify(data.profile)));
        $('profile-status').title = data.file;
      }
    } catch { status('本地服务不可用，可导出 JSON',true); }
    const migrated = !saved && !draft && !!diskLegacy;
    if (!saved && !draft) {
      try { if (legacy) draft = parseStudio(legacy); } catch { /* Prefer the imported disk profile. */ }
      draft ||= diskLegacy;
    }
    const unchanged = initial === get();
    if (unchanged && (draft || saved)) restore(draft || parseStudio(saved),false);
    if (token) {
      refresh();
      if (migrated && unchanged) status('已载入旧版方案');
    }
  })();
  $('profile-save').onclick = async () => {
    $('profile-save').disabled = true;
    try {
      await ready;
      if (!token) throw Error('请刷新页面重试或导出 JSON');
      const body = serializeStudio(get());
      const result = await fetch('/__studio-profile',{method:'POST',body,headers:{'Content-Type':'application/json','X-Profile-Token':token}});
      const data = await result.json();
      if (!result.ok) throw Error(data.error || '保存失败');
      saved = body;
      $('profile-status').title = data.file;
      refresh();
    } catch(e) { status(e.message,true); }
    finally { $('profile-save').disabled = false; }
  };
  $('profile-export').onclick = () => {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([serializeStudio(get())],{type:'application/json'}));
    a.download = 'studio-profile-v2.json';
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href),1000);
  };
  $('profile-import').onclick = () => $('profile-file').click();
  $('profile-file').onchange = async e => {
    const file = e.target.files[0];
    e.target.value = '';
    if (!file) return;
    try {
      if (file.size > 65536) throw Error('文件超过 64 KB');
      restore(parseStudio(await file.text()));
      $('schemes').close();
    } catch { status('无法导入，请检查方案文件',true); }
  };

  function entries() {
    const list = JSON.parse(localStorage.getItem(libraryKey) || '[]');
    if (!Array.isArray(list)) throw Error('方案库格式无效');
    return list;
  }
  function write(list) {
    localStorage.setItem(libraryKey,JSON.stringify(list));
    renderEntries();
  }
  function safely(fn) {
    return () => {
      try { fn(); }
      catch { $('library-status').textContent = '本机方案库读写失败，请导出 JSON 备份'; }
    };
  }
  function renderEntries() {
    const list = entries();
    $('entries').replaceChildren();
    for (const [i, item] of list.entries()) {
      const row = document.createElement('div');
      row.className = 'row';
      const use = document.createElement('button');
      use.textContent = item.name;
      use.title = item.name;
      use.onclick = safely(() => {
        restore(parseStudio(item.text));
        $('schemes').close();
      });
      row.append(use);
      for (const [title, fn] of [
        ['改名', () => {
          const value = prompt('方案名称',item.name)?.trim().slice(0,32);
          if (!value || value === item.name) return;
          if (list.some(entry => entry.name === value)) return status('此名称已存在',true);
          item.name = value;
          write(list);
        }],
        ['删除', () => { if (confirm('删除方案「'+item.name+'」？')) write(list.filter((_,j) => i !== j)); }],
      ]) {
        const button = document.createElement('button');
        button.textContent = title;
        button.onclick = safely(fn);
        row.append(button);
      }
      $('entries').append(row);
    }
  }
  $('library').onclick = safely(() => {
    $('schemes').showModal();
    $('library-status').textContent = '命名方案保存在当前浏览器';
    renderEntries();
  });
  $('close-library').onclick = () => $('schemes').close();
  $('save-as').onclick = safely(() => {
    const name = $('scheme-name').value.trim();
    if (!name) return $('scheme-name').focus();
    const list = entries();
    const old = list.find(entry => entry.name === name);
    if (old && !confirm('覆盖同名方案？')) return;
    write([{name,text:serializeStudio(get())},...list.filter(entry => entry !== old)]);
    $('scheme-name').value = '';
    $('library-status').textContent = '已保存到当前浏览器';
  });
  $('defaults').onclick = () => { restore(structuredClone(DEFAULT_STUDIO)); $('schemes').close(); };
  for (const id of ['profile-save','library']) $(id).addEventListener('click',endCompare,true);
  $('pin').onclick = () => {
    endCompare();
    reference = get();
    $('compare').disabled = false;
    status('已记录 A');
  };
  function endCompare() {
    if (!comparison) return;
    const current = comparison;
    comparison = null;
    $('inspector').inert = false;
    $('rail').inert = false;
    $('compare').setAttribute('aria-pressed','false');
    $('compare').textContent = 'A/B';
    restore(current,false,true);
    refresh();
  }
  $('compare').onclick = () => {
    if (comparison) return endCompare();
    comparison = get();
    $('inspector').inert = true;
    $('rail').inert = true;
    restore({...reference,view:comparison.view,motion:comparison.motion},false,true);
    $('compare').setAttribute('aria-pressed','true');
    $('compare').textContent = '看 B';
    status('对比中 · A');
  };
  return { ready, endCompare, changed() {
    refresh();
    try { localStorage.setItem(draftKey,serializeStudio(get())); }
    catch { status('草稿未保存，请保存到文件',true); }
  } };
}
