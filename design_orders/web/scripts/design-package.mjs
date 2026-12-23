import {createHash} from 'node:crypto';
import {parseGeometry} from './proof-models.mjs';
import {createBoxAnimation} from '../src/box-animation.js';
import {proofFaces} from '../src/proof-material.js';

export const digest=data=>createHash('sha256').update(data).digest('hex');
export async function standardLayout(bytes,model,state){
  const separate=model.site?.mode==='shared'&&state.mode==='individual'&&model.regions.length>2;
  if(model.original!==digest(bytes)||model.id!==state.model||(!separate && state.mode!==model.site?.mode)||
     !['shared','individual'].includes(state.mode))throw Error('请检查网站模型及标准画板版本');
  const {scene,animations,parser}=await parseGeometry(bytes);
  const motion=createBoxAnimation(scene,animations);
  try{
    const faces=proofFaces(scene,true),surfaces=[],placements=[],faceToBoard={};
    for(const {key:id,board,outline,holes=[]} of model.regions){
      const f=faces[id], binding=parser.associations.get(f?.part);
      if(!f || String(f.region.board)!==String(board)||!Number.isInteger(binding?.nodes)||
        !Number.isInteger(binding.meshes)||!Number.isInteger(binding.primitives)) throw Error('盒面定位不完整: '+id);
      const sheet=state.mode==='shared'&&id.startsWith('inner')?'inner1':id;
      if(!state.sides.includes(sheet))throw Error('缺少画板: '+sheet);
      faceToBoard[id]=sheet;
      surfaces.push({id,board,outline,holes,binding:{node:binding.nodes,mesh:binding.meshes,
        primitive:binding.primitives,nodeName:f.part.name,space:'mesh-local',units:'m',
        center:f.center.toArray(),right:f.x.toArray(),up:f.y.toArray(),normal:f.z.toArray()}});
      placements.push({face:id,sheet,matrix:[1,0,0,1,0,0]});
    }
    const sheets=[...new Set(Object.values(faceToBoard))].map(id=>({id,size:surfaces.find(s=>s.id===id).board}));
    return {faceToBoard,layout:{version:2,surfaces,sheets,placements},durationSec:motion?.getState().duration??0};
  }finally{motion?.dispose();}
}
