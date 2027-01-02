import { useEffect, useRef, useState } from 'react';
import * as ww from '@wecom/jssdk';
import { createRoot } from 'react-dom/client';
import { Copy, RotateCw, Search, Send, X, UsersRound } from 'lucide-react';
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

function errorText(error) {
  const code = error?.errCode ?? error?.err_code ?? error?.errcode;
  const message = error?.errMsg || error?.err_msg || error?.message || '企微调用失败';
  // Never echo request parameters, URLs or credential values from bridge errors.
  const detail = String(message)
    .split(/https?:|[?&={]|(?:access_?)?token|ticket|secret|nonce|signature\s*[:=]|\b[A-Za-z0-9_-]{24,}/i)[0]
    .trim().slice(0, 80);
  return [/^-?\d{1,10}$/.test(code) ? code : '', detail || '企微调用失败'].join(' ').trim();
}

async function withTimeout(promise, ms, message) {
  let timer;
  try {
    return await Promise.race([promise, new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error(message)), ms);
    })]);
  } finally { clearTimeout(timer); }
}

// 2.4.4 register() starts a separate, unreturned promise for the same task.
// Suppress only duplicate rejections already handled by the SDK failure callbacks.
const handledFailures = new WeakSet();
window.addEventListener('unhandledrejection', event => {
  if (handledFailures.has(event.reason)) event.preventDefault();
});

async function connect(refresh = false) {
  if (!ww.env.isWeCom) throw new Error('未检测到企业微信环境');
  const url = location.href.split('#')[0];
  for (const retry of [false, true]) {
    try {
      const sign = await withTimeout(api('sign', { url, retry: refresh || retry }), 10000, '签名请求超时');
      function recordFailure(error) {
        if (error && typeof error === 'object') handledFailures.add(error);
      }
      ww.register({
        corpId: sign.corpId, agentId: sign.agentId,
        jsApiList: ['getContext', 'getCurExternalChat', 'getCurExternalContact', 'sendChatMessage'],
        getConfigSignature: () => sign.corp,
        getAgentConfigSignature: () => sign.agent,
        onConfigFail: recordFailure,
        onAgentConfigFail: recordFailure,
      });
      // register returns void. In WeCom this waits for the agentConfig task.
      await withTimeout(ww.ensureConfigReady(), 10000, '企微授权超时');
      return;
    } catch (error) {
      if (retry) throw error;
    }
  }
}

async function suggestion() {
  const group = await withTimeout(ww.getCurExternalChat(), 1600, '获取群聊超时').catch(() => null);
  if (group?.chatId) return api('suggestion', { chatId: group.chatId });
  const contact = await withTimeout(ww.getCurExternalContact(), 1600, '获取联系人超时');
  return api('suggestion', { externalUserId: contact.userId });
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

  async function authorize(refresh) {
    setReady(false);
    setSdkError('');
    setMessage('');
    try {
      await connect(refresh);
      setReady(true);
      const match = await suggestion().catch(() => null);
      if (match?.keyword && !edited.current) {
        setHint(match.keyword);
        setQ(match.keyword);
      }
    } catch (error) { setSdkError(errorText(error)); }
  }

  useEffect(() => {
    async function start() {
      const info = await api('bootstrap');
      setConfig(info);
      if (info.unbound) return;
      csrf = info.csrf;
      if (!info.designs) setTab('sales');
      if (!info.appId) throw new Error('请管理员配置小程序 AppID');
      await authorize(false);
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
      await withTimeout(ww.sendChatMessage({ msgtype: 'miniprogram', miniprogram: {
        appid: config.appId, title: sales ? '销售订单确认' : '设计稿确认',
        imgUrl: grant.coverUrl,
        page: (sales ? 'pages/sales-share/index.html?s=' : 'pages/design/preview.html?s=') + grant.token,
      } }), 30000, '发送超时，请先核对当前会话');
      setSent({ path, id: grant.shareId });
      setMessage('卡片已发送');
    } catch (e) { setMessage(errorText(e)); }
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
      <div role="status">{sdkError || message || (!ready && '正在授权…')}</div>
      {sdkError && config.appId && <Button className="retry whitespace-nowrap shrink-0" size="sm"
        variant="outline" onClick={() => authorize(true)}><RotateCw />重试授权</Button>}
    </header>
    <main key={tab + q}>
      {items.map(item => <article key={item.ref}>
        <div className="summary">
          <img src={item.coverUrl} alt="" onError={e => { if (!e.currentTarget.src.endsWith('/admin/assets/sales-cover.jpg')) e.currentTarget.src = '/admin/assets/sales-cover.jpg'; }} />
          <div className="details">
            <strong>{item.customer || '未命名客户'}</strong>
            <span>{item.title || '包装设计'} · {item.count}{sales ? ' 项' : ' 款'}</span>
            <small>{typeof item.updated === 'number' ? new Date(item.updated * 1000).toLocaleDateString('zh-CN') : item.updated.slice(0, 16).replace('T', ' ')}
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
