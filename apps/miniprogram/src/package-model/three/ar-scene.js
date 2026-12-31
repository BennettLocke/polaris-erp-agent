import * as THREE from 'three';
import { createStudioEnvironment } from './studio-environment.js';
import { parseBoxModel, createResourceDisposer, createMaterialColors, applyModelAnisotropy, applyRenderProfile, orientLights } from './box-scene.js';
import { preparePackaging } from './packaging-v4.js';
import { createBoxAnimation } from './box-animation.js';
import { createEnvironmentTexture } from './environment.js';
import { createArBackground } from './ar-background.js';
import { createArTracking } from './ar-tracking.js';
import { createPlaneLock } from './ar-plane-lock.js';
import { createArPlacement, createArGestures } from './ar-placement.js';
import { createVkSession } from './vk-session.js';
import { assertArGl, createArGlTrace, clearArComposite } from './ar-gl.js';

const finiteMatrix = value => value?.length === 16 && Array.from(value).every(Number.isFinite);
const clamp = value => Math.max(0, Math.min(1, value));
const abortIfNeeded = signal => {
  if (signal.aborted) throw Object.assign(new Error('AR initialization cancelled'), { name: 'AbortError' });
};

export function applyArCamera(camera, frame) {
  const source = frame?.camera;
  if (!source || !finiteMatrix(source.viewMatrix) || typeof source.getProjectionMatrix !== 'function') return false;
  const projection = source.getProjectionMatrix(.01, 100);
  if (!finiteMatrix(projection)) return false;
  const view = new THREE.Matrix4().fromArray(source.viewMatrix), matrix = new THREE.Matrix4().fromArray(projection);
  if (Math.abs(view.determinant()) < 1e-10 || Math.abs(matrix.determinant()) < 1e-10) return false;
  camera.matrixAutoUpdate = false; camera.matrixWorldAutoUpdate = false;
  camera.matrixWorldInverse.copy(view); camera.matrixWorld.copy(view).invert();
  camera.matrix.copy(camera.matrixWorld);
  camera.matrixWorld.decompose(camera.position, camera.quaternion, camera.scale);
  camera.projectionMatrix.copy(matrix); camera.projectionMatrixInverse.copy(matrix).invert();
  return true;
}

