import { useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { Copy, Search, Send, X, UsersRound } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Empty } from '@/components/ui/empty';
import './src/styles/tokens.generated.css';
import './src/styles.css';
import './src/styles/wecom-sidebar.css';

let csrf;
async function api(path, body) {
  const res = await fetch('/wecom-sidebar/api/' + path, body ? {
    method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Sidebar-CSRF': csrf },
    body: JSON.stringify(body),
  } : {});
  const result = await res.json();
  if (!res.ok) throw new Error(result.msg || '请求失败，请重试');
  return result.data;
}

const jsApiList = ['getCurExternalChat', 'getCurExternalContact', 'sendChatMessage'];
async function connect(retry = false) {
  const wx = window.wx;
  if (!wx?.agentConfig) throw new Error('请从企业微信聊天工具栏打开');
  const sign = await api('sign', { url: location.href.split('#')[0], retry });
  try {
    await new Promise((resolve, reject) => {
      const timer = setTimeout(reject, 10000);
      let finished = false;
      const finish = fn => () => { finished = true; clearTimeout(timer); fn(); };
      wx.config({ ...sign.corp, appId: sign.corpId, jsApiList });
      wx.error(finish(reject));
      wx.ready(() => {
        if (finished) return;
        wx.agentConfig({ ...sign.agent, corpid: sign.corpId, agentid: sign.agentId,
          jsApiList, success: finish(resolve), fail: finish(reject) });
      });
    });
  } catch {
    if (!retry) return connect(true);
    throw new Error('企微授权失败，请重新打开侧边栏');
  }
}

function invoke(name, params = {}) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('企微未响应，请先检查当前会话')), name === 'sendChatMessage' ? 30000 : 1600);
    window.wx.invoke(name, params, result => {
      clearTimeout(timer);
      if (result.err_msg === name + ':ok') resolve(result);
      else reject(new Error('发送未完成，请检查当前会话和应用权限'));
    });
  });
}

async function suggestion() {
  const group = await invoke('getCurExternalChat').catch(() => null);
  if (group?.chatId) return api('suggestion', { chatId: group.chatId });
  const contact = await invoke('getCurExternalContact');
  return api('suggestion', { externalUserId: contact.userId || contact.externalUserId });
}

function Unbound({ userId }) {
  const [label, setLabel] = useState('复制 UserId');
  return <section className="binding">
    <h2>请先绑定员工账号</h2>
    <p>请将下方 UserId 发给管理员，在后台「员工与角色管理」中填入并保存，再重新打开侧边栏。</p>
    <strong>{userId}</strong>
    <Button onClick={async () => {
      try { await navigator.clipboard.writeText(userId); setLabel('已复制'); }
      catch { setLabel('请长按上方文字复制'); }
    }}><Copy />{label}</Button>
  </section>;
}

