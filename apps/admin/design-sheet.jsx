import { useEffect, useRef, useState } from 'react';
import { Package, LayoutGrid, ShoppingBag, Box, Images, X, ZoomIn, ZoomOut } from 'lucide-react';
import { sheetTabs, suiteStyle } from '../miniprogram/src/utils/design-suite.js';
import { designThumbnail } from '../miniprogram/src/utils/design-public.js';
import { designTerms } from '../miniprogram/src/utils/design-terms.js';
import { legacyItem, sheetCards, sheetDetails, sheetHeading } from '../miniprogram/src/utils/design-sheet.js';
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
      <img key={i} alt={full ? face.name : ''} src={full ? image.url : image.thumbnail || designThumbnail(image.url)}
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
    <button key={face.role + i} className="sheet-face" data-role={face.role} style={{ '--ratio': face.ratio, maxWidth: face.maxWidth }} onClick={() => enlarge(face)}>
      <Artwork face={face} /><span>{face.name}</span>
    </button>);
  return <article className="sheet-product" data-kind={card.kind}>
    {showTitle && <h2>{card.displayTitle}</h2>}
    {!!card.main.length && <div className="sheet-spread" data-stacked={card.stacked} style={{ gridTemplateColumns: card.layout }}>
      {faces(card.main)}
    </div>}
    {!!card.pouches.length && <div className="sheet-pouches" style={{ gridTemplateColumns: card.pouchLayout, maxWidth: card.pouchWidth }}>{faces(card.pouches)}</div>}
    {!!card.inner.length && <>
      <h2>{card.innerTitle}</h2>
      <div className="sheet-inner" style={{ gridTemplateColumns: card.innerLayout }}>{faces(card.inner)}</div>
    </>}
    {!!card.extras.length && <div className="sheet-extras">{faces(card.extras)}</div>}
  </article>;
}

const tabIcons = { all: LayoutGrid, box: Package, pouch: ShoppingBag };

export function DesignSheet({ data, actions }) {
  const [index, select] = useState(0);
  const [model, showModel] = useState(false);
  const { manifest, styles = [] } = data;
  const frame = useRef(null);
  useEffect(() => {
    function syncStyle(event) {
      const { type, index } = event.data || {};
      if (event.origin === location.origin && frame.current && event.source === frame.current.contentWindow
        && type === 'suite-style' && Number.isInteger(index) && styles[index]) {
        select(index);
        setFilter('all');
      }
    }
    window.addEventListener('message', syncStyle);
    return () => window.removeEventListener('message', syncStyle);
  }, [styles]);
  const [zoom, enlarge] = useState(null);
  const style = styles[index];
  const active = suiteStyle(style || { items: [legacyItem(manifest)] });
  const [filter, setFilter] = useState('all');
  useEffect(() => {
    if (actions) return;
    const wide = window.matchMedia('(min-width: 960px)');
    const reset = () => { if (wide.matches) setFilter('all'); };
    wide.addEventListener('change', reset);
    return () => wide.removeEventListener('change', reset);
  }, [actions]);
  const cards = sheetCards(active, filter);
  function choose(next) {
    showModel(next === 'model');
    if (next !== 'model') setFilter(next);
    window.scrollTo(0, 0);
  }
  const hasModel = style ? active.models.length > 0
    : manifest.schemaVersion === 1 && [manifest.model?.glb, manifest.render?.profile, manifest.render?.environment]
      .every(id => manifest.resources[id]?.url);
  const details = sheetDetails(active, data.customerName, data.note);
  const heading = sheetHeading(data.customerName, active.styleName, style?.name || manifest.title);
  const modelButton = hasModel && <button className={compact + ' sheet-model-entry'} onClick={() => actions ? showModel(!model) : choose(model ? filter : 'model')}>
    {model ? <><Images />平面稿</> : <><Box />{actions ? '3D 预览' : <>3D 立体实物预览<span> · 点击旋转开盒体验 →</span></>}</>}
  </button>;
  return <section className="design-sheet">
    <header className="sheet-heading">
      <h1>{heading}</h1>
      <div className="sheet-actions">
        {actions && modelButton}
        {actions}
      </div>
    </header>
    {!actions && modelButton}
    {styles.length > 1 && <nav className="sheet-actions" aria-label="选择款式">{styles.map((s, i) =>
      <button key={i} aria-pressed={index === i} title={s.name} className={compact}
        onClick={() => { select(i); setFilter('all'); showModel(false); }}>{s.name || ('款式 ' + (i + 1))}</button>)}</nav>}
    {model && hasModel ? style
      ? <iframe ref={frame} className="sheet-model" title="3D 立体预览" src="/api/mini/design-share/3d#embed"
          onLoad={e => e.currentTarget.contentWindow.postMessage({
            styles, styleIndex: index, expiresAt: data.expiresAt, manifest: { confirmedAt: manifest.confirmedAt },
          }, location.origin)} />
      : <LegacyModel manifest={manifest} />
    : <div key={index}>
      {!cards.length && <p>该历史版本缺少完整平面预览图，请联系分享人重新发布。</p>}
      {cards.map((card, i) => <Product key={card.id || i} card={card} enlarge={enlarge}
        showTitle={cards.length > 1 || !heading.includes(card.displayTitle)} />)}
      <dl className="sheet-details">{details.map(([name, value], i) =>
        <div key={i}><dt>{name}</dt><dd>{value}</dd></div>)}</dl>
      <footer className="sheet-terms">{designTerms(active.hasPouch, active.hasCustomBox).map(section =>
        <section key={section.title}><h2>{section.title}</h2>
          {section.lines.map((line,i) => <p key={i}><span>{'①②③'[i]}</span>{line}</p>)}
        </section>)}</footer>
    </div>}
    {!actions && <nav className="sheet-dock" aria-label="预览筛选">
      {sheetTabs(active).map(({ id, name, disabled }) => {
        const Icon = tabIcons[id];
        return <button key={id} className={compact} disabled={disabled} aria-pressed={!model && filter === id}
          onClick={() => choose(id)}><Icon />{name}</button>;
      })}
      {hasModel && <button className={compact + ' sheet-model-entry'} onClick={() => choose('model')}>
        <Box />3D
      </button>}
    </nav>}
    {zoom && <Enlarged face={zoom} close={() => enlarge(null)} />}
  </section>;
}
