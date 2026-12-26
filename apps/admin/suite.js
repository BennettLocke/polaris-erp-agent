import * as T from 'three';
import { hideGuide, solid } from './suite-art.js';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';

const $ = selector => document.querySelector(selector);
const [rawToken = '', index = '0'] = location.hash.slice(1).split('/');
const internalPreview = rawToken.startsWith('p:');
const token = internalPreview ? rawToken.slice(2) : rawToken;
history.replaceState(null, '', location.pathname);
const stage = $('main'), status = $('output');
const scene = new T.Scene(), camera = new T.PerspectiveCamera(34, 1, 0.01, 100);
let renderer, controls, current, generation = 0;
function draw() { renderer.render(scene, camera); }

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
  controls.addEventListener('start', () => $('footer .selected')?.classList.remove('selected'));
  new ResizeObserver(() => {
    camera.aspect = stage.clientWidth / stage.clientHeight;
    camera.updateProjectionMatrix();
    renderer.setSize(stage.clientWidth, stage.clientHeight);
    draw();
  }).observe(stage);
}

function buttons(parent, labels, select) {
  labels.forEach((label, i) => {
    const button = document.createElement('button');
    button.textContent = label;
    button.onclick = () => {
      parent.querySelector('.selected')?.classList.remove('selected');
      button.classList.add('selected');
      select(i);
    };
    parent.append(button);
  });
  parent.firstChild.click();
}

async function textures(item) {
  const maps = {};
  const loader = new T.TextureLoader();
  await Promise.all(Object.entries(item.face_urls).map(async ([name, url]) => {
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
  maps.right = item.pouch_shared_side && /pouch|泡袋/i.test(item.product_kind + item.title)
    ? maps.left : maps.sideright || maps.right || maps.left;
  maps.sideleft = maps.left;
  maps.sideright = item.pouch_shared_side ? maps.left : maps.right;
  if (!item.bag_diff_sides) maps.bagback = maps.bagfront || maps.bag;
  return maps;
}

function release(root) {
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
    if (animations.length) {
      const mixer = new T.AnimationMixer(root);
      const action = mixer.clipAction(animations[0]);
      action.setLoop(T.LoopOnce, 1);
      action.clampWhenFinished = true;
      action.play();
      mixer.setTime(animations[0].duration);
    }
    let matched = 0;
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
          matched++;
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
          (s || '').toLowerCase().replace(/[-_ ]/g, '').replace(/^pouch/, '').replace('gusset','side'));
        const face = name.find(k => maps[k]);
        if (!face || !mesh.geometry.attributes.uv) return material;
        matched++;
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
    const size = bounds.getSize(new T.Vector3());
    const group = new T.Group();
    root.position.sub(bounds.getCenter(new T.Vector3()));
    group.add(root);
    const aspect = stage.clientWidth / stage.clientHeight;
    group.scale.setScalar(2 / Math.max(size.x / aspect, size.y, size.z / aspect));
    release(current);
    current = group;
    scene.add(group);
    $('footer button').click();
    status.textContent = '';
    $('aside').textContent = matched ? '效果仅供参考，颜色与工艺以实物为准' : '模型缺少对应的贴图面，仅展示原始模型';
    draw();
  } catch {
    if (id === generation) status.textContent = '模型加载失败，请返回平面稿重新打开';
  }
}

async function start() {
  const payload = internalPreview ? { previewToken: token } : { token };
  const res = await fetch('/api/mini/design-share/resolve', { method:'POST', credentials:'omit',
    headers:{ 'Content-Type':'application/json' }, body:JSON.stringify(payload) });
  const body = await res.json();
  if (!res.ok || body.code !== 0 || !body.data?.styles?.[index]) {
    throw new Error(body.msg || '');
  }
  const { data } = body;
  const style = data.styles[index];
  const models = style.items.filter(m => m.has_3d_model);
  if (!models.length) throw new Error('');
  $('span').textContent = style.name + (data.internalPreview ? ' · 3D立体（内部预览）' : ' · 3D立体');
  setup();
  buttons($('footer'), ['正斜','正面','侧面','背面'], i => {
    camera.position.set(...[[.58,.3,1],[0,0,1],[1,0,0],[0,0,-1]][i]).setLength(4.65);
    controls.update();
    draw();
  });
  buttons($('nav'), models.map(m => m.productPreview?.title || m.title), i => show(models[i]));
  function checkExpiry() {
    const delay = data.expiresAt * 1000 - Date.now();
    if (delay > 0) return setTimeout(checkExpiry, Math.min(86400000, delay));
    generation++;
    release(current);
    current = null;
    $('nav').replaceChildren();
    draw();
    status.textContent = data.internalPreview ? '预览已过期，请返回重新打开' : '分享已过期';
  }
  checkExpiry();
}
start().catch(() => { status.textContent = '暂时无法打开立体预览，请返回查看平面稿'; });
