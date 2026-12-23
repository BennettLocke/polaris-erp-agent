import { Box3, Group, Matrix4, Vector3 } from 'three';

const clamp = (value, min, max) => Math.max(min, Math.min(max, value));
const angle = value => Math.atan2(Math.sin(value), Math.cos(value));
const vector = value => Array.isArray(value) && value.length === 3 && value.every(Number.isFinite);
function validCalibration(value) {
  return value?.version === 1 && Number.isSafeInteger(value.asset_id) && value.asset_id > 0
    && Number.isFinite(value.meters_per_unit) && value.meters_per_unit > 0 && value.meters_per_unit <= 1000
    && vector(value.rotation_deg) && vector(value.origin_offset) && vector(value.size_mm)
    && value.size_mm.every(size => size > 0 && size <= 10000);
}
const configurationError = (message, code = 'AR_MODEL_SIZE_INVALID') => Object.assign(new Error(message), { stage: 'configuration', code });
function readMatrix(value) {
  const array = value?.elements || value;
  if ((!Array.isArray(array) && !ArrayBuffer.isView(array)) || array.length !== 16
    || !Array.from(array).every(Number.isFinite)
    || Math.abs(array[3]) > 1e-6 || Math.abs(array[7]) > 1e-6 || Math.abs(array[11]) > 1e-6 || Math.abs(array[15] - 1) > 1e-6) return null;
  const result = new Matrix4().fromArray(array);
  return Math.abs(result.determinant()) > 1e-12 ? result : null;
}
function horizontalMatrix(value) {
  const result = readMatrix(value);
  if (!result) return null;
  const m = result.elements;
  return Math.abs(m[5]) / Math.hypot(m[4], m[5], m[6]) >= .98 ? result : null;
}

export function createArPlacement({ root, calibration = null }) {
  if (!root?.isObject3D) throw new Error('AR placement requires a model root');
  if (calibration !== null && !validCalibration(calibration)) {
    throw configurationError('Invalid AR model calibration', 'AR_MODEL_CALIBRATION_INVALID');
  }
  const object = new Group(), oriented = new Group(), offset = new Group();
  const calibrated = calibration !== null, scaleSource = calibrated ? 'calibration' : 'model';
  const previousParent = root.parent;
  object.add(oriented); oriented.add(offset); offset.add(root);
  let disposed = false, scale = 1, yaw = 0, placed = false, dimensionsMm;
  try {
    if (calibrated) {
      // Original-unit local translation precedes XYZ orientation and conversion to meters.
      offset.position.fromArray(calibration.origin_offset);
      oriented.rotation.set(...calibration.rotation_deg.map(value => (value % 360) * Math.PI / 180), 'XYZ');
      oriented.scale.setScalar(calibration.meters_per_unit);
    }
    object.updateMatrixWorld(true);
    const bounds = new Box3().setFromObject(object, true);
    const size = bounds.getSize(new Vector3()), largest = Math.max(size.x, size.y, size.z);
    if (bounds.isEmpty() || largest <= 0 || ![...bounds.min, ...bounds.max, largest].every(Number.isFinite)) {
      throw configurationError('Model has no visible geometry bounds');
    }
    if (!calibrated) {
      if (largest < .01 || largest > 3 || Math.min(size.x, size.y, size.z) < .0005) {
        throw configurationError('Model geometry is outside supported meter dimensions');
      }
      const center = bounds.getCenter(new Vector3());
      offset.position.set(-center.x, -bounds.min.y, -center.z);
    }
    // Snapshot the closed pose before user scale, yaw or animation changes.
    dimensionsMm = [size.x, size.z, size.y].map(value => value * 1000);
  } catch (error) {
    root.removeFromParent(); previousParent?.add(root);
    throw error;
  }
  object.visible = false;
  const sync = () => {
    object.scale.setScalar(scale);
    object.rotation.set(0, yaw, 0);
    object.visible = placed;
    object.updateMatrixWorld(true);
  };
  const getState = () => ({ scale, yaw, placed, dimensionsMm: [...dimensionsMm], scaleSource });
  return {
    object, calibrated, getState, scaleSource,
    get dimensionsMm() { return [...dimensionsMm]; },
    place(matrixArray, cameraWorldMatrix) {
      if (disposed || placed) return false;
      const hit = horizontalMatrix(matrixArray);
      if (!hit) return false;
      object.position.setFromMatrixPosition(hit);
      const camera = readMatrix(cameraWorldMatrix), m = hit.elements;
      yaw = Math.atan2(m[8], m[10]);
      if (camera) {
        const dx = camera.elements[12] - object.position.x, dz = camera.elements[14] - object.position.z;
        if (Math.hypot(dx, dz) > 1e-8) yaw = Math.atan2(dx, dz);
      }
      placed = true; sync(); return true;
    },
    move(matrixArray) {
      if (disposed || !placed) return false;
      const hit = horizontalMatrix(matrixArray);
      if (!hit) return false;
      object.position.setFromMatrixPosition(hit); sync(); return true;
    },
    setScale(relative) {
      if (disposed || !Number.isFinite(relative)) return;
      scale = clamp(relative, .25, 4); sync();
    },
    rotate(deltaRadians) {
      if (disposed || !Number.isFinite(deltaRadians)) return;
      yaw = angle(yaw + angle(deltaRadians)); sync();
    },
    resetScale() { if (!disposed) { scale = 1; sync(); } },
    rePlace() { if (!disposed) { placed = false; sync(); } },
    dispose() {
      if (disposed) return;
      disposed = true; placed = false; object.visible = false;
      object.removeFromParent(); root.removeFromParent();
    },
  };
}

