import { BAG_ALLOWANCE, bagDimensions } from './paper-bag.js';
import { STRAP } from './bag-handles.js';

const valid = (x,min,max) => Number.isFinite(x) && x>=min && x<=max;
const ink = s=>typeof s==='string' && /^#[0-9a-f]{6}$/i.test(s);
export function bagTemplate(box, saved) {
  const dimensions=bagDimensions(box);
  const [x,y]=[dimensions.width,dimensions.height].map(dim=>Math.min(50,Math.max(0,(dim-1)/2)));
  const defaults={version:1,extra:BAG_ALLOWANCE,strap:STRAP,
    dimensions,finish:{mode:'cover',roughness:.79,metalness:0},margins:[y,x,y,x]};
  const spec=saved??defaults;
  const {version,dimensions:d,strap,extra,finish,margins,body}=spec;
  if(version!==1||!d||!extra||!strap||!finish||
      !['width','height','depth'].every(k=>valid(extra[k],2,k==='height'?100:60)&&
        valid(d[k],extra[k]+1,1000) && Math.abs(bagDimensions(box,extra)[k]-d[k])<.11)||
      !Array.isArray(margins)||margins.length!==4||!margins.every(n=>valid(n,0,1000))||
      +(d.width-margins[1]-margins[3]).toFixed(8)<1||+(d.height-margins[0]-margins[2]).toFixed(8)<1||
      !['cover','color','custom'].includes(finish.mode)||!valid(finish.roughness,0,1)||!valid(finish.metalness,0,1)||
      (finish.mode==='custom'&&!ink(body))||!['inside','cord'].includes(strap.type)||
      !valid(strap.width,12,45)||!valid(strap.length,240,720)||!ink(strap.color)||!ink(strap.metal))
    throw Error('请检查网站提袋尺寸、材质与留白');
  return spec;
}

// Separate physical faces from design sheets. The same unmirrored sheet can drive both.
export function bagLayout(spec,mode) {
  if(!['shared','individual'].includes(mode)) throw Error('无效提袋模式');
  const {width:w,height:h}=spec.dimensions;
  const [t,r,b,l]=spec.margins;
  const board=[w,h],outline=[[l,t],[w-r,t],[w-r,h-b],[l,h-b]];
  const size=[+(w-l-r).toFixed(2),+(h-t-b).toFixed(2)];
  const ids=['bagFront','bagBack'];
  const sheets=ids.slice(0,mode==='shared'?1:2).map(id=>({id,size:board}));
  const placements=ids.map((face,i)=>({face,sheet:(sheets[i]||sheets[0]).id,matrix:[1,0,0,1,0,0]}));
  return {...spec,mode,board,size,outline,sheets,placements};
}
