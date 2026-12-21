// Run inside the studio browser. Keep all plate math on the same path as makePlate.
import {composeMultiply,reliefTexture} from '../src/proof-material.js';

function toBase64(bytes) {
  const blocks=[];
  for(let p=0;p<bytes.length;p+=16384) blocks.push(String.fromCharCode(...bytes.subarray(p,p+16384)));
  return btoa(blocks.join(''));
}

// No lighting or specular effects in the flat image. The paper and visible ink
// are blended in linear space, the ink multiplier in sRGB (same as the shader).
const linear=c=>c<=.04045?c/12.92:((c+.055)/1.055)**2.4;
const srgb=c=>c<=.0031308?12.92*c:1.055*c**(1/2.4)-.055;
const lut=Array.from({length:256},(_,i)=>linear(i/255));

export async function mobilePlate({region,side,state,hex}){
  async function load(pass){
    const img=new Image();
    img.src='/__proof/'+state.rev+'/'+side+'-'+pass+'.png';
    await img.decode();
    return img;
  }
  const [art,grain,uv]=await Promise.all(['art','grain','uv'].map(load));
  const {width:w,height:h}=art;
  if([grain,uv].some(p=>p.width!==w||p.height!==h))throw Error('分版尺寸不一致');
  const mult=await composeMultiply(art,state.auto,load);
  const factors=mult?.getContext('2d').getImageData(0,0,w,h).data;
  const plate=reliefTexture(grain,uv,region,state.grain/100);
  const mask=plate.image.data;
  plate.dispose();
  const canvas=document.createElement('canvas');
  canvas.width=w; canvas.height=h;
  const ctx=canvas.getContext('2d',{colorSpace:'srgb'});
  ctx.drawImage(art,0,0);
  const flat=ctx.getImageData(0,0,w,h).data;
  const paper=hex.slice(1).match(/../g).map(x=>lut[parseInt(x,16)]);
  let tinted=false,printed=false;
  for(let i=0;i<mask.length;i+=4){
    const a=mask[i+3]/255;
    if(!a) {
      mask.fill(0,i,i+3);
      if(factors) factors.fill(255,i,i+3);
    }
    const dark=1-(state.auto?.length ? .78 : 0)*(mask[i]/255)*a;
    const alpha=flat[i+3]/255*a;
    if(alpha || mask[i] || mask[i+1] || mask[i+2])printed=true;
    for(let j=0;j<3;j++){
      const factor=factors?factors[i+j]/255:1;
      if(factor<1)tinted=true;
      const base=paper[j]*dark;
      const color=factor===1?base:linear(srgb(base)*(1-a+a*factor));
      flat[i+j]=Math.round(255*srgb(color*(1-alpha)+lut[flat[i+j]]*alpha));
    }
    flat[i+3]=255;
  }
  // Encode raw mask bytes outside Canvas: alpha premultiplication corrupts
  // independent data channels at antialiased contour edges.
  return {width:w,height:h,blank:!printed&&!tinted,mask:toBase64(mask),flat:toBase64(flat),multiply:tinted?toBase64(factors):null};
}
