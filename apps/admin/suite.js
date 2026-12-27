import * as T from 'three';
import { createSuiteBoxAnimation, hideGuide, navigateBackToFlatTab, solid, suiteTabs } from './suite-art.js';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';

const $ = selector => document.querySelector(selector);
const [rawToken = '', indexRaw = '0'] = location.hash.slice(1).split('/');
const styleIndex = /^\d+$/.test(indexRaw) ? Number(indexRaw) : 0;
const internalPreview = rawToken.startsWith('p:');
const token = internalPreview ? rawToken.slice(2) : rawToken;
history.replaceState(null, '', location.pathname);

const stage = $('main'), status = $('output'), topbar = $('.topbar'), controlsBar = $('.controls'), tabsBar = $('.tabs'), toggleBtn = $('.toggle-box'), toggleLabel = $('.toggle-label');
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

function stopAnimationLoop() {
  if (animFrame) {
    cancelAnimationFrame(animFrame);
    animFrame = 0;
  }
  lastFrameTime = 0;
}

function syncToggleButton() {
  if (!toggleBtn) return;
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
  if (changed) draw();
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
  controls.minDistance = .8;
  controls.maxDistance = 12;
  controls.addEventListener('change', draw);
  controls.addEventListener('start', () => controlsBar.querySelector('.view-btn.selected')?.classList.remove('selected'));
  new ResizeObserver(() => {
    if (!stage.clientWidth || !stage.clientHeight) return;
    camera.aspect = stage.clientWidth / stage.clientHeight;
    camera.updateProjectionMatrix();
    renderer.setSize(stage.clientWidth, stage.clientHeight);
    draw();
  }).observe(stage);
}

function buildControls() {
  controlsBar.replaceChildren();
  const presets = [
    ['正斜', [.58, .3, 1]],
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
      camera.position.set(...pos).setLength(4.65);
      controls.update();
      draw();
    };
    controlsBar.append(button);
  });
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

async function textures(item) {
  const maps = {};
  const loader = new T.TextureLoader();
  await Promise.all(Object.entries(item.face_urls || {}).map(async ([name, url]) => {
    let key = name.toLowerCase().replace(/[-_]/g, '').replace(/^pouch/, '').replace('gusset', 'side');
    key = key.replace(/^(left|right)(side|back)$/, '$2$1');
    if (key === 'sideright' && item.pouch_shared_side) return;
    const map = await loader.loadAsync(url);
    map.flipY = false;
    map.colorSpace = T.SRGBColorSpace;
    map.anisotropy = Math.min(8, renderer.capabilities.getMaxAnisotropy());
    maps[key] = map;
  }));
  maps.left ||= maps.sideleft || maps.side || maps.sharedside;
  maps.right = item.pouch_shared_side && /pouch|泡袋/i.test((item.product_kind || '') + (item.title || ''))
    ? maps.left : maps.sideright || maps.right || maps.left;
  maps.sideleft = maps.left;
  maps.sideright = item.pouch_shared_side ? maps.left : maps.right;
  if (!item.bag_diff_sides) maps.bagback = maps.bagfront || maps.bag;
  return maps;
}

function release(root) {
  stopAnimationLoop();
  boxAnim?.dispose();
  boxAnim = null;
  syncToggleButton();
  root?.traverse(mesh => {
    if (!mesh.isMesh) return;
    mesh.geometry.dispose();
    for (const m of [].concat(mesh.material)) {
      for (const tex of Object.values(m)) if (tex?.isTexture) tex.dispose();
      m.dispose();
    }
  });
  root?.traverse(node => Object.values(node.userData.maps || {}).forEach(map => map?.dispose()));
  root?.removeFromParent();
}

async function show(item) {
  const id = ++generation;
  release(current);
  current = null;
  draw();
  status.textContent = '正在加载立体预览…';
  try {
    const [{ scene: root, animations, parser }, maps] = await Promise.all([
      new GLTFLoader().loadAsync(item.glb_url), textures(item)
    ]);
    root.userData.maps = maps;
    if (id !== generation) return release(root);
    const anim = createSuiteBoxAnimation(root, animations, T);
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
    if (parser.json.asset.extras?.frontAxis === '-Z') root.rotateY(Math.PI);
    const bounds = new T.Box3().setFromObject(root);
    if (anim) {
      anim.sample(0);
      bounds.union(new T.Box3().setFromObject(root));
      anim.sample(anim.duration);
    }
    const size = bounds.getSize(new T.Vector3());
    const group = new T.Group();
    root.position.sub(bounds.getCenter(new T.Vector3()));
    group.add(root);
    const aspect = (stage.clientWidth || 1) / (stage.clientHeight || 1);
    group.scale.setScalar(2 / Math.max(size.x / aspect, size.y, size.z / aspect));
    group.position.y = anim ? 0.18 : 0.08;
    release(current);
    boxAnim = anim;
    current = group;
    scene.add(group);
    syncToggleButton();
    controlsBar.querySelector('.view-btn')?.click();
    status.textContent = '';
    draw();
  } catch {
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
    release(current);
    current = null;
    topbar.replaceChildren();
    draw();
    status.textContent = data.internalPreview ? '预览已过期，请返回重新打开' : '分享已过期';
  }
  checkExpiry();
}
start().catch(() => { status.textContent = '暂时无法打开立体预览，请返回查看平面稿'; });
