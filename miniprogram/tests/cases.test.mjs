import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { previewQueue, guardCases } from '../src/utils/case-preview.js';
import vm from 'node:vm';
import { caseLayout, caseColumns, caseWindow, caseGroups, boundPhoto } from '../src/utils/cases.js';

const source = path => readFileSync(new URL('../src/' + path, import.meta.url), 'utf8');

test('waterfall preserves aspect ratios and balances the next page without moving tiles', () => {
  const items = [2,1,0.5,1].map((height, id) => ({ id, height, width: 1 }));
  const columns = caseColumns(items, 336);
  assert.deepEqual(columns.map(col => col.map(item => item.pixels)), [[300],[150,75,150]]);
  assert.deepEqual(caseColumns(items.slice(0,3),336)[1], columns[1].slice(0,2));
  assert.deepEqual(caseColumns([],375), [[],[]]);
});

test('layout follows the parent category and preserves three-column pagination', () => {
  const gift = caseLayout('礼盒案例');
  assert.deepEqual(gift, { count:2, padding:12, gap:12, rowGap:14, radius:0 });
  assert.deepEqual(caseLayout('新分类'), gift);
  const pouch = caseLayout('泡袋案例');
  assert.deepEqual(pouch, { count:3, padding:12, gap:10, rowGap:12, radius:8 });
  assert.deepEqual(caseLayout('小盒子案例'), { ...pouch, radius:0 });
  const items = [3,1,2,1,1].map((height,id) => ({width:1,height,id}));
  const columns = caseColumns(items,344,pouch);
  assert.deepEqual(columns.map(col => col.map(i => i.pixels)), [[300],[100,100],[200,100]]);
  assert.deepEqual(caseColumns(items.slice(0,4),344,pouch)[1], columns[1]);
  assert.equal(caseColumns(items,644,pouch)[0][0].pixels,600);
});

test('cases tab supports pre-upgrade navigation and admin icons', () => {
  const pages = JSON.parse(source('pages.json'));
  const paths = pages.tabBar.list.map(item => '/' + item.pagePath);
  assert.equal(paths[2], '/pages/cases/index');
  let bar, casesEnabled;
  const saved = paths.filter((_,i) => i !== 2).map(pagePath => ({pagePath,iconPath:pagePath+'.png'}));
  vm.runInNewContext(source('custom-tab-bar/index.js'), {
    Component(config) { bar = config; }, wx: { getStorageSync: () => ({items:saved, casesEnabled}) },
  });
  const refresh = () => bar.methods.refreshItems.call({setData(data){bar.data = data;}});
  refresh();
  assert.equal(bar.data.list[3].iconPath, '/pages/orderflow/index.png');
  assert.equal(bar.data.list[2].iconPath, '/static/tabbar/cases.png');
  saved.push({pagePath:paths[2],iconPath:'normal',selectedIconPath:'active'});
  refresh();
  assert.equal(bar.data.list[2].selectedIconPath,'active');
  casesEnabled = false;
  refresh();
  assert.deepEqual(Array.from(bar.data.list, item => item.value), ['home','category','order','my']);
  casesEnabled = true;
  refresh();
  assert.equal(bar.data.list[2].selectedIconPath,'active');
});

test('latest search wins, pagination appends and preview shares selected case', async () => {
  const code = source('pages/cases/index.vue').split('<script>')[1].split('</script>')[0]
    .replace(/^import .*$/gm,'').replace('export default', 'page =');
  let resolveOld;
  const old = new Promise(resolve => { resolveOld = resolve; });
  const rows = id => ({list:[{url:id,token:id,cover_url:id+'-cover',thumbnail_url:id+'-small'}],next_cursor:id});

  const ctx = { setTimeout, clearTimeout, SjSearchBar:{},caseGroups, getCurrentPages:()=>[], PAGE_ROUTES:{cases:'/pages/cases/index'}, buildShareOptions:o=>o, buildApiUrl:path=>path, uni:{},
    request(path,{data}) {
      if (path.endsWith('categories')) return {list:[{id:1,name:'泡袋案例'},{id:2,name:'礼盒案例'}]};
      return data.keyword === 'old' ? old : rows(data.before_id ? 'second' : 'first');
    } };
  vm.runInNewContext(code,ctx);
  const page = {...ctx.page.data(), ...ctx.page.methods, keyword:'old'};
  const pending = page.load(true);
  await Promise.resolve();
  page.keyword = 'new';
  await page.load(true);
  resolveOld(rows('old'));
  await pending;
  await page.load(false);
  page.preview('second');
  assert.equal(page.parent,2);
  assert.equal(page.index,1);
  page.photo = page.items[page.index];
  const share = ctx.page.onShareAppMessage.call(page);
  assert.equal(share.path,'/pages/cases/index?case=second');
  assert.equal(share.imageUrl,'second-cover');
  page.close();
  assert.equal(page.index,-1);
});

