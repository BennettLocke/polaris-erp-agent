import * as T from 'three';
import { motionClips } from '../shared/packaging-v4.js';
import { applyV4, faceSelector, loadV4Maps, pinnedGlb } from './suite-v4.js';
import { animationEnvelope, createModelResources } from './src/components/business/products/product-model-preview.helpers.ts';
import { bagDimensions, measureClosedBox } from './src/components/business/products/carry-bag/paper-bag.js';
import { batchModels, suiteModels, withArtwork, printLayers, loadProofLayers, applyLegacyPouch, prepareSuitePouch, contactShadow, setSuiteView, suiteViews, toggleSuiteBag, toggleSuiteBox, createSuiteBag, fitSuiteCamera, suiteArtworkMaterial } from './suite-scene.js';
import { pouchMaps, printFilm, bagArtwork, createSuiteBoxAnimation, hideGuide, navigateBackToFlatTab, solid, suiteMaterial, suiteTabs } from './suite-art.js';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { MeshoptDecoder } from 'three/addons/libs/meshopt_decoder.module.js';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { suiteLighting } from './suite-lighting.js';

const $ = selector => document.querySelector(selector);
const [rawToken = '', indexRaw = '0'] = location.hash.slice(1).split('/');
const styleIndex = /^\d+$/.test(indexRaw) ? Number(indexRaw) : 0;
const internalPreview = rawToken.startsWith('p:');
const token = internalPreview ? rawToken.slice(2) : rawToken;
history.replaceState(null, '', location.pathname);

const comboBtn = $('.toggle-bag');
const stage = $('.viewport'), status = $('output'), topbar = $('.topbar'), controlsBar = $('.controls'), tabsBar = $('.tabs'), toggleBtn = $('.toggle-box'), toggleLabel = $('.toggle-label');
const scene = new T.Scene(), camera = new T.PerspectiveCamera(34, 1, 0.01, 100);
let confirmed = false, modelsCache;
const boot = performance.now();
let renderer, lighting, controls, current, boxAnim = null, animFrame = 0, lastFrameTime = 0, generation = 0;

const TAB_ICONS = {
  all: '<path d="M3 3h7v7H3zM14 3h7v7h-7zM3 14h7v7H3zM14 14h7v7h-7z"/>',
  box: '<path d="M3 8h18v4H3zM5 12v9h14v-9M12 8v13M12 8C1 8 7 -3 12 8C17 -3 23 8 12 8"/>',
  bag: '<path d="M4 7h16l1 14H3zM8 10V6a4 4 0 018 0v4"/>',
  pouch: '<path d="M5 3h14l-1 4v10l1 4H5l1-4V7zM6 6h12M6 18h12M10 10h4"/>',
  model: '<path d="M12 2l9 5v10l-9 5-9-5V7zM3 7l9 5 9-5M12 12v10"/>',
};

function draw() { renderer?.render(scene, camera); }

function frame(direction = camera.position.clone().sub(controls.target).toArray()) {
  if (!current) return;
  // A rotated mesh's local bounding box can extend well past the closed lid.
  // Reuse the measured vertices until the opening animation moves the lid.
  const box = current.base.clone().translate(current.group.position);
  if (boxAnim?.getState().openness) {
    box.makeEmpty();
    const local = new T.Box3();
    current.root.updateWorldMatrix(true, true);
    current.root.traverseVisible(node => {
      if (!node.isMesh) return;
      const source = node.boundingBox !== undefined ? node : node.geometry;
      if (!source.boundingBox || node.isSkinnedMesh) source.computeBoundingBox();
      box.union(local.copy(source.boundingBox).applyMatrix4(node.matrixWorld));
    });
  }
  if (box.isEmpty()) return;
  const distance = fitSuiteCamera(camera, controls.target, direction, box,
    current.bag?.visible ? current.bagBounds : null, current.overview ? 1.21 : 1.1);
  controls.minDistance = distance * .15;
  controls.maxDistance = distance * 8;
  controls.update();
  draw();
}

