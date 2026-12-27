import * as T from 'three';
import { animationEnvelope, createModelResources } from './src/components/business/products/product-model-preview.helpers.ts';
import { bagDimensions, measureClosedBox } from './src/components/business/products/carry-bag/paper-bag.js';
import { contactShadow, createSuiteBag, fitSuiteCamera } from './suite-scene.js';
import { bagArtwork, DEFAULT_VIEW, createSuiteBoxAnimation, hideGuide, navigateBackToFlatTab, solid, suiteTabs } from './suite-art.js';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';

const $ = selector => document.querySelector(selector);
const [rawToken = '', indexRaw = '0'] = location.hash.slice(1).split('/');
const styleIndex = /^\d+$/.test(indexRaw) ? Number(indexRaw) : 0;
const internalPreview = rawToken.startsWith('p:');
const token = internalPreview ? rawToken.slice(2) : rawToken;
history.replaceState(null, '', location.pathname);

const comboBtn = $('.toggle-bag');
const stage = $('.viewport'), status = $('output'), topbar = $('.topbar'), controlsBar = $('.controls'), tabsBar = $('.tabs'), toggleBtn = $('.toggle-box'), toggleLabel = $('.toggle-label');
const scene = new T.Scene(), camera = new T.PerspectiveCamera(34, 1, 0.01, 100);
let renderer, controls, current, boxAnim = null, animFrame = 0, lastFrameTime = 0, generation = 0;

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
  const box = new T.Box3(), local = new T.Box3();
  current.root.updateWorldMatrix(true, true);
  current.root.traverseVisible(node => {
    if (!node.isMesh) return;
    const source = node.boundingBox !== undefined ? node : node.geometry;
    if (!source.boundingBox || node.isSkinnedMesh) source.computeBoundingBox();
    box.union(local.copy(source.boundingBox).applyMatrix4(node.matrixWorld));
  });
  if (box.isEmpty()) return;
  const distance = fitSuiteCamera(camera, controls.target, direction, box,
    current.bag?.visible ? current.bagBounds : null);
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
  renderer.toneMapping = T.ACESFilmicToneMapping;
  stage.append(renderer.domElement);
  const pmrem = new T.PMREMGenerator(renderer);
  const room = new RoomEnvironment();
  scene.environment = pmrem.fromScene(room, .04).texture;
  scene.environmentIntensity = .72;
  room.dispose();
  pmrem.dispose();
  const key = new T.DirectionalLight(0xfff9ee, 2);
  key.position.set(3, 5, 4);
  scene.add(key);
  controls = new OrbitControls(camera, renderer.domElement);
  controls.enablePan = false;
  controls.addEventListener('change', draw);
  controls.addEventListener('start', () => controlsBar.querySelector('.view-btn.selected')?.classList.remove('selected'));
  new ResizeObserver(() => {
    if (!stage.clientWidth || !stage.clientHeight) return;
    camera.aspect = stage.clientWidth / stage.clientHeight;
    camera.updateProjectionMatrix();
    renderer.setSize(stage.clientWidth, stage.clientHeight);
    if (current) frame();
    else draw();
  }).observe(stage);
}

function buildControls() {
  controlsBar.replaceChildren();
  const presets = [
    ['正斜', DEFAULT_VIEW],
    ['正面', [0, 0, 1]],
    ['侧面', [1, 0, 0]],
    ['背面', [0, 0, -1]],
  ];
  presets.forEach(([label, pos]) => {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'view-btn';
    button.textContent = label;
    button.onclick = () => {
      controlsBar.querySelector('.view-btn.selected')?.classList.remove('selected');
      button.classList.add('selected');
      frame(pos);
    };
    controlsBar.append(button);
  });
  comboBtn.onclick = () => {
    if (!current?.bag) return;
    current.bag.visible = !current.bag.visible;
    syncToggleButton();
    frame();
  };
  if (toggleBtn) {
    toggleBtn.hidden = true;
    toggleBtn.disabled = true;
    toggleBtn.classList.remove('is-open');
    if (toggleLabel) toggleLabel.textContent = '开盒';
    toggleBtn.onclick = () => {
      if (!boxAnim) return;
      boxAnim.toggle();
      syncToggleButton();
      if (!animFrame) {
        lastFrameTime = 0;
        animFrame = requestAnimationFrame(tickAnimation);
      }
    };
  }
}