function Sidebar() {
  const [config, setConfig] = useState(null);
  const [ready, setReady] = useState(false);
  const [tab, setTab] = useState('designs');
  const [q, setQ] = useState('');
  const [hint, setHint] = useState('');
  const [items, setItems] = useState([]);
  const [page, setPage] = useState(1);
  const [more, setMore] = useState(false);
  const [loading, setLoading] = useState(false);
  const [message, setMessage] = useState('');
  const [sdkError, setSdkError] = useState('');
  const [busy, setBusy] = useState('');
  const [sent, setSent] = useState(null);
  const lock = useRef(false);
  const edited = useRef(false);
  const sales = tab === 'sales';
  const pending = sales && !config?.salesEnabled;

  useEffect(() => {
    async function start() {
      const info = await api('bootstrap');
      setConfig(info);
      if (info.unbound) return;
      csrf = info.csrf;
      if (!info.designs) setTab('sales');
      if (!info.appId) throw new Error('请管理员配置小程序 AppID');
      await connect();
      setReady(true);
      const match = await suggestion().catch(() => null);
      if (match?.keyword && !edited.current) {
        setHint(match.keyword);
        setQ(match.keyword);
      }
    }
    start().catch(e => setSdkError(e.message));
  }, []);

  useEffect(() => {
    if (!config || config.unbound) return;
    let current = true;
    setLoading(true);
    setMore(false);
    if (page === 1) setItems([]);
    const timer = setTimeout(async () => {
      try {
        const data = await api(tab + '?' + new URLSearchParams({ q, page }));
        if (current) {
          setItems(old => page === 1 ? data.items : [...old, ...data.items]);
          setMore(data.more);
        }
      } catch (e) { if (current) setMessage(e.message); }
      finally { if (current) setLoading(false); }
    }, 200);
    return () => { current = false; clearTimeout(timer); };
  }, [config, tab, q, page]);

  function search(value) {
    edited.current = true;
    setHint('');
    setPage(1);
    setQ(value);
    setMessage('');
  }

  async function send(item) {
    if (lock.current || !ready || pending) return;
    lock.current = true;
    setBusy(item.ref);
    setMessage('');
    const path = sales ? 'sales-shares' : 'design-shares';
    try {
      const grant = await api(path, { ref: item.ref });
      await invoke('sendChatMessage', { msgtype: 'miniprogram', miniprogram: {
        appid: config.appId, title: sales ? '销售订单确认' : '设计稿确认',
        imgUrl: grant.coverUrl,
        page: (sales ? 'pages/sales-share/index.html?s=' : 'pages/design/preview.html?s=') + grant.token,
      } });
      setSent({ path, id: grant.shareId });
      setMessage('卡片已发送');
    } catch (e) { setMessage(e.message); }
    finally { lock.current = false; setBusy(''); }
  }

  if (config?.unbound) return <Unbound userId={config.userId} />;
  if (!config) return <Empty>{sdkError || '正在验证员工身份…'}</Empty>;
  return <>
    <header>
      <Tabs value={tab} onValueChange={next => { setPage(1); setTab(next); setMessage(''); }}>
        <TabsList aria-label="卡片类型">
          <TabsTrigger value="designs" disabled={!config.designs}>设计稿</TabsTrigger>
          <TabsTrigger value="sales">销售订单</TabsTrigger>
        </TabsList>
      </Tabs>
      <div className="lookup">
        <Search size={16} />
        <Input aria-label="搜索" value={q} onChange={e => search(e.target.value)}
          placeholder={sales ? '搜索客户、商品或订单号' : '搜索客户或产品'} />
        {q && <Button size="icon-xs" variant="ghost" aria-label="清空搜索" onClick={() => search('')}><X /></Button>}
      </div>
      {hint && <div className="match"><UsersRound size={14} /><span>当前会话 · {hint}</span>
        <Button variant="ghost" size="icon-xs" aria-label="清除联想" onClick={() => search('')}><X /></Button></div>}
      {pending && <p>待小程序新版发布后启用发卡</p>}
      {sdkError && <p>{sdkError}</p>}
      <div role="status">{message}</div>
    </header>
    <main key={tab + q}>
      {items.map(item => <article key={item.ref}>
        <div className="summary">
          <img src={item.coverUrl} alt="" onError={e => { if (!e.currentTarget.src.endsWith('/admin/assets/sales-cover.jpg')) e.currentTarget.src = '/admin/assets/sales-cover.jpg'; }} />
          <div className="details">
            <strong>{item.customer || '未命名客户'}</strong>
            <span>{item.title || '包装设计'} · {item.count}{sales ? ' 项' : ' 款'}</span>
            <small>{typeof item.updated === 'number' ? new Date(item.updated * 1000).toLocaleDateString('zh-CN') : item.updated.slice(0, 16)}
              {sales && <b>¥{Number(item.total).toFixed(2)}</b>}</small>
          </div>
        </div>
        <Button className="send" disabled={pending || !ready || !!busy} onClick={() => send(item)}>
          <Send />{busy === item.ref ? '正在发送…' : '发送小程序卡片'}
        </Button>
      </article>)}
      {loading ? <Empty>正在加载…</Empty> : !items.length && <Empty>未找到匹配的{sales ? '订单' : '设计稿'}</Empty>}
      {more && <Button variant="outline" className="send" onClick={() => setPage(page + 1)}>加载更多</Button>}
    </main>
    <footer>发往客户群后，群内成员均可查看
      {sent && <Button size="xs" variant="link" disabled={!!busy} onClick={async () => {
        try { await api(sent.path + '/' + sent.id + '/revoke', {}); setSent(null); setMessage('分享已撤销'); }
        catch (e) { setMessage(e.message); }
      }}>撤销上次分享</Button>}
    </footer>
  </>;
}

createRoot(document.getElementById('root')).render(<Sidebar />);