function stopAnimationLoop() {
  if (animFrame) {
    cancelAnimationFrame(animFrame);
    animFrame = 0;
  }
  lastFrameTime = 0;
}

function syncToggleButton() {
  const bag = current?.bag;
  comboBtn.hidden = comboBtn.disabled = !bag;
  comboBtn.setAttribute('aria-pressed', String(!!bag?.visible));
  comboBtn.querySelector('span').textContent = bag?.visible ? '单看礼盒' : '盒袋组合';
  if (!boxAnim) {
    toggleBtn.hidden = true;
    toggleBtn.disabled = true;
    toggleBtn.classList.remove('is-open');
    if (toggleLabel) toggleLabel.textContent = '开盒';
    return;
  }
  const state = boxAnim.getState();
  toggleBtn.hidden = false;
  toggleBtn.disabled = false;
  if (toggleLabel) toggleLabel.textContent = state.isOpen ? '合盒' : '开盒';
  toggleBtn.classList.toggle('is-open', state.isOpen);
}

function tickAnimation(now) {
  if (!boxAnim) {
    stopAnimationLoop();
    return;
  }
  const delta = lastFrameTime ? Math.min(0.05, (now - lastFrameTime) / 1000) : 1 / 60;
  lastFrameTime = now;
  const changed = boxAnim.update(delta);
  if (changed) frame();
  if (boxAnim.getState().moving) {
    animFrame = requestAnimationFrame(tickAnimation);
  } else {
    stopAnimationLoop();
    syncToggleButton();
  }
}

function setup() {
  renderer = new T.WebGLRenderer({ antialias: true, alpha: true });
  renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
  stage.append(renderer.domElement);
  lighting = suiteLighting(scene, renderer);
  controls = new OrbitControls(camera, renderer.domElement);
  controls.enablePan = false;
  controls.addEventListener('change', () => { lighting.orient(controls); draw(); });
  controls.addEventListener('start', () => {
    cancelAnimationFrame(orbitFrame);
    controlsBar.querySelector('.view-btn.selected')?.classList.remove('selected');
  });
  new ResizeObserver(() => {
    if (!stage.clientWidth || !stage.clientHeight) return;
    camera.aspect = stage.clientWidth / stage.clientHeight;
    camera.updateProjectionMatrix();
    renderer.setSize(stage.clientWidth, stage.clientHeight);
    if (current) frame();
    else draw();
  }).observe(stage);
}

let orbitFrame = 0;

function orbitTo(direction) {
  const start = new T.Spherical().setFromVector3(camera.position.clone().sub(controls.target));
  const end = new T.Spherical().setFromVector3(new T.Vector3(...direction));
  const angle = T.MathUtils.euclideanModulo(end.theta - start.theta + Math.PI, 2 * Math.PI) - Math.PI;
  const since = performance.now();
  function step(now) {
    const t = T.MathUtils.smoothstep(now - since, 0, 420);
    frame(new T.Vector3().setFromSphericalCoords(1, T.MathUtils.lerp(start.phi, end.phi, t),
      start.theta + angle * t).toArray());
    if (t < 1) orbitFrame = requestAnimationFrame(step);
  }
  orbitFrame = requestAnimationFrame(step);
}

function selectView(view, animate = false) {
  if (!current) return;
  cancelAnimationFrame(orbitFrame);
  if (!current.bag?.visible && !current.upright && view !== 'perspective') {
    stopAnimationLoop();
    boxAnim?.resetClosed();
    syncToggleButton();
  }
  for (const button of controlsBar.children) button.classList.toggle('selected', button.dataset.view === view);
  const direction = setSuiteView(current, view);
  if (animate && current.bag?.visible) orbitTo(direction);
  else frame(direction);
}