function point(touch) {
  const x = touch?.x ?? touch?.clientX ?? touch?.pageX, y = touch?.y ?? touch?.clientY ?? touch?.pageY;
  return touch?.identifier !== undefined && Number.isFinite(x) && Number.isFinite(y)
    ? { id: touch.identifier, x, y } : null;
}
const distance = (a, b) => Math.hypot(b.x - a.x, b.y - a.y);
const direction = (a, b) => Math.atan2(b.y - a.y, b.x - a.x);

// Coordinates are local CSS pixels; the native wrapper filters all control touches.
export function createArGestures({ placement, hitTest, getCameraWorldMatrix, onChange }) {
  let single = null, pair = null, blocked = false;
  const reset = () => { single = null; pair = null; blocked = false; };
  const changed = () => onChange?.(placement.getState());
  const rebasePair = touches => {
    const [a, b] = touches;
    pair = { ids: [a.id, b.id], a, b, distance: distance(a, b), angle: direction(a, b) };
  };
  return {
    reset,
    handle(event, { width, height } = {}) {
      const type = String(event?.type || '').toLowerCase();
      if (type === 'touchcancel') { reset(); return; }
      if (!['touchstart', 'touchmove', 'touchend'].includes(type)) return;
      if (![width, height].every(value => Number.isFinite(value) && value > 0)) { reset(); return; }
      const touches = Array.from(event.touches || [], point);
      if (touches.some(touch => !touch) || new Set(touches.map(touch => touch.id)).size !== touches.length) { reset(); return; }
      if (type === 'touchend') {
        const ended = Array.from(event.changedTouches || [], point).find(touch => touch?.id === single?.id);
        if (single && ended && !blocked && !single.dragged && distance(single.start, ended) < 8
          && !placement.getState().placed) {
          const hit = hitTest(clamp(ended.x / width, 0, 1), clamp(ended.y / height, 0, 1));
          if (hit && placement.place(hit, getCameraWorldMatrix?.())) changed();
        }
        single = null; pair = null;
        if (touches.length === 0) reset(); else blocked = true;
        return;
      }
      if (touches.length >= 2) {
        blocked = true; single = null;
        if (!pair || !pair.ids.every(id => touches.some(touch => touch.id === id))) { rebasePair(touches); return; }
        const [a, b] = pair.ids.map(id => touches.find(touch => touch.id === id));
        const nextDistance = distance(a, b), nextAngle = direction(a, b);
        if (type === 'touchmove' && placement.getState().placed && pair.distance > 1e-6 && nextDistance > 1e-6) {
          const before = placement.getState();
          // Translate by the midpoint delta on the same plane, not to the finger position.
          const dot = (a.x - pair.a.x) * (b.x - pair.b.x) + (a.y - pair.a.y) * (b.y - pair.b.y);
          let moved = false;
          if (dot > 0) {
            const midpointHit = (p, q) => horizontalMatrix(hitTest(
              clamp((p.x + q.x) / (2 * width), 0, 1), clamp((p.y + q.y) / (2 * height), 0, 1)
            ))?.elements;
            const from = midpointHit(pair.a, pair.b), to = midpointHit(a, b);
            const pos = placement.object.position;
            if (from && to && Math.abs(from[13] - pos.y) < .02 && Math.abs(to[13] - pos.y) < .02) {
              moved = placement.move(new Matrix4().makeTranslation(pos.x + to[12] - from[12], pos.y, pos.z + to[14] - from[14]));
            }
          } else {
            placement.setScale(before.scale * nextDistance / pair.distance);
            placement.rotate(angle(nextAngle - pair.angle));
          }
          const after = placement.getState();
          if (moved || after.scale !== before.scale || after.yaw !== before.yaw) changed();
        }
        pair.a = a; pair.b = b; pair.distance = nextDistance; pair.angle = nextAngle;
        return;
      }
      if (touches.length !== 1 || blocked) return;
      const current = touches[0];
      if (type === 'touchstart') { single = { id: current.id, start: current, lastX: current.x, dragged: false }; return; }
      if (!single || single.id !== current.id) return;
      single.dragged ||= distance(single.start, current) >= 8;
      if (single.dragged && placement.getState().placed) {
        if (current.x !== single.lastX) {
          placement.rotate((current.x - single.lastX) * Math.PI * 2 / width);
          single.lastX = current.x;
          changed();
        }
      }
    },
  };
}
