const token = (value, fallback) => typeof value === 'string' && /^[a-zA-Z][a-zA-Z0-9_-]{0,63}$/.test(value) ? value : fallback;
const numberCode = value => typeof value === 'number' && Number.isFinite(value) ? value
  : typeof value === 'string' && /^-?\d{1,12}$/.test(value) ? value : undefined;

function safeMessage(value) {
  const text = typeof value === 'string' ? value : String(value?.errMsg || value?.message || '');
  return text.replace(/(?:https?:\/\/|wxfile:\/\/)[^\s"'<>]+/gi, '[resource]')
    .replace(/\b[A-Za-z]:[\\/][^\s"'<>]+/g, '[path]')
    .replace(/\b(?:access_token|token|authorization|cookie|openid|unionid|session_key|secret|password)\s*[:=]\s*[^\s,;]+/gi, '[redacted]')
    .slice(0, 220);
}

export function describeArFailure(detail = {}) {
  const stage = token(detail.stage, 'unknown'), code = token(detail.code, 'AR_UNKNOWN_ERROR');
  const glCall = token(detail.glCall, '');
  const glArguments = typeof detail.glArguments === 'string' && detail.glArguments.length <= 120
    && /^(?:[-+.\deE[\], ]|true|false|null|undefined|object|string|number)*$/.test(detail.glArguments) ? detail.glArguments : '';
  const details = { revision: '20261109.1', stage, code, phase: token(detail.phase, ''),
    ...(glCall ? { glCall, glArguments } : {}),
    ...(detail.vkVersion === 'v1' || detail.vkVersion === 'v2' ? { vkVersion: detail.vkVersion } : {}),
    ...(numberCode(detail.nativeCode) !== undefined ? { nativeCode: numberCode(detail.nativeCode) } : {}),
    ...(numberCode(detail.glError) !== undefined ? { glError: numberCode(detail.glError) } : {}),
    message: safeMessage(detail.message) };
  const title = code === 'AR_PLANE_UNSTABLE' ? '未能稳定识别桌面，可返回 3D 查看尺寸或重试'
    : code === 'AR_MODEL_SIZE_INVALID' ? '模型尺寸异常，可返回查看 3D'
    : code === 'AR_MODEL_CALIBRATION_INVALID' ? '模型尺寸配置异常，可返回查看 3D'
    : /AR_SESSION|AR_CAMERA|AR_UNSUPPORTED/.test(code) || stage === 'tracking' ? '相机初始化失败，请重试'
    : stage === 'asset' || stage === 'resource' ? '模型加载失败，请重试' : 'AR 渲染启动失败，请重试';
  return { title, reference: `${code}${details.nativeCode !== undefined ? ` (${details.nativeCode})` : details.glError !== undefined ? ` (${details.glError})` : ''}`,
    screenDetails: [details.revision, details.vkVersion, details.phase || stage, glCall ? `${glCall}(${glArguments})` : ''].filter(Boolean).join(' / '),
    details };
}