function buildControls() {
  controlsBar.replaceChildren();
  Object.entries(suiteViews).forEach(([view, label]) => {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'view-btn';
    button.textContent = label;
    button.dataset.view = view;
    button.onclick = () => selectView(view, true);
    controlsBar.append(button);
  });
  comboBtn.onclick = () => {
    if (!current?.bag) return;
    toggleSuiteBag(current);
    syncToggleButton();
    selectView('perspective');
  };
  if (toggleBtn) {
    toggleBtn.hidden = true;
    toggleBtn.disabled = true;
    toggleBtn.classList.remove('is-open');
    if (toggleLabel) toggleLabel.textContent = '开盒';
    toggleBtn.onclick = () => {
      if (!boxAnim) return;
      toggleSuiteBox(current, boxAnim, selectView);
      syncToggleButton();
      if (!animFrame) {
        lastFrameTime = 0;
        animFrame = requestAnimationFrame(tickAnimation);
      }
    };
  }
}

function buildTabs(style, styleIndex) {
  tabsBar.replaceChildren();
  const tabs = suiteTabs(style);
  for (const tab of tabs) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'tab' + (tab.id === 'model' ? ' on' : '');
    button.dataset.tab = tab.id;
    button.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round" stroke-linecap="round">'
      + (TAB_ICONS[tab.id] || TAB_ICONS.all)
      + '</svg><span>' + tab.name + '</span>';
    if (tab.id !== 'model') {
      button.onclick = () => {
        navigateBackToFlatTab({
          tab: tab.id,
          styleIndex,
          wx: window.wx,
          shareToken: internalPreview ? '' : token,
          internalPreview,
        });
      };
    }
    tabsBar.append(button);
  }
}

function buildTopbar(models, initial) {
  topbar.replaceChildren();
  const strip = document.createElement('div');
  strip.className = 'topbar-list';
  const count = document.createElement('span');
  count.className = 'topbar-count';
  count.setAttribute('aria-live', 'polite');
  let active = -1;
  function select(i) {
    if (i === active && current) return;
    active = i;
    const { item, style, index } = models[i];
    if (rawToken !== 'embed') buildTabs(style, index);
    else window.parent.postMessage({ type: 'suite-style', index }, location.origin);
    count.textContent = (i + 1) + '/' + models.length;
    Array.from(strip.children).forEach((pill, j) => {
      pill.classList.toggle('selected', i === j);
      pill.setAttribute('aria-pressed', String(i === j));
    });
    const pill = strip.children[i];
    if (pill) strip.scrollLeft += pill.getBoundingClientRect().left - strip.getBoundingClientRect().left
      - (strip.clientWidth - pill.offsetWidth) / 2;
    show(item);
  }
  function step(label, icon, delta) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'topbar-step';
    button.setAttribute('aria-label', label);
    button.textContent = icon;
    button.onclick = () => select((active + delta + models.length) % models.length);
    return button;
  }
  if (models.length === 1) {
    const title = document.createElement('span');
    title.className = 'topbar-title';
    const { item, style } = models[0];
    title.textContent = item.displayTitle || style.displayTitle || item.productPreview?.title || item.title || style.name || '3D立体预览';
    topbar.append(title);
  } else {
    models.forEach(({ item: m }, i) => {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'topbar-pill';
      button.title = m.displayTitle || m.productPreview?.title || m.title || ('款式 ' + (i + 1));
      button.textContent = button.title.length > 18 && m.title ? m.title : button.title;
      button.onclick = () => select(i);
      strip.append(button);
    });
    topbar.append(step('上一款', '‹', -1), count, strip, step('下一款', '›', 1));
  }
  select(Math.max(0, models.findIndex(model => model.index === initial)));
}

