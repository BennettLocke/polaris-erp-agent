import { useEffect, useRef, useState } from 'react';
import { Box, Images, X, ZoomIn, ZoomOut } from 'lucide-react';
import { suiteStyle } from '../miniprogram/src/utils/design-suite.js';
import { designThumbnail } from '../miniprogram/src/utils/design-public.js';
import { designTerms } from '../miniprogram/src/utils/design-terms.js';
import { legacyItem, sheetCards, sheetDetails } from '../miniprogram/src/utils/design-sheet.js';
import './src/styles/design-sheet.css';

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
  return <div className="sheet-model"><div ref={stage} className="stage" />{message && <output>{message}</output>}</div>;
}

function Artwork({ face, full = false }) {
  const [failed, setFailed] = useState(false);
  if (failed) return <span role="status">图片加载失败，请重新打开预览</span>;
  const seam = face.images.length > 1;
  return <span className={seam ? 'sheet-art sheet-seam' : 'sheet-art'}
    style={seam ? { aspectRatio: String(face.ratio) } : undefined}>
    {face.images.map((image, i) =>
      <img key={i} alt={full ? face.name : ''} src={full ? image.url : designThumbnail(image.url)}
        style={seam ? { flex: face.fractions[i] } : undefined} onError={() => setFailed(true)} />)}
  </span>;
}

const compact = 'sheet-control whitespace-nowrap shrink-0';

function Enlarged({ face, close }) {
  const [large, setLarge] = useState(false);
  const dialog = useRef(null);
  useEffect(() => { dialog.current.showModal(); }, []);
  return <dialog ref={dialog} className="sheet-zoom" onClose={close}
    onClick={event => { if (event.target === event.currentTarget) close(); }}>
    <div className="sheet-actions">
      <button className={compact} onClick={() => setLarge(!large)}>
        {large ? <ZoomOut /> : <ZoomIn />}{large ? '适应屏幕' : '放大核对'}
      </button>
      <button aria-label="关闭大图" className={compact} onClick={close}><X /></button>
    </div>
    <div className="sheet-pan" data-large={large} onClick={() => setLarge(!large)}>
      <div style={{ '--ratio': face.ratio }}><Artwork face={face} full /></div>
    </div>
  </dialog>;
}

function Product({ card, enlarge, showTitle }) {
  const faces = panels => panels.map((face, i) =>
    <button key={i} className="sheet-face" data-role={face.role} style={{ '--ratio': face.ratio }} onClick={() => enlarge(face)}>
      <Artwork face={face} /><span>{face.name}</span>
    </button>);
  const [front, back, bag] = card.main;
  // Equalize the two column heights using the artwork's physical proportions.
  const titleHeight = card.pouchTitle ? .1 : 0;
  const balance = card.split ? (1 / bag.ratio + .48 / Math.min(...card.pouches.map(p => p.ratio)) + titleHeight)
    / (1 / front.ratio + 1 / back.ratio) : 1;
  return <article className="sheet-product">
    {showTitle && <h2>{card.displayTitle}</h2>}
    {(card.main.length > 0 || card.pouches.length > 0) && <div className="sheet-spread" data-count={card.main.length} data-split={card.split}
      style={{ '--balance': Math.min(1.65, Math.max(1, balance)) + 'fr' }}>
      <div className="sheet-primary">{faces(card.main.slice(0, 2))}</div>
      <div className="sheet-secondary">
        {faces(card.main.slice(2))}
        {card.pouchTitle && <h2>{card.pouchTitle}</h2>}
        {!!card.pouches.length && <div className="sheet-pouches">{faces(card.pouches)}</div>}
      </div>
    </div>}
    {!!card.extras.length && <div className="sheet-extras">{faces(card.extras)}</div>}
    {!!card.inner.length && <>
      <h2>{card.innerTitle}</h2>
      <div className="sheet-inner" data-many={card.inner.length > 3}>{faces(card.inner)}</div>
    </>}
  </article>;
}

export function DesignSheet({ data, actions }) {
  const [index, select] = useState(0);
  const [model, showModel] = useState(false);
  const [zoom, enlarge] = useState(null);
  const { manifest, styles = [] } = data;
  const style = styles[index];
  const active = suiteStyle(style || { items: [legacyItem(manifest)] });
  const cards = sheetCards(active);
  const hasModel = style ? active.models.length > 0
    : manifest.schemaVersion === 1 && [manifest.model?.glb, manifest.render?.profile, manifest.render?.environment]
      .every(id => manifest.resources[id]?.url);
  const details = sheetDetails(active, data.customerName, data.note);
  const subtitle = [...new Set([data.customerName, style?.name || manifest.title].filter(Boolean))].join(' · ');
  return <section className="design-sheet">
    <header className="sheet-heading">
      <div><h1>肆计包装 · 定制设计稿确认单</h1>{subtitle && <p>{subtitle}</p>}</div>
      <div className="sheet-actions">
        {hasModel && <button className={compact} onClick={() => showModel(!model)}>
          {model ? <Images /> : <Box />}{model ? '平面稿' : '3D 预览'}
        </button>}
        {actions}
      </div>
    </header>
    {styles.length > 1 && <nav className="sheet-actions" aria-label="选择款式">{styles.map((s, i) =>
      <button key={i} aria-pressed={index === i} title={s.name} className={compact}
        onClick={() => { select(i); showModel(false); }}>{s.name || ('款式 ' + (i + 1))}</button>)}</nav>}
    {model && hasModel ? style
      ? <iframe key={index} className="sheet-model" title="3D 立体预览" src="/api/mini/design-share/3d#embed"
          onLoad={e => e.currentTarget.contentWindow.postMessage({
            styles: [style], expiresAt: data.expiresAt, manifest: { confirmedAt: manifest.confirmedAt },
          }, location.origin)} />
      : <LegacyModel manifest={manifest} />
    : <div key={index}>
      {!cards.length && <p>该历史版本缺少完整平面预览图，请联系分享人重新发布。</p>}
      {cards.map((card, i) => <Product key={card.id || i} card={card} enlarge={enlarge}
        showTitle={cards.length > 1 || !!card.pouchTitle || !subtitle.includes(card.displayTitle)} />)}
      <dl className="sheet-details">{details.map(([name, value], i) =>
        <div key={i}><dt>{name}</dt><dd>{value}</dd></div>)}</dl>
      <footer className="sheet-terms">{designTerms(active.hasPouch, active.hasCustomBox).map(section =>
        <section key={section.title}><h2>{section.title}</h2>
          {section.lines.map((line,i) => <p key={i}><span>{'①②③'[i]}</span>{line}</p>)}
        </section>)}</footer>
    </div>}
    {zoom && <Enlarged face={zoom} close={() => enlarge(null)} />}
  </section>;
}