export async function createArScene({ canvas, context, buffer, width, height, displayWidth, displayHeight,
  api, profile, environmentData, config = {}, arConfig = null, skuKey = '', openness = 0,
  signal = { aborted: false }, isResourceUrl = () => false, onState = () => {}, onColorError = () => {},
  onSessionError = () => {}, antialias = true, forceV2 = false,
} = {}) {
  abortIfNeeded(signal);
  const gltf = await parseBoxModel(buffer, signal, isResourceUrl);
  const release = createResourceDisposer();
  const glTrace = createArGlTrace(context);
  let renderer, animation, environment, environmentTarget, background, vk, placement, gestures, scene, reticle, pendingVk;
  let disposed = false, active = true, ready = false, lastRender = null, lastFrameAt = Date.now();
  let firstFrameDeadline, previousState = '', lastTime = null, lastTimestamp = null;
  let initializationPhase = 'renderer-init';
  let key = skuKey, open = Number.isFinite(openness) ? clamp(openness) : 0;
  const tracking = createArTracking();
  const lock = forceV2 ? createPlaneLock() : null;
  let scanStarted = null;
  function losePlane() {
    tracking.lose(); gestures?.reset(); placement?.rePlace(); lock?.reset();
    if (placement) placement.object.visible = false;
    if (reticle) reticle.visible = false;
  }
  function dispose() {
    if (disposed) return;
    disposed = true; active = false;
    signal.removeEventListener?.('abort', dispose);
    pendingVk?.dispose(); vk?.dispose(); gestures?.reset();
    background?.dispose(); animation?.dispose();
    release(gltf); if (scene) { release(scene); scene.clear(); scene.environment = null; }
    if (environmentTarget) environmentTarget.dispose(); else environment?.dispose();
    renderer?.renderLists.dispose(); renderer?.dispose();
  }
  signal.addEventListener?.('abort', dispose);
  try {
    abortIfNeeded(signal);
    const packaging = preparePackaging(gltf);
    animation = createBoxAnimation(gltf.scene, packaging.clips);
    // Calibration is closed-pose based; do this before any placement transform.
    animation?.seek(animation.getState().duration);
    renderer = new THREE.WebGLRenderer({ canvas, context: glTrace.context, antialias, alpha: false, preserveDrawingBuffer: false });
    renderer.setPixelRatio(1); renderer.setSize(width, height, false); renderer.autoClear = false;
    renderer.debug.onShaderError = (gl, program) => {
      throw Object.assign(new Error(`AR model shader: ${gl.getProgramInfoLog(program)}`), { stage: 'renderer', code: 'AR_MODEL_SHADER_FAILED' });
    };
    scene = new THREE.Scene();
    const keyLight = new THREE.DirectionalLight(), fillLight = new THREE.HemisphereLight();
    scene.add(keyLight, fillLight);
    const settings = applyRenderProfile({ scene, keyLight, fillLight, renderer }, profile);
    scene.background = null; renderer.shadowMap.enabled = false; keyLight.castShadow = false;
    initializationPhase = 'environment';
    if (environmentData) environment = createEnvironmentTexture(environmentData);
    else {
      const generator = new THREE.PMREMGenerator(renderer), room = createStudioEnvironment(settings.environment.type);
      try { environmentTarget = generator.fromScene(room, settings.environment.sigma); environment = environmentTarget.texture; }
      finally { room.dispose(); generator.dispose(); }
    }
    scene.environment = environment;
    const camera = new THREE.PerspectiveCamera();
    initializationPhase = 'camera-compositor';
    background = createArBackground(context);
    renderer.resetState();
    assertArGl(context, 'renderer-init');
    initializationPhase = 'camera-start';
    pendingVk = createVkSession({ api, gl: context, signal, forceV2,
      onTracking: value => { if (value === false) losePlane(); },
      onError: error => {
        if (disposed) return;
        tracking.lose();
        try { onSessionError(error); } finally { dispose(); }
      },
    });
    vk = await pendingVk;
    abortIfNeeded(signal);
    if (vk.actualVersion === 'v1') throw Object.assign(new Error('Expected V2, received V1'), {
      stage: 'capability', code: 'AR_VERSION_MISMATCH', vkVersion: 'v1' });
    assertArGl(context, 'camera-start', vk.version);
    firstFrameDeadline = Date.now() + 10000;
    lastFrameAt = Date.now(); tracking.rePlace();
    placement = createArPlacement({ root: gltf.scene, calibration: arConfig });
    packaging.restore?.();
    scene.add(placement.object);
    const colors = createMaterialColors(gltf.scene, gltf.parser, config, onColorError);
    colors.setSku(key);
    const anisotropy = applyModelAnisotropy(gltf.scene, renderer);
    gltf.scene.traverse(node => { if (node.isMesh) { node.castShadow = false; node.receiveShadow = false; } });
    animation?.seek((1 - open) * animation.getState().duration);
    reticle = new THREE.Mesh(new THREE.RingGeometry(.045, .055, 48), new THREE.MeshBasicMaterial({ color: '#ffffff', side: THREE.DoubleSide, depthTest: false, toneMapped: false }));
    reticle.geometry.rotateX(-Math.PI / 2); reticle.matrixAutoUpdate = false; reticle.visible = false;
    scene.add(reticle);
    function getState() {
      return { ...placement.getState(), ...tracking.getState(), calibrated: placement.calibrated, metric: vk.metric,
        compatible: forceV2, actualVersion: vk.actualVersion,
        openness: animation ? animation.getState().openness : open, skuKey: key, version: vk.version };
    }
    function emit() {
      if (disposed || signal.aborted) return;
      const state = getState(), json = JSON.stringify(state);
      if (json !== previousState) { previousState = json; onState(state); }
    }
    const currentHit = (x, y) => {
      if (disposed || !active || !ready || Date.now() - lastFrameAt > 750) return null;
      if (!['ready-to-place', 'placed'].includes(tracking.getState().phase)) return null;
      const hit = vk.hitTest(x, y);
      return !lock || (vk.matchesPlane(hit) && lock.accepts(hit)) ? hit : null;
    };
    gestures = createArGestures({ placement, hitTest: currentHit, getCameraWorldMatrix: () => camera.matrixWorld, onChange: () => {
      if (placement.getState().placed && !tracking.getState().placed) tracking.place();
      emit();
    } });
    function clearComposite() {
      clearArComposite(renderer, context, vk.version, ready ? null : glTrace);
    }
    const runtime = {
      hasAnimation: !!animation, get ready() { return ready; },
      get diagnostics() { return renderer.info; },
      get renderingDiagnostics() { return { width, height, pipeline: 'ar-direct-msaa', effectiveSamples: context.getParameter(context.SAMPLES) || 0,
        anisotropy, vkVersion: vk.version, metric: vk.metric, dimensionsMm: placement.dimensionsMm,
        scaleSource: placement.scaleSource, cameraCompositor: 'webgl2-yuv' }; },
      getState, dispose,
      setActive(value) {
        active = !!value; gestures.reset(); lastTime = null;
        if (!active) { tracking.lose(); vk.dispose(); }
      },
      setSku(value) { if (!disposed) { key = value; const result = colors.setSku(value); emit(); return result; } return false; },
      setOpenness(value) { if (!disposed && Number.isFinite(value)) { open = clamp(value); animation?.seek((1 - open) * animation.getState().duration); emit(); } },
      command({ type } = {}) {
        if (disposed || !active) return;
        if (type === 'open') animation?.open();
        if (type === 'close') animation?.close();
        if (type === 'scale-reset') placement.resetScale();
        if (type === 're-place' || type === 'retry') {
          gestures.reset(); placement.rePlace(); tracking.rePlace(); vk.resetPlane(); lock?.reset(); scanStarted = null;
        }
        emit();
      },
      touch(event) {
        if (disposed || !active || !ready) return;
        if (tracking.getState().phase === 'lost' || tracking.getState().phase === 'scan-timeout') { gestures.reset(); return; }
        gestures.handle(event, { width: displayWidth, height: displayHeight });
      },
      resize(size) {
        if (disposed || signal.aborted) return;
        width = Math.max(1, Math.floor(size.width)); height = Math.max(1, Math.floor(size.height));
        displayWidth = size.displayWidth || displayWidth; displayHeight = size.displayHeight || displayHeight;
        if (canvas.width !== width || canvas.height !== height) renderer.setSize(width, height, false);
        gestures?.reset();
        if (canvas.style) { canvas.style.width = `${displayWidth}px`; canvas.style.height = `${displayHeight}px`; }
      },
      render(time) {
        if (disposed || signal.aborted || !active) return false;
        if (lastRender !== null && time >= lastRender && time - lastRender < 1000 / 30 - 1) return false;
        lastRender = time;
        assertArGl(context, 'before-camera-frame', vk.version);
        const now = Date.now(), frame = vk.getFrame(width, height);
        if (disposed || signal.aborted) return false;
        if (vk.actualVersion === 'v1') throw Object.assign(new Error('V2 unavailable'), {
          stage: 'capability', code: 'AR_VERSION_MISMATCH', vkVersion: 'v1' });
        if (lock && scanStarted !== null && now - scanStarted > 20000) {
          throw Object.assign(new Error('No stable V2 horizontal plane'), { stage: 'tracking', code: 'AR_PLANE_UNSTABLE',
            phase: vk.metric ? 'plane-unstable' : 'plane-anchor-missing', vkVersion: 'v2' });
        }
        assertArGl(context, 'camera-frame', vk.version);
        if (!frame) {
          if (!ready && now > firstFrameDeadline) throw Object.assign(new Error('No compatible AR camera frame'), { stage: 'capability', code: 'AR_CAMERA_FRAME_TIMEOUT' });
          if (ready && now - lastFrameAt > 750) {
            losePlane(); scanStarted ??= now;
            clearComposite(); emit();
          }
          return false;
        }
        const valid = applyArCamera(camera, frame);
        assertArGl(context, 'camera-matrix', vk.version);
        clearComposite();
        let painted;
        try { painted = background.render(frame, width, height); }
        catch (error) {
          if (error?.glError !== undefined) { error.vkVersion = vk.version; throw error; }
          throw Object.assign(new Error(error?.message || 'AR camera texture failed'), {
            stage: 'capability', code: 'AR_CAMERA_TEXTURE_FAILED', phase: 'camera-texture', vkVersion: vk.version });
        }
        if (!ready) glTrace.run('model-state-reset', vk.version, () => renderer.resetState());
        else renderer.resetState();
        assertArGl(context, 'model-state-reset', vk.version);
        if (!painted || !valid) {
          losePlane(); scanStarted ??= now; emit();
          if (!ready && now > firstFrameDeadline) throw Object.assign(new Error('AR WebGL2 camera texture or matrices incompatible'), { stage: 'capability', code: 'AR_CAMERA_TEXTURE_UNSUPPORTED' });
          return false;
        }
        if (frame.timestamp === undefined || frame.timestamp !== lastTimestamp) {
          lastFrameAt = now; lastTimestamp = frame.timestamp;
        }
        ready = true;
        let hit = vk.hitTest(.5, .5);
        if (disposed || signal.aborted) return false;
        assertArGl(context, 'plane-hit-test', vk.version);
        if (lock) {
          if (tracking.getState().placed && !vk.matchesPlane(placement.object.matrixWorld.elements)) losePlane();
          if (!tracking.getState().placed) {
            if (!lock.sample(vk.matchesPlane(hit) ? hit : null, frame.timestamp, now)) hit = null;
          }
        }
        const state = tracking.update({ valid, timestamp: frame.timestamp, hit: !!hit, now });
        if (state.phase === 'lost') lock?.reset();
        if (state.placed || state.phase === 'ready-to-place') scanStarted = null;
        else scanStarted ??= now;
        if (!state.placed && placement.getState().placed) { placement.rePlace(); gestures.reset(); }
        placement.object.visible = state.showModel;
        reticle.visible = !state.placed && state.phase === 'ready-to-place' && !!hit;
        if (hit) { reticle.matrix.fromArray(hit); reticle.matrixWorldNeedsUpdate = true; }
        const delta = lastTime === null ? 0 : Math.max(0, Math.min(.1, (time - lastTime) / 1000)); lastTime = time;
        animation?.update(delta);
        renderer.clearDepth();
        assertArGl(context, 'model-depth-clear', vk.version);
        orientLights(keyLight, camera, placement.object.position);
        renderer.render(scene, camera);
        assertArGl(context, 'model-draw', vk.version);
        emit();
        return true;
      },
    };
    runtime.resize({ width, height, displayWidth, displayHeight });
    return runtime;
  } catch (error) {
    dispose();
    if (error?.name !== 'AbortError' && error && typeof error === 'object') error.phase ||= initializationPhase;
    if (error?.name !== 'AbortError' && !error?.stage) {
      const failure = error instanceof Error ? error : new Error(String(error));
      failure.stage = 'renderer'; failure.code ||= 'AR_RENDERER_INIT_FAILED'; throw failure;
    }
    throw error;
  }
}
