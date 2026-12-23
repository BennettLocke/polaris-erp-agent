// A GLTF material can be shared by several meshes, or cloned by GLTFLoader.
export function proofColors(model,parser){
  const originals=new Map(),groups=new Map();
  model.traverse(node=>{
    if(!node.isMesh) return;
    for(const material of [node.material].flat()){
      const index=parser.associations.get(material)?.materials;
      if(!Number.isInteger(index)||!material?.color?.isColor||originals.has(material)) continue;
      originals.set(material,material.color.clone());
      if(!groups.has(index)) groups.set(index,[]);
      groups.get(index).push(material);
    }
  });
  return (palette,choice)=>{
    for(const [material,color] of originals) material.color.copy(color);
    if(!palette || !choice) return false;
    if(!palette.indices.every(i=>groups.has(i))) return false;
    for(const index of palette.indices){
      const hex=choice.overrides?.[index]||choice.hex;
      for(const material of groups.get(index)) material.color.set(hex);
    }
    return true;
  };
}

export function selectedColor(palette,state,previewKey){
  if(!palette) return null;
  const find=key=>palette.colors.find(c=>c.key===key);
  if(previewKey && find(previewKey)) return find(previewKey);
  if(!state) return find(palette.defaultKey);
  if(state.skuKey && find(state.skuKey)) return find(state.skuKey);
  const hex=state.color.toUpperCase();
  const same=palette.colors.filter(c=>c.hex===hex);
  if(!state.skuKey && same.length===1) return same[0];
  return {key:'custom',label:'稿件自定',hex};
}
