import { describeArFailure } from './model-ar-errors.js';

const read = (api, method) => { try { return api?.[method]?.() || {}; } catch (_) { return {}; } };
const label = value => typeof value === 'string' ? value.replace(/[\r\n\t]/g, ' ').slice(0, 96) : '';
const capability = (api, version) => {
  if (typeof api?.isVKSupport !== 'function') return 'missing';
  try {
    const value = api.isVKSupport(version);
    return value === true ? 'supported' : value === false ? 'unsupported' : 'unknown';
  } catch (_) { return 'error'; }
};

export function inspectArDevice(api) {
  const legacy = typeof api?.getDeviceInfo !== 'function' || typeof api?.getAppBaseInfo !== 'function'
    ? read(api, 'getSystemInfoSync') : {};
  let device = read(api, 'getDeviceInfo'), app = read(api, 'getAppBaseInfo');
  if (!device.model || !app.SDKVersion) {
    const fallback = read(api, 'getSystemInfoSync');
    device = { ...fallback, ...device }; app = { ...fallback, ...app };
  }
  return {
    revision: '20261112.1', brand: label(device.brand || legacy.brand), model: label(device.model || legacy.model),
    system: label(device.system || legacy.system), platform: label(device.platform || legacy.platform),
    version: label(app.version || legacy.version), SDKVersion: label(app.SDKVersion || legacy.SDKVersion),
    v1: capability(api, 'v1'), v2: capability(api, 'v2'), sessionApi: typeof api?.createVKSession === 'function',
  };
}

export function supportsForcedArProbe(api) {
  if (typeof api?.createVKSession !== 'function' || typeof api?.isVKSupport !== 'function') return false;
  return forceSupported(read(api, 'getAppBaseInfo').SDKVersion || read(api, 'getSystemInfoSync').SDKVersion);
}

export function canRunArProbe(report, force = false) {
  if (!report?.sessionApi || report.v2 === 'missing') return false;
  if (!force) return report.v2 === 'supported';
  return forceSupported(report.SDKVersion);
}

function forceSupported(version) {
  if (typeof version !== 'string' || !/^\d+\.\d+\.\d+$/.test(version)) return false;
  const [major, minor, patch] = version.split('.').map(Number);
  return major > 3 || major === 3 && (minor > 6 || minor === 6 && patch >= 5);
}

export function arCapabilityLabel(value) {
  return { supported: '支持', unsupported: '未报告支持', missing: '接口不可用', error: '检测出错', unknown: '返回值异常' }[value] || '未检测';
}

export function buildArDiagnosticReport(device = {}, result = {}, error = null) {
  const environment = {};
  for (const key of ['revision', 'brand', 'model', 'system', 'platform', 'version', 'SDKVersion', 'v1', 'v2']) environment[key] = label(device[key]);
  environment.sessionApi = device.sessionApi === true;
  const test = { forced: result.forced === true, requestedVersion: 'v2',
    actualVersion: ['v1', 'v2'].includes(result.actualVersion) ? result.actualVersion : 'unknown',
    phase: /^[a-z][a-z-]{0,40}$/.test(result.phase) ? result.phase : 'not-run',
    cameraDisplayed: result.cameraDisplayed === true, currentCamera: result.currentCamera === true,
    matricesValid: result.matricesValid === true, planeSeen: result.planeSeen === true,
    frames: Number.isSafeInteger(result.frames) && result.frames >= 0 ? result.frames : 0 };
  for (const key of ['width', 'height']) if (Number.isSafeInteger(result[key]) && result[key] > 0 && result[key] <= 16384) test[key] = result[key];
  const report = { environment, test };
  if (error) {
    const { revision, ...details } = describeArFailure(error).details;
    report.error = details;
  }
  return report;
}