test('case labels grouped once and zoom constrained to actual image',()=>{
  const rows = [1,2].map(id=>({parent_id:10,parent_name:'礼盒案例',id,label:'子类'+id}));
  const groups = caseGroups(rows);
  assert.equal(groups.length,1);
  assert.deepEqual(groups[0].children.map(c=>c.name),['全部','子类1','子类2']);
  assert.deepEqual(boundPhoto(300,500,{width:600,height:300},2,300,200),{scale:2,x:150,y:0});
});

test('shared case opens in its weighted position across composite cursor pages', async () => {
  const code = source('pages/cases/index.vue').split('<script>')[1].split('</script>')[0]
    .replace(/^import .*$/gm,'').replace('export default', 'page =');
  const token = 'a'.repeat(32);
  const row = id => ({token:id, url:id, thumbnail_url:id+'-small', cover_url:id+'-cover', category_id:13});
  const cursors = [];
  const ctx = { setTimeout, clearTimeout, SjSearchBar:{}, caseGroups, getCurrentPages:()=>[], buildApiUrl:path=>path,
    request(path,{data}) {
      if (path.endsWith('categories')) return {list:[{id:13,parent_id:10,parent_name:'礼盒案例',name:'礼盒案例 / 测试'}]};
      if (data.token) return {list:[row(token)]};
      cursors.push(data.before_id);
      return data.before_id ? {list:[row('middle'),row(token)],next_cursor:'10:80'}
        : {list:[row('highest')],next_cursor:'12:15'};
    } };
  vm.runInNewContext(code,ctx);
  const page = {...ctx.page.data(), ...ctx.page.methods, token};
  await page.load(true);
  assert.deepEqual(cursors,['','12:15']);
  assert.equal(page.cursor,'10:80');
  assert.equal(page.index,2);
  page.close();
  assert.deepEqual(Array.from(page.items,item=>item.token),['highest','middle',token]);
});

test('preview queue prioritizes selected file, merges, retries and cancels stale jobs', () => {
  const jobs = [], removed = [], updates = [];
  const api = {
    getFileSystemManager: () => ({
      unlink: ({filePath}) => removed.push(filePath),
      stat: ({success}) => success({stats:{size:40}}),
    }),
    downloadFile(opts) { jobs.push(opts); return {abort(){opts.aborted = true; opts.fail();}}; },
  };
  const items = Array.from({length:30},(_,id)=>({url:'url'+id}));
  const queue = previewQueue(api,(url,path)=>updates.push([url,path]),80);
  queue.focus(items,4);
  queue.focus(items,4);
  assert.deepEqual(jobs.map(j=>j.url),['url4','url5','url3']);
  jobs[0].success({tempFilePath:'file4',statusCode:200});
  jobs[1].fail();
  assert.equal(jobs[4].url,'url5');
  queue.focus(items,20);
  assert.ok(jobs[4].aborted);
  jobs[4].success({tempFilePath:'old',statusCode:200});
  assert.deepEqual(removed,['old']);
  assert.deepEqual(updates,[['url4','file4']]);
  jobs[5].success({tempFilePath:'file20',statusCode:200});
  jobs[6].success({tempFilePath:'file21',statusCode:200});
  assert.ok(removed.includes('file4'));
  queue.focus(items,20);
  assert.equal(jobs.filter(j=>j.url==='url20').length,1);
  queue.dispose();
  assert.ok(removed.includes('file20') && removed.includes('file21'));
});

