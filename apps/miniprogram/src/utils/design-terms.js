export const TERMS_VERSION = 'v1';
const common = [
  '请仔细核对文字、标点、二维码、颜色、尺寸及数量，生产以最终定稿图为准；',
  '一经确认定稿即安排生产，因资料核对遗漏导致的误差恕无法免费返工；',
  '本服务仅含定制设计制作，设计源文件暂不外发，感谢理解。',
];
const pouch = [
  '清晰度与套位：过小过细文字/线条易模糊；版面与袋身位置存在 ±3mm 正常偏差；',
  '扫码提示：烫金二维码/小程序码受反光与精度限制，无法保证 100% 可扫；',
  '烫金特性：大面积烫金易现轻微斑点，封口热压处压到烫金可能轻微掉金。',
];

export function designTerms(hasPouch, hasCustomBox = false) {
  const sections = [{ title: '定稿温馨提示', lines: common }];
  if (hasCustomBox) sections.push({ title: '自定义礼盒核对事项', lines: [
    '请核对礼盒长、宽（毫米）及正背面方向，尺寸以标注为准。',
    '如有配套提袋，请一并核对图文、朝向与正背面款式。',
    '平面稿展示印刷内容，纸张纹理、材质与立体效果请结合实物样品确认。',
  ] });
  if (hasPouch) sections.push({ title: '泡袋工艺说明', lines: pouch });
  return sections;
}

export function specTags(items) {
  const tags = [];
  for (const item of items) {
    const size = item.dimensions || item.productPreview?.dimensions;
    const dimensions = Array.isArray(size) && size.length && size.every(n => Number(n) > 0)
      ? size.join(' × ') + ' mm' : typeof size === 'string' ? size.trim() : '';
    const quantity = item.planned_quantity > 0 ? item.planned_quantity + ' ' + (item.planned_unit || '') : '';
    const label = [dimensions, quantity.trim()].filter(Boolean).join('  ·  ');
    const title = item.productPreview?.title || item.title;
    if (label) tags.push(items.length > 1 && title ? title + '  ' + label : label);
  }
  return tags;
}
