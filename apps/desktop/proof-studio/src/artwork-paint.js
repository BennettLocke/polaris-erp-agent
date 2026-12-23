import { CanvasTexture, Mesh, MeshStandardMaterial, PlaneGeometry, SRGBColorSpace } from 'three';

const fonts = {
  kai:'KaiTi, STKaiti, "Kaiti SC", serif',
  song:'SimSun, "Songti SC", serif',
  hei:'SimHei, "Heiti SC", sans-serif',
  ya:'"Microsoft YaHei", "PingFang SC", sans-serif',
};

function canvas(width,height) {
  const el = document.createElement('canvas');
  el.width = Math.max(1,Math.round(width));
  el.height = Math.max(1,Math.round(height));
  return el;
}

export async function rasterPNG(file) {
  if (file.type !== 'image/png' || file.size>12*1024*1024) throw Error('请选择 12 MB 以内的 PNG');
  const header = new DataView(await file.slice(0,24).arrayBuffer());
  if (header.byteLength<24 || header.getUint32(0)!==0x89504e47 ||
      header.getUint32(16)*header.getUint32(20)>32e6) throw Error('PNG 无效或超过 3200 万像素');
  const image = await createImageBitmap(file);
  try {
    const scale = Math.min(1,1536/Math.max(image.width,image.height));
    const el = canvas(image.width*scale,image.height*scale);
    const ctx = el.getContext('2d');
    ctx.drawImage(image,0,0,el.width,el.height);
    const data = ctx.getImageData(0,0,el.width,el.height).data;
    let hasInk = false, transparent = false;
    for(let i=3;i<data.length;i+=4){
      if (data[i]>8) hasInk = true;
      if (data[i]<245) transparent = true;
    }
    if (!hasInk) throw Error('PNG 是全透明的');
    return {png:el.toDataURL(),transparent};
  } finally { image.close(); }
}

function title(ctx,text,x,y,size,maxWidth,face,spacing) {
  ctx.font = 'bold '+size+'px '+face;
  const chars = Array.from(text);
  const width = chars.reduce((sum,ch)=>sum+ctx.measureText(ch).width+spacing,0)-spacing;
  ctx.save();
  ctx.translate(x,y);
  ctx.scale(Math.min(1,maxWidth/Math.max(1,width)),1);
  ctx.translate(-width/2,0);
  for(const ch of chars){
    ctx.fillText(ch,0,0);
    ctx.translate(ctx.measureText(ch).width+spacing,0);
  }
  ctx.restore();
}

// Single-color plate: all strokes use the same mask in both ink and foil modes.
function teaLabel(ctx,layer) {
  ctx.strokeStyle = '#fff';
  ctx.lineWidth = 6;
  ctx.lineCap = 'round';
  for (let k=0;k<3;k++) {
    ctx.beginPath();
    ctx.moveTo(295+k*54,222+k*15);
    ctx.bezierCurveTo(410,217+k*15,449,39+k*47,552+k*14,139+k*30);
    ctx.bezierCurveTo(610,193+k*37,666,89+k*52,734,138+k*50);
    ctx.quadraticCurveTo(812,208+k*34,905-k*54,222+k*15);
    ctx.stroke();
  }
  ctx.beginPath();
  ctx.arc(626,82,31,0,2*Math.PI);
  ctx.fill();
  title(ctx,layer.text,600,525,410,1150,fonts[layer.font],50);
  if (layer.subtitle) {
    title(ctx,layer.subtitle,600,844,76,660,fonts.song,28);
    ctx.fillRect(130,840,132,4);
    ctx.fillRect(938,840,132,4);
  }
}

