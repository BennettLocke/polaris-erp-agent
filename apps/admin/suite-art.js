// Guide planes still carry the artwork. Never display their construction lines.
export function hideGuide(node) {
  if (node.isLine || node.isPoints || (node.isMesh && /设计区.*框|安全区|出血线|guide[_ -]?(frame|outline)|wireframe/i.test(node.name))) {
    node.visible = false;
    return true;
  }
  return false;
}

export function solid(material) {
  if (!material.wireframe) return material;
  const copy = material.clone();
  copy.wireframe = false;
  return copy;
}