test('guard masks recording, ignores late callbacks and restores capture when leaving', () => {
  const effects=[], masks=[];
  let listener, query;
  const release = guardCases({
    setVisualEffectOnCapture: o => effects.push(o.visualEffect),
    onScreenRecordingStateChanged: fn => { listener=fn; },
    offScreenRecordingStateChanged: fn => { assert.equal(fn,listener); },
    getScreenRecordingState: o => { query=o.success; },
  }, v=>masks.push(v));
  listener({state:'start'});
  query({state:'off'});
  release();
  listener({state:'start'});
  assert.deepEqual(effects,['hidden','none']);
  assert.deepEqual(masks,[true,false]);
  guardCases({},()=>{})();
});

test('visible tiles precede the next two rows in each independent column', () => {
  const cols = caseColumns(Array.from({length:30}, (_,id) => ({
    thumbnail_url: id, width:100, height:id===0 ? 250 : 100,
  })),236);
  assert.deepEqual(caseWindow(cols,0,180),[0,1,2,3,4,5,6]);
  assert.equal(caseWindow(cols,260,420).includes(0), false);
  assert.deepEqual(caseWindow([],0,800),[]);
});

test('cold entry uses one call, re-entry keeps local files, changes invalidate them', async () => {
  const code = source('pages/cases/index.vue').split('<script>')[1].split('</script>')[0]
    .replace(/^import .*$/gm,'').replace('export default', 'page =');
  const requests = [], jobs = [], removed = [];
  const row = id => ({token:id,url:id,thumbnail_url:id+'-s',cover_url:id+'-c',width:300,height:300});
  const group = [{id:10,name:'礼盒案例'}];
  let version='a', rows=[row('first'),row('second')];
  const wx = {
    downloadFile(options) { jobs.push(options); return {abort(){options.cancelled=true;}}; },
    getFileSystemManager: () => ({
      stat: ({success}) => success({stats:{size:500}}),
      unlink: ({filePath}) => removed.push(filePath),
    }),
  };
  const ctx = { wx, previewQueue, caseWindow, caseColumns, caseLayout, caseGroups,
    setTimeout, clearTimeout, SjSearchBar:{}, getCurrentPages:()=>[],buildApiUrl:path=>path,
    request(path,{data}) {
      requests.push({path,data});
      if (path.endsWith('/list')) return {list:rows, next_cursor:''};
      if (data.version===version) return {list:group,version,unchanged:true};
      return {list:group,version,page:{list:rows,next_cursor:''}};
    } };
  vm.runInNewContext(code,ctx);
  const page = {...ctx.page.data(), ...ctx.page.methods, shown:true};
  for (const [name,get] of Object.entries(ctx.page.computed)) Object.defineProperty(page,name,{get});
  page.prepareQueues();
  await page.load(true);
  assert.equal(requests.length,1);
  assert.equal(requests[0].data.first_page,1);
  assert.deepEqual(jobs.map(job=>job.url),['first-s','second-s']);
  jobs[0].success({statusCode:200,tempFilePath:'file1'});
  jobs[1].success({statusCode:200,tempFilePath:'file2'});
  page.preview('first');
  assert.equal(page.photo.thumb,'file1');
  jobs[2].success({statusCode:200,tempFilePath:'large1'});
  page.pause();
  page.shown = true;
  page.prepareQueues();
  await page.load(true,true);
  assert.equal(requests[1].data.version,'a');
  assert.equal(page.photo.local,'large1');
  assert.equal(jobs.filter(job=>job.url==='first-s'||job.url==='first').length,2);
  version='b'; rows=[row('replacement')];
  await page.load(true,true);
  assert.equal(page.index,-1);
  assert.ok(removed.includes('file1') && removed.includes('large1'));
  assert.equal(page.items[0].url,'replacement');
  await page.load(true,false,true);
  assert.ok(requests.at(-1).path.endsWith('/list'));
  page.pause();
  page.clearQueues();
});