function textPlate(layer) {
  let width = 1200, height = 960;
  const vertical = layer.layout==='vertical';
  if (layer.layout!=='tea') {
    const ctx = canvas(1,1).getContext('2d');
    ctx.font = 'bold 240px '+fonts[layer.font];
    const length = Math.max(100,vertical ? Array.from(layer.text).length*250 : ctx.measureText(layer.text).width);
    width = vertical ? 288 : length+48;
    height = vertical ? length+48 : 306;
  }
  const scale = Math.min(3,1536/Math.max(width,height));
  const el = canvas(width*scale,height*scale);
  const ctx = el.getContext('2d');
  ctx.scale(scale,scale);
  ctx.textBaseline = 'middle';
  ctx.fillStyle = '#fff';
  if (layer.layout==='tea') teaLabel(ctx,layer);
  else if (vertical) Array.from(layer.text).forEach((ch,i)=>title(ctx,ch,width/2,150+i*250,240,260,fonts[layer.font],0));
  else title(ctx,layer.text,width/2,height/2,240,width-32,fonts[layer.font],0);
  return el;
}

function testPlate(pattern,face) {
  const w = 1536, h = Math.round(w*face.height/face.width);
  const el = canvas(w,h);
  const ctx = el.getContext('2d');
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0,0,w,h);
  if (pattern==='solid') return el;
  ctx.fillStyle = '#076968';
  ctx.fillRect(0,0,w,h);
  ctx.strokeStyle = '#83dbd0';
  ctx.lineWidth = 3;
  ctx.beginPath();
  const rows = Math.max(2,2*Math.round(5*h/w));
  for(let i=1;i<10;i++) {ctx.moveTo(w*i/10,0);ctx.lineTo(w*i/10,h);}
  for(let j=1;j<rows;j++) {ctx.moveTo(0,h*j/rows);ctx.lineTo(w,h*j/rows);}
  ctx.stroke();
  ctx.lineWidth = 18;
  ctx.strokeStyle = '#fff';
  ctx.strokeRect(9,9,w-18,h-18);
  const side = Math.round(Math.min(h*.28,128));
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.font = 'bold '+Math.round(side*.62)+'px Arial';
  for (const [label,x,y] of [['1',0,0],['2',w-side,0],['3',w-side,h-side],['4',0,h-side]]) {
    ctx.fillStyle = '#ffe068';
    ctx.fillRect(x,y,side,side);
    ctx.fillStyle = '#062e33';
    ctx.fillText(label,x+side/2,y+side/2);
  }
  return el;
}

export function createPrint() {
  const material = new MeshStandardMaterial({
    transparent:true, depthWrite:false, polygonOffset:true, polygonOffsetFactor:-1, polygonOffsetUnits:-4,
  });
  return new Mesh(new PlaneGeometry(),material);
}

export function updatePrint(mesh,layer,image,anisotropy,face) {
  const material = mesh.material;
  const foil = layer.finish!=='ink';
  const key = layer.pattern ? layer.pattern+face.id : layer.png ? (foil?'foil':'ink') :
    JSON.stringify([layer.text,layer.font,layer.layout,layer.subtitle]);
  if (key!==mesh.userData.plate) {
    let source;
    if (layer.pattern) source = testPlate(layer.pattern,face);
    else if (layer.png) {
      source = canvas(image.naturalWidth,image.naturalHeight);
      const ctx = source.getContext('2d');
      ctx.drawImage(image,0,0);
      if (foil) {
        ctx.globalCompositeOperation = 'source-in';
        ctx.fillStyle = '#fff';
        ctx.fillRect(0,0,source.width,source.height);
      }
    } else source = textPlate(layer);
    const map = new CanvasTexture(source);
    map.colorSpace = SRGBColorSpace;
    map.anisotropy = anisotropy;
    material.map?.dispose();
    material.map = map;
    material.needsUpdate = true;
    mesh.userData.aspect = layer.pattern ? face.width/face.height : source.width/source.height;
    mesh.userData.plate = key;
  }
  material.color.set(foil ? (layer.finish==='gold' ? '#ffc453' : '#e2ebf5') : layer.png ? '#ffffff' : layer.ink);
  material.metalness = foil ? .96 : 0;
  material.roughness = foil ? .6-layer.gloss*.005 : .82;
}

export function removePrint(mesh) {
  mesh.removeFromParent();
  mesh.material.map?.dispose();
  mesh.material.normalMap?.dispose();
  mesh.material.dispose();
  mesh.geometry.dispose();
}
