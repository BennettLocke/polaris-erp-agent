export function caseLayout(name) {
  const pouch = name === '泡袋案例';
  const compact = pouch || name === '小盒子案例';
  return {
    count: compact ? 3 : 2,
    padding: 12,
    gap: compact ? 10 : 12,
    rowGap: compact ? 12 : 14,
    radius: pouch ? 8 : 0,
  };
}

export function caseColumns(items, width, layout = caseLayout()) {
  const { count, padding, gap, rowGap } = layout;
  const columns = Array.from({ length: count }, () => []);
  const heights = Array(count).fill(0);
  const tileWidth = (width - 2 * padding - gap * (count - 1)) / count;
  for (const item of items) {
    const side = heights.indexOf(Math.min(...heights));
    const ratio = item.width > 0 && item.height > 0 ? item.height / item.width : 1;
    const pixels = Math.max(1, Math.round(tileWidth * ratio));
    columns[side].push({ ...item, pixels, top: heights[side] });
    heights[side] += pixels + rowGap;
  }
  return columns;
}

// The columns have independent heights. Pick the next two tiles in each column.
export function caseWindow(columns, top, bottom) {
  const visible = [], ahead = [];
  for (const column of columns) {
    let remaining = 2;
    for (const tile of column) {
      if (tile.top + tile.pixels <= top) continue;
      if (tile.top < bottom) visible.push(tile);
      else if (remaining-- > 0) ahead.push(tile);
      else break;
    }
  }
  const byTop = (a, b) => a.top - b.top;
  return [...visible.sort(byTop), ...ahead.sort(byTop)].map(tile => tile.thumbnail_url);
}

export function caseGroups(rows) {
  const parents = new Map();
  for (const row of rows) {
    const id = row.parent_id || row.id;
    if (!parents.has(id)) parents.set(id, {
      id, name: row.parent_name || row.name, children: [{ id: 0, name: '全部' }],
    });
    if (row.parent_id) parents.get(id).children.push({
      id: row.id, name: row.label || row.name.split(' / ').pop(),
    });
  }
  return [...parents.values()];
}

export function boundPhoto(width, height, item, scale, x, y) {
  const fit = Math.min(width / item.width, height / item.height);
  const clip = (value, limit) => Math.sign(value) * Math.min(Math.abs(value), Math.max(0, limit));
  return {
    scale,
    x: clip(x, (item.width * fit * scale - width) / 2),
    y: clip(y, (item.height * fit * scale - height) / 2),
  };
}