async function textures(item, resources) {
  const maps = {};
  const loader = new T.TextureLoader().setCrossOrigin('anonymous');
  const lightweight = new Map(Object.values(item.resources || {})
    .filter(spec => spec?.textureUrl).map(spec => [spec.url, spec.textureUrl]));
  const load = async url => {
    const texture = lightweight.get(url);
    const map = await (texture ? loader.loadAsync(texture).catch(() => loader.loadAsync(url)) : loader.loadAsync(url));
    resources.track(map);
    map.flipY = false;
    map.colorSpace = T.SRGBColorSpace;
    map.anisotropy = Math.min(8, renderer.capabilities.getMaxAnisotropy());
    return map;
  };
  const urls = bagArtwork(item);
  const front = urls && load(urls[0]);
  const back = urls && (urls[0] === urls[1] ? front : load(urls[1]));
  if (item.schemaVersion === 4) {
    const [maps, layers, artwork] = await Promise.all([loadV4Maps(item, load), loadProofLayers(item, load),
      urls && Promise.all([front, back])]);
    return { maps, layers, artwork };
  }
  const panelKey = name => name.toLowerCase().replace(/[-_]/g, '').replace(/^pouch/, '')
    .replace('gusset', 'side').replace(/^(left|right)(side|back)$/, '$2$1');
  const faces = Object.entries(item.face_urls || {}).map(async ([name, url]) => {
    if (!url || name === 'bagFront' || name === 'bagBack') return;
    const key = panelKey(name);
    if (key === 'sideright' && item.pouch_shared_side) return;
    maps[key] = await load(url);
  });
  const [artwork, layers] = await Promise.all([
    urls && Promise.all([front, back]), loadProofLayers(item, load), ...faces,
  ]);
  // Standalone bags and film panels historically use flat artwork. Keep that
  // path per face unless it actually has a usable foil mask.
  const foiled = {};
  for (const [name, proof] of Object.entries(layers)) {
    if (proof?.foilLayers?.length) foiled[panelKey(name)] = proof;
  }
  foiled.left ||= foiled.sideleft || foiled.side || foiled.sharedside;
  foiled.right ||= foiled.sideright;
  maps.left ||= maps.sideleft || maps.side || maps.sharedside;
  maps.right ||= maps.sideright;
  if (item.product_kind === 'bag' && artwork) {
    [maps.front, maps.back] = artwork;
    const front = item.face_urls.bagFront ? foiled.bagfront : foiled.bagback;
    const back = item.bag_diff_sides && item.face_urls.bagBack ? foiled.bagback : front;
    return { maps, layers: { front, back } };
  }
  return { maps, artwork, layers, foiled };
}

function release() {
  cancelAnimationFrame(orbitFrame);
  stopAnimationLoop();
  boxAnim?.dispose();
  boxAnim = null;
  controlsBar.querySelector('select')?.remove();
  current?.group.removeFromParent();
  current?.resources.dispose();
  current = null;
  syncToggleButton();
}

