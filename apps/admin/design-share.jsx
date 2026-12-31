import { useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { Box, FileX2, Images, RotateCw, X, ZoomIn } from 'lucide-react';
import { suiteStyle } from '../miniprogram/src/utils/design-suite.js';
import { SHARE_MESSAGES, designThumbnail } from '../miniprogram/src/utils/design-public.js';
import './src/styles/tokens.generated.css';
import './src/styles/design-share.css';

function sheets(style) {
  const { cards = [], models } = suiteStyle(style);
  const byVersion = new Map(style.items.map(item => [item.versionId, item]));
  const resources = new Map(style.items.map(item => [item.versionId, item.resources]));
  const url = f => resources.get(f.version)[f.id].url;
  const usedRender = new Set();
  const productCards = cards.map(card => {
    const faces = card.kind === 'pouch'
      ? card.columns.map(column => ({
        name: column.name,
        urls: column.images.map(url),
        ratio: column.ratio,
        ratios: column.images.map(f => f.ratio),
      }))
      : card.tiles.map(f => ({ name: f.name, urls: [url(f)] }));
    const item = byVersion.get(card.versionId);
    if (item?.render3d && !usedRender.has(item.versionId) && item.resources?.[item.render3d]?.url) {
      usedRender.add(item.versionId);
      faces.push({ name: '效果图', urls: [item.resources[item.render3d].url] });
    }
    return { id: card.id, kind: card.kind, displayTitle: card.displayTitle, faces };
  }).filter(card => card.faces.length > 0);
  for (const item of style.items) {
    if (item.render3d && !usedRender.has(item.versionId) && item.resources?.[item.render3d]?.url) {
      productCards.push({
        id: (item.versionId || 'render') + ':render',
        kind: 'box',
        displayTitle: item.displayTitle || item.productPreview?.title || item.title || '设计稿',
        faces: [{ name: '效果图', urls: [item.resources[item.render3d].url] }],
      });
    }
  }
  return { cards: productCards, hasModel: models.length > 0 };
}

function legacy(m) {
  const faces = [];
  for (const [side, name] of [['front', '正面'], ['back', '背面']]) {
    const board = m.boards?.[m.faceToBoard?.[side]];
    const url = m.resources[board?.flat]?.url;
    if (url) faces.push({ name, urls: [url] });
  }
  if (m.render3d && m.resources?.[m.render3d]?.url) {
    faces.push({ name: '效果图', urls: [m.resources[m.render3d].url] });
  }
  const hasModel = m.schemaVersion === 1 && [m.model?.glb, m.render?.profile, m.render?.environment]
    .every(id => m.resources[id]?.url);
  const cards = faces.length
    ? [{ id: m.versionId || 'legacy', kind: 'box', displayTitle: m.displayTitle || m.title || '设计稿', faces }]
    : [];
  return { cards, hasModel };
}

function LegacyModel({ manifest }) {
  const stage = useRef(null);
  const [message, setMessage] = useState('正在加载立体预览…');
  useEffect(() => {
    let active = true, viewer;
    const node = stage.current;
    import('../../design_orders/web/design/viewer.js')
      .then(({ mount }) => active ? mount(node, manifest, () => active) : null)
      .then(result => {
        if (!active) return result?.dispose();
        viewer = result;
        setMessage('');
      }).catch(() => setMessage('立体预览暂不可用，请切换到平面稿'));
    return () => { active = false; viewer?.dispose(); node.replaceChildren(); };
  }, [manifest]);
  return <div className="model"><div ref={stage} className="stage" />{message && <output>{message}</output>}</div>;
}

function Artwork({ face, full = false }) {
  const [failed, setFailed] = useState(false);
  if (failed) return <span role="status">图片加载失败，请重新打开分享</span>;
  if (face.urls.length > 1) {
    const ratios = Array.isArray(face.ratios) && face.ratios.length === face.urls.length
      ? face.ratios.map(r => (Number(r) > 0 ? Number(r) : 1))
      : face.urls.map(() => 1);
    const totalRatio = Number(face.ratio) > 0 ? Number(face.ratio) : ratios.reduce((sum, r) => sum + r, 0);
    return <span className={full ? 'artwork artwork-seam artwork-seam-full' : 'artwork artwork-seam'}
      style={{ aspectRatio: String(totalRatio) }}>
      {face.urls.map((url, i) =>
        <img key={i} alt={face.name} src={full ? url : designThumbnail(url)} style={{ flex: ratios[i] }}
          onError={event => {
            if (event.currentTarget.getAttribute('src') !== url) event.currentTarget.src = url;
            else setFailed(true);
          }} />)}
    </span>;
  }
  const url = face.urls[0];
  return <span className="artwork">
    <img alt={face.name} src={full ? url : designThumbnail(url)}
      onError={event => {
        if (event.currentTarget.getAttribute('src') !== url) event.currentTarget.src = url;
        else setFailed(true);
      }} />
  </span>;
}

function Gallery({ data }) {
  const [index, select] = useState(0);
  const [model, showModel] = useState(false);
  const [zoom, enlarge] = useState(null);
  const { manifest, styles = [] } = data;
  const style = styles[index];
  const { cards, hasModel } = style ? sheets(style) : legacy(manifest);
  const customerTitle = (typeof data.customerName === 'string' && data.customerName.trim())
    || manifest.title
    || '设计稿预览';
  return <main>
    <header>
      <div className="brand">肆计包装 <span>设计稿预览</span></div>
      <div className="customer-banner">
        <h1 className="customer-name">{customerTitle}</h1>
        {hasModel && <button className="switch whitespace-nowrap shrink-0" onClick={() => showModel(!model)}>
          {model ? <Images /> : <Box />}{model ? '平面稿' : '3D 立体'}
        </button>}
      </div>
      {styles.length > 1 && <nav aria-label="选择款式">{styles.map((s, i) =>
        <button key={i} aria-pressed={index === i} title={s.name} className="whitespace-nowrap shrink-0"
          onClick={() => { select(i); showModel(false); }}>{s.name || ('款式 ' + (i + 1))}</button>)}</nav>}
    </header>
    {model && hasModel ? style
      ? <iframe key={index} className="model" title="3D 立体预览" src="/api/mini/design-share/3d#embed"
          onLoad={e => e.currentTarget.contentWindow.postMessage({
            styles: [style], expiresAt: data.expiresAt, manifest: { confirmedAt: manifest.confirmedAt },
          }, location.origin)} />
      : <LegacyModel manifest={manifest} />
    : <section key={index} className="cards">
      {!cards.length && <p className="empty-copy">该历史版本缺少完整平面预览图，请联系分享人重新发布。</p>}
      {cards.map(card =>
        <article key={card.id} className="product-card" data-kind={card.kind}>
          <h2 className="product-card-title">{card.displayTitle}</h2>
          <div className={card.kind === 'pouch' ? 'gallery gallery-pouch' : 'gallery'}>{card.faces.map((face, i) =>
            <button key={i} className="face" onClick={() => enlarge(face)}>
              <Artwork face={face} /><span className="caption">{face.name}<ZoomIn /></span>
            </button>)}</div>
        </article>)}
    </section>}
    {zoom && <dialog ref={node => node?.showModal()} onClose={() => enlarge(null)} onClick={e => {
      if (e.target === e.currentTarget) enlarge(null);
    }}>
      <button aria-label="关闭大图" className="close" onClick={() => enlarge(null)}><X /></button>
      <Artwork face={zoom} full />
    </dialog>}
  </main>;
}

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
  if (data) return <Gallery data={data} />;
  const gone = Object.hasOwn(SHARE_MESSAGES, error) && SHARE_MESSAGES[error];
  return <div className="notice" role="status">{error && <FileX2 />}
    <h1>{gone || (error ? '暂时无法读取设计稿' : '正在读取设计稿…')}</h1>
    {error && !gone && <button onClick={() => { setError(''); retry(attempt + 1); }}><RotateCw />重新加载</button>}
  </div>;
}

export function start(token) {
  createRoot(document.getElementById('root')).render(<Preview token={token} />);
}