function buildTabs(style) {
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

function buildTopbar(style, models) {
  topbar.replaceChildren();
  if (models.length <= 1) {
    const title = document.createElement('span');
    title.className = 'topbar-title';
    title.textContent = models[0]?.productPreview?.title || models[0]?.title || style.name || '3D立体预览';
    topbar.append(title);
    show(models[0]);
    return;
  }
  models.forEach((m, i) => {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'topbar-pill';
    button.textContent = m.productPreview?.title || m.title || ('款式 ' + (i + 1));
    button.onclick = () => {
      topbar.querySelector('.topbar-pill.selected')?.classList.remove('selected');
      button.classList.add('selected');
      show(m);
    };
    topbar.append(button);
  });
  topbar.firstChild.click();
}

async function textures(item, resources) {
  const maps = {};
  const loader = new T.TextureLoader();
  const load = async url => {
    const map = await loader.loadAsync(url);
    resources.track(map);
    map.flipY = false;
    map.colorSpace = T.SRGBColorSpace;
    map.anisotropy = Math.min(8, renderer.capabilities.getMaxAnisotropy());
    return map;
  };
  const urls = bagArtwork(item);
  const front = urls && load(urls[0]);
  const back = urls && (urls[0] === urls[1] ? front : load(urls[1]));
  const faces = Object.entries(item.face_urls || {}).map(async ([name, url]) => {
    if (!url || name === 'bagFront' || name === 'bagBack') return;
    let key = name.toLowerCase().replace(/[-_]/g, '').replace(/^pouch/, '').replace('gusset', 'side');
    key = key.replace(/^(left|right)(side|back)$/, '$2$1');
    if (key === 'sideright' && item.pouch_shared_side) return;
    maps[key] = await load(url);
  });
  const [artwork] = await Promise.all([urls && Promise.all([front, back]), ...faces]);
  maps.left ||= maps.sideleft || maps.side || maps.sharedside;
  maps.right = item.pouch_shared_side && /pouch|泡袋/i.test((item.product_kind || '') + (item.title || ''))
    ? maps.left : maps.sideright || maps.right || maps.left;
  maps.sideleft = maps.left;
  maps.sideright = item.pouch_shared_side ? maps.left : maps.right;
  return { maps, artwork };
}

function release() {
  stopAnimationLoop();
  boxAnim?.dispose();
  boxAnim = null;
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
  const resources = createModelResources();
  let anim;
  try {
    const [{ scene: root, animations, parser }, { maps, artwork }] = await Promise.all([
      new GLTFLoader().loadAsync(item.glb_url).then(gltf => {
        resources.track(gltf.scene);
        return gltf;
      }),
      textures(item, resources),
    ]);
    if (id !== generation) return resources.dispose();
    if (parser.json.asset.extras?.frontAxis === '-Z') root.rotateY(Math.PI);
    anim = createSuiteBoxAnimation(root, animations, T);
    // Capture the unprinted lid material before binding customer artwork.
    const closed = artwork && measureClosedBox(root);
    const guides = root.getObjectsByProperty('isMesh', true).some(m => m.userData.guideOnly);
    if (maps.backleft || maps.backright) {
      if (item.pouch_shared_side) maps.right = maps.left;
    }
    root.traverse(mesh => {
      if (hideGuide(mesh) || !mesh.isMesh) return;
      const region = mesh.userData.regionKey?.toLowerCase() ||
        ({ 正面设计区域: 'front', 背面设计区域: 'back' })[mesh.name] ||
        (/^小盒子设计区域/.test(mesh.name) ? 'inner' + (mesh.name.slice(7) || '1') : '');
      if (mesh.userData.guideOnly || region) {
        mesh.visible = !!maps[region];
        if (mesh.visible) {
          mesh.material = new T.MeshStandardMaterial({ map: maps[region], transparent: true,
            side: T.DoubleSide, roughness: .46, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 });
        }
        return;
      }
      const paint = original => {
        const material = solid(original);
        if (guides && !/内衬|内里|五金|烫金|磁铁/.test(mesh.name + material.name)) {
          const film = material.clone();
          film.color.set(item.base_color_hex);
          return film;
        }
        const name = [mesh.name, material.name, mesh.parent?.name].map(s =>
          (s || '').toLowerCase().replace(/[-_ ]/g, '').replace(/^pouch/, '').replace('gusset', 'side'));
        const face = name.find(k => maps[k]);
        if (!face || !mesh.geometry.attributes.uv) return material;
        const m = material.clone();
        m.map = maps[face];
        m.color.set(0xffffff);
        m.roughness = .48;
        return m;
      };
      mesh.material = Array.isArray(mesh.material) ? mesh.material.map(paint) : paint(mesh.material);
    });
    const group = new T.Group();
    group.add(root);
    const bag = closed && createSuiteBag(item, closed, animationEnvelope(root, animations, anim), artwork);
    const bagBounds = bag && new T.Box3().setFromObject(bag, true);
    if (bag) {
      const span = closed.bounds.getSize(new T.Vector3());
      const shadow = contactShadow(span.x, span.z);
      const center = closed.bounds.getCenter(new T.Vector3());
      shadow.position.add(center.setY(closed.bounds.min.y));
      const { width, depth } = item.bag?.dimensions ?? bagDimensions(closed.size);
      bag.add(contactShadow(width, depth));
      group.add(bag, shadow);
    }
    resources.track(group);
    boxAnim = anim;
    current = { root, group, resources, bag, bagBounds };
    scene.add(group);
    syncToggleButton();
    controlsBar.querySelector('.view-btn')?.click();
    status.textContent = '';
    draw();
  } catch {
    anim?.dispose();
    resources.dispose();
    if (id === generation && current?.resources === resources) release();
    if (id === generation) status.textContent = '模型加载失败，请返回平面稿重新打开';
  }
}

async function start() {
  const payload = internalPreview ? { previewToken: token } : { token };
  const res = await fetch('/api/mini/design-share/resolve', { method: 'POST', credentials: 'omit',
    headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) });
  const body = await res.json();
  if (!res.ok || body.code !== 0 || !body.data?.styles?.[styleIndex]) {
    throw new Error(body.msg || '');
  }
  const { data } = body;
  const style = data.styles[styleIndex];
  const models = style.items.filter(m => m.has_3d_model);
  if (!models.length) throw new Error('');
  setup();
  buildControls();
  buildTabs(style);
  buildTopbar(style, models);
  function checkExpiry() {
    const delay = data.expiresAt * 1000 - Date.now();
    if (delay > 0) return setTimeout(checkExpiry, Math.min(86400000, delay));
    generation++;
    release();
    topbar.replaceChildren();
    draw();
    status.textContent = data.internalPreview ? '预览已过期，请返回重新打开' : '分享已过期';
  }
  checkExpiry();
}
start().catch(() => { status.textContent = '暂时无法打开立体预览，请返回查看平面稿'; });
