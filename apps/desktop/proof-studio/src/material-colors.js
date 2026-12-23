export const MATERIAL_PALETTE = Object.freeze([
  { name: '正红', color: '#b61528' }, { name: '橙色', color: '#ec7326' },
  { name: '金黄', color: '#d5a536' }, { name: '米白', color: '#eee9dd' },
  { name: '棕色', color: '#704c38' }, { name: '蓝色', color: '#2b67c8' },
  { name: '墨绿', color: '#235d4c' }, { name: '黑色', color: '#202326' },
]);

export function createMaterialColors(root) {
  const materials = new Map();
  root.traverse((node) => {
    if (!node.isMesh) return;
    for (const material of new Set([node.material].flat().filter(Boolean))) {
      if (!material.color?.isColor) continue;
      if (!materials.has(material)) materials.set(material, { id: material.uuid, material,
        original: material.color.clone(), meshCount: 0 });
      materials.get(material).meshCount++;
    }
  });
  const entries = [...materials.values()];
  const names = entries.map((entry, index) => entry.material.name?.trim() || `材质 ${index + 1}`);
  entries.forEach((entry, index) => {
    const name = names[index];
    entry.name = names.filter((other) => other === name).length > 1 ? `${name} (${index + 1})` : name;
  });
  const targets = (id) => id === 'all' ? entries : entries.filter((entry) => entry.id === id);
  return {
    list: () => entries.map(({ id, name, material, original, meshCount }) => ({ id, name, meshCount,
      color: `#${material.color.getHexString()}`, originalColor: `#${original.getHexString()}`,
      hasColorMap: Boolean(material.map), modified: !material.color.equals(original) })),
    set(id, color) {
      if (typeof color !== 'string' || !/^#[\da-f]{6}$/i.test(color)) return false;
      const selected = targets(id);
      selected.forEach(({ material }) => material.color.set(color));
      return selected.length > 0;
    },
    reset(id) {
      const selected = targets(id);
      selected.forEach(({ material, original }) => material.color.copy(original));
      return selected.length > 0;
    },
  };
}