async function show(item) {
  const id = ++generation;
  release();
  draw();
  status.textContent = '正在加载立体预览…';
  const started = performance.now();
  const timing = {};
  const resources = createModelResources(undefined, modelsCache.owner);
  let anim;
  try {
    const v4 = item.schemaVersion === 4;
    const loader = new GLTFLoader().setMeshoptDecoder(MeshoptDecoder);
    const [{ scene: root, animations: allClips, parser }, { maps, artwork, layers = {}, foiled = {} }] = await Promise.all([
      modelsCache.get(item, () => v4 ? pinnedGlb(loader, item) : loader.loadAsync(item.glb_url)).then(gltf => {
        timing.glbMs = Math.round(performance.now() - started);
        timing.cached = !!gltf.cached;
        resources.track(gltf.scene);
        return gltf;
      }),
      textures(item, resources).then(result => {
        timing.texturesMs = Math.round(performance.now() - started);
        return result;
      }),
    ]);
    if (id !== generation) return resources.dispose();
    const ready = performance.now();
    const modelYawRad = parser.json.asset.extras?.frontAxis === '-Z' ? Math.PI : 0;
    if (modelYawRad) root.rotateY(modelYawRad);
    const animations = motionClips(allClips, item);
    anim = createSuiteBoxAnimation(root, animations, T);
    // Capture the unprinted lid material before binding customer artwork.
    const guides = root.getObjectsByProperty('isMesh', true).some(m => m.userData.guideOnly);
    const meta = parser.json.asset.extras;
    const pouch = v4 ? (item.packageType === 'pouch' ? {} : null) : prepareSuitePouch(root, meta, item);
    // Only legacy layouts fall back to printing the left artwork on an absent right panel.
    if (!v4 && !pouch) {
      maps.right = item.pouch_shared_side && /pouch|泡袋/i.test((item.product_kind || '') + (item.title || ''))
        ? maps.left : maps.right || maps.left;
      maps.sideleft = maps.left;
      maps.sideright = item.pouch_shared_side ? maps.left : maps.right;
    }
    const prints = pouch?.v3 && pouchMaps(meta.designAreas, maps, item.pouch_shared_side !== false);
    const filmProofs = pouch?.v3 && pouchMaps(meta.designAreas, foiled, item.pouch_shared_side !== false);
    const closed = !pouch && (artwork || guides || maps.front || maps.back) && measureClosedBox(root);
    if (closed?.cover) {
      // Bind the same catalogue calibration as the solid lid before cloning its finish.
      closed.cover = suiteMaterial(closed.cover, '顶盖', parser, item, guides);
    }
    if (!v4 && (maps.backleft || maps.backright)) {
      if (item.pouch_shared_side) maps.right = maps.left;
    }
    if (v4) {
      const entries = applyV4(root, parser, item, maps, layers);
      controlsBar.append(faceSelector(entries, maps, item, anim, direction => {
        stopAnimationLoop();
        setSuiteView(current, 'perspective');
        syncToggleButton();
        frame(direction);
        draw();
      }));
    } else root.traverse(mesh => {
      if (hideGuide(mesh) || !mesh.isMesh) return;
      if (pouch?.panels) return applyLegacyPouch(mesh, pouch.panels, maps, parser, item, foiled);
      const area = meta?.schemaVersion === 3 && meta.designAreas.find(a => a.node != null
        ? a.node === parser.associations.get(mesh)?.nodes
        : a.guideNode && a.guideNode === (mesh.userData.name || mesh.name));
      if (prints) {
        if (mesh.userData.guideOnly || area) {
          mesh.visible = false;
          return;
        }
        const film = original => {
          const index = parser.associations.get(original)?.materials;
          if (!confirmed && (meta.paperFinish?.fixedMaterials?.includes(index) || meta.paperFinish?.liningMaterials?.includes(index))) return original;
          const map = prints.get(index);
          if (!map) return suiteMaterial(original, mesh.name, parser, item, false);
          if (!mesh.geometry.attributes.uv) throw Error('泡袋印刷面缺少 UV0');
          const base = !confirmed && item.material_indices?.includes(index) ? item.material_colors?.[index] || item.base_color_hex : undefined;
          const proof = withArtwork(filmProofs.get(index), map);
          if (proof?.foilLayers?.length) {
            const material = original.clone();
            material.color.set(base || 0xffffff);
            material.vertexColors = false;
            return printLayers(material, proof);
          }
          return printFilm(original.clone(), map, base);
        };
        mesh.material = Array.isArray(mesh.material) ? mesh.material.map(film) : film(mesh.material);
        return;
      }
      const region = (area?.id || area?.regionKey || mesh.userData.regionKey)?.toLowerCase() ||
        ({ 正面设计区域: 'front', 背面设计区域: 'back' })[mesh.name] ||
        (/^小盒子设计区域/.test(mesh.name) ? 'inner' + (mesh.name.slice(7) || '1') : '');
      if (mesh.userData.guideOnly || region) {
        mesh.visible = !!maps[region];
        if (mesh.visible) {
          mesh.material = suiteArtworkMaterial(mesh, maps[region], closed, layers[region]);
        }
        return;
      }
      const paint = original => {
        if (Array.isArray(item.material_indices) || item.lining || guides) {
          return suiteMaterial(original, mesh.name, parser, item, guides);
        }
        const material = solid(original);
        const name = [mesh.name, material.name, mesh.parent?.name].map(s =>
          (s || '').toLowerCase().replace(/[-_ ]/g, '').replace(/^pouch/, '').replace('gusset', 'side'));
        const face = name.find(k => maps[k]);
        if (!face || !mesh.geometry.attributes.uv) return material;
        const m = material.clone();
        if (layers[face]) {
          return printLayers(m, withArtwork(layers[face], maps[face]));
        }
        m.map = maps[face];
        m.color.set(0xffffff);
        return m;
      };
      mesh.material = Array.isArray(mesh.material) ? mesh.material.map(paint) : paint(mesh.material);
    });
    const group = new T.Group();
    const pivot = new T.Group();
    pivot.add(root);
    group.add(pivot);
    const base = closed?.bounds ?? new T.Box3().setFromObject(root, true);
    const span = base.getSize(new T.Vector3());
    const shadow = contactShadow(span.x, span.z);
    shadow.position.add(base.getCenter(new T.Vector3()).setY(base.min.y));
    group.add(shadow);
    const bag = artwork && closed && createSuiteBag(item, closed, animationEnvelope(root, animations, anim), artwork, layers);
    group.position.y = -base.min.y;
    const bagBounds = bag && new T.Box3().setFromObject(bag, true).translate(group.position);
    if (bag) {
      const { width, depth } = item.bag?.dimensions ?? bagDimensions(closed.size);
      bag.add(contactShadow(width, depth));
      group.add(bag);
    }
    lighting.apply({ ...item.lighting, modelYawRad });
    resources.track(group);
    boxAnim = anim;
    const upright = !!pouch || /bag|pouch|提袋|泡袋/i.test(item.product_kind ||
      [item.templateId, item.productPreview?.title, item.title].join(' '));
    const liners = [];
    root.traverseVisible(node => {
      if (node.isMesh && /^(内衬|内托|liner)(?:[._]\d+)?$/i.test(node.name)) liners.push(node);
    });
    current = { root, group, resources, bag, bagBounds, pivot, base, upright, liners };
    scene.add(group);
    syncToggleButton();
    controlsBar.querySelector('.view-btn')?.click();
    lighting.orient(controls);
    status.textContent = '';
    draw();
    requestAnimationFrame(() => {
      if (id === generation) console.info('[suite] first frame', {
        ...timing, sceneMs: Math.round(performance.now() - ready),
        totalMs: Math.round(performance.now() - started), navigationMs: Math.round(performance.now()),
      });
    });
  } catch {
    anim?.dispose();
    resources.dispose();
    if (id === generation && current?.resources === resources) release();
    if (id === generation) status.textContent = '模型加载失败，请返回平面稿重新打开';
  }
}

