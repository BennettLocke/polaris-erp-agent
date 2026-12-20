export function frameSphere(radius, aspect, verticalDegrees = 40) {
  if (![radius, aspect, verticalDegrees].every(Number.isFinite)
    || radius <= 0 || aspect <= 0 || verticalDegrees <= 0 || verticalDegrees >= 180) {
    throw new Error('Invalid camera bounds');
  }
  const vertical = verticalDegrees * Math.PI / 180;
  const horizontal = 2 * Math.atan(Math.tan(vertical / 2) * aspect);
  const distance = radius * 1.14 / Math.sin(Math.min(vertical, horizontal) / 2);
  return { distance, near: Math.max(radius / 1000, 0.00001), far: distance + radius * 100 };
}

export function modelViewport(width, height, { toolbarBottom = 140, animationTop = height - 170, panel = null } = {}) {
  const sidebar = width > 640 || (width > height && height <= 500);
  const margin = width <= 640 ? 18 : 24;
  const x = Math.min(margin, width / 4);
  const y = Math.min(Math.max(margin, toolbarBottom + 12), height - 32);
  const right = panel && sidebar ? Math.min(width - margin, panel.x - 16) : width - margin;
  const bottom = panel && !sidebar ? Math.min(animationTop - 12, panel.y - 12) : animationTop - 12;
  return { x, y, width: Math.max(1, right - x), height: Math.max(1, Math.min(height, bottom) - y) };
}

export function validateGlb(buffer) {
  if (!(buffer instanceof ArrayBuffer) || buffer.byteLength < 20) throw new Error('请选择有效的 GLB 模型文件。');
  const header = new DataView(buffer);
  if (header.getUint32(0, true) !== 0x46546c67 || header.getUint32(4, true) !== 2) {
    throw new Error('请选择 GLB 2.0 模型文件。');
  }
  if (header.getUint32(8, true) !== buffer.byteLength) throw new Error('模型文件不完整，请重新导出或选择文件。');
  return true;
}
