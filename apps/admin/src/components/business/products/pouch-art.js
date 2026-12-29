// Use the GLB material association before cloning it. UV0 is authored per panel.
export function pouchMaps(regions, textures, shared) {
  const maps = new Map();
  for (const area of regions) {
    const id = area.id ?? area.regionKey;
    const face = (id === 'right' && shared ? 'left' : id).toLowerCase();
    if (textures[face]) maps.set(area.materialIndex, textures[face]);
  }
  return maps;
}

export function printFilm(material, map) {
  map.channel = 0;
  map.flipY = false;
  material.map = map;
  material.color.set(0xffffff);
  material.vertexColors = false;
  material.needsUpdate = true;
  return material;
}
