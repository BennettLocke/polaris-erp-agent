import { useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { FileX2, RotateCw } from 'lucide-react';
import { SHARE_MESSAGES } from '../miniprogram/src/utils/design-public.js';
import { DesignSheet } from './design-sheet.jsx';
import './src/styles/tokens.generated.css';
import './src/styles/design-share.css';

function Preview({ token }) {
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  const [attempt, retry] = useState(0);
  useEffect(() => {
    if (!/^[\w-]{43}$/.test(token)) { setError('SHARE_NOT_FOUND'); return; }
    let timer, pending = false;
    const controller = new AbortController();
    async function resolve() {
      if (pending) return;
      pending = true;
      clearTimeout(timer);
      try {
        const response = await fetch('/api/mini/design-share/resolve', {
          method: 'POST', credentials: 'omit', signal: controller.signal,
          headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ token }),
        });
        const body = await response.json();
        if (!response.ok || body.code !== 0 || !body.data?.manifest) {
          setData(null);
          setError(body.error || 'NETWORK');
          return;
        }
        setData(body.data);
        const remaining = body.data.expiresAt
          ? body.data.expiresAt * 1000 - (Date.parse(response.headers.get('Date')) || Date.now())
          : 540000;
        // Refresh before signed assets expire, and re-check revocation on resume.
        timer = setTimeout(resolve, Math.min(540000, Math.max(1000, remaining)));
      } catch {
        if (!controller.signal.aborted) { setData(null); setError('NETWORK'); }
      } finally { pending = false; }
    }
    resolve();
    const resume = () => { if (!document.hidden) resolve(); };
    document.addEventListener('visibilitychange', resume);
    return () => {
      controller.abort();
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', resume);
    };
  }, [token, attempt]);
  if (data) return <main><DesignSheet data={data} /></main>;
  const gone = Object.hasOwn(SHARE_MESSAGES, error) && SHARE_MESSAGES[error];
  return <div className="notice" role="status">{error && <FileX2 />}
    <h1>{gone || (error ? '暂时无法读取设计稿' : '正在读取设计稿…')}</h1>
    {error && !gone && <button onClick={() => { setError(''); retry(attempt + 1); }}><RotateCw />重新加载</button>}
  </div>;
}

export function start(token) {
  createRoot(document.getElementById('root')).render(<Preview token={token} />);
}
