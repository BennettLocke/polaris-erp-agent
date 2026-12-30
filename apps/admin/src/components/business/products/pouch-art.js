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

export function printFilm(material, map, base) {
  map.channel = 0;
  map.flipY = false;
  material.map = map;
  material.color.set(base || 0xffffff);
  if (base) {
    // UV ink covers the film only where the artwork has alpha. Opaque ink keeps its own RGB.
    material.onBeforeCompile = shader => {
      shader.fragmentShader = shader.fragmentShader.replace('#include <map_fragment>', `
        vec4 ink = texture2D(map, vMapUv);
        diffuseColor.rgb = mix(diffuseColor.rgb, ink.rgb, ink.a);
      `);
    };
  } else {
    delete material.onBeforeCompile;
  }
  material.vertexColors = false;
  material.needsUpdate = true;
  return material;
}