async function resolvePreview() {
  // The read-only web gallery sends the already-resolved style, never a credential.
  if (rawToken === 'embed' && window.parent !== window) {
    return new Promise(resolve => {
      function receive(event) {
        if (event.origin !== location.origin || event.source !== window.parent || !event.data?.styles) return;
        window.removeEventListener('message', receive);
        resolve(event.data);
      }
      window.addEventListener('message', receive);
    });
  }
  const payload = internalPreview ? { previewToken: token } : { token };
  const res = await fetch('/api/mini/design-share/resolve', { method: 'POST', credentials: 'omit',
    headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) });
  const body = await res.json();
  if (!res.ok || body.code !== 0 || !body.data?.styles?.[styleIndex]) {
    throw new Error(body.msg || '');
  }
  return body.data;
}

async function start() {
  const data = await resolvePreview();
  confirmed = Boolean(data.manifest?.confirmedAt);
  const resolved = performance.now();
  const models = suiteModels(data.styles);
  if (!models.length) throw new Error('');
  setup();
  buildControls();
  console.info('[suite] startup', { modulesMs: Math.round(boot), resolveMs: Math.round(resolved - boot),
    setupMs: Math.round(performance.now() - resolved) });
  modelsCache = batchModels(models, createModelResources());
  buildTopbar(models, data.styleIndex ?? styleIndex);
  function checkExpiry() {
    if (!data.expiresAt) return;
    const delay = data.expiresAt * 1000 - Date.now();
    if (delay > 0) return setTimeout(checkExpiry, Math.min(86400000, delay));
    generation++;
    release();
    modelsCache.dispose();
    lighting.dispose();
    topbar.replaceChildren();
    draw();
    status.textContent = data.internalPreview ? '预览已过期，请返回重新打开' : '分享已过期';
  }
  checkExpiry();
}
start().catch(() => { status.textContent = '暂时无法打开立体预览，请返回查看平面稿'; });
