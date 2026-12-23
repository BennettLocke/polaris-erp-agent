import {Box3, Sphere, Vector3, BufferGeometry, LineLoop, LineBasicMaterial} from 'three';
import {createPaperBag} from './paper-bag.js';
import {bagTemplate} from './proof-bag-template.js';
import {makePlate,proofGeometry} from './proof-material.js';

// A bag panel is authored in millimetres. The lid shader displaces in metres.
export function bagFace(part,{dimensions,board,size,outline}){
  return {part,center:new Vector3(),x:new Vector3(1,0,0),y:new Vector3(0,1,0),z:new Vector3(0,0,1),
    width:dimensions.width/1000,height:dimensions.height/1000,region:{board,size,outline}};
}

export function bindBagPlate(face,material){
  const part=face.part,original=part.geometry;
  const metres=original.clone().scale(.001,.001,.001);
  try{
    part.geometry=metres;
    part.geometry=proofGeometry(face);
  }catch(e){part.geometry=original;throw e;}
  finally{metres.dispose();}
  part.scale.setScalar(1000);
  part.material=material;
}

export function proofBag(context, spec, sheets, state) {
  const {closed,model,scene,cameraRig,bounds,disposeModel}=context;
  const {dimensions:d,extra,finish,strap,placements,outline}=bagTemplate(closed.size,spec);
  const bag=createPaperBag(d,extra,{source:closed,finish,strap});
  const {group,paper}=bag;
  const panels=[];
  const borderMaterial=new LineBasicMaterial({color:0x00e8f5,toneMapped:false});
  function dispose(){
    group.removeFromParent();
    for(const {part,plate,original,border} of panels){
      plate.dispose();
      border.removeFromParent();
      border.geometry.dispose();
      part.material=paper;
      part.geometry.dispose();
      part.geometry=original;
    }
    borderMaterial.dispose();
    disposeModel(group,bag.borrowed);
  }
  try {
    for(const {face:id,sheet} of placements){
      const part=group.getObjectByName(id==='bagFront'?'正面设计区域':'背面设计区域');
      const original=part.geometry;
      const face=bagFace(part,spec);
      const reuse=panels.find(p=>p.sheet===sheet)?.plate.textures;
      const plate=makePlate(face,paper,sheets.get(sheet),state,reuse);
      const border=new LineLoop(new BufferGeometry().setFromPoints(outline.map(([x,y])=>
        new Vector3((x-d.width/2)/1000,(d.height/2-y)/1000,.0001))),borderMaterial);
      panels.push({sheet,part,plate,original,border});
      bindBagPlate(face,plate.material);
      part.add(border);
    }
  }catch(error){dispose();throw error;}
  group.visible=false;
  scene.add(group);
  function paint(hex){
    bag.color(finish.mode==='custom'?spec.body:closed.cover?.color??hex,strap.color,strap.metal);
    for(const p of panels)p.plate.material.color.copy(paper.color);
  }
  function display(mode){
    const solo=mode!=='both',back=mode==='bagBack';
    model.position.set(0,0,0);
    model.rotation.set(0,0,0);
    model.visible=!solo;
    group.visible=true;
    const scale=model.scale.x/1000;
    group.scale.setScalar(scale);
    group.rotation.y=solo?0:Math.PI/10;
    const span=d.width*Math.cos(group.rotation.y)+d.depth*Math.sin(group.rotation.y);
    group.position.set(solo?0:bounds.max.x+(span/2+closed.size.length*.16)*scale,
      bounds.min.y,solo?0:bounds.max.z*.78);
    const parts=[new Box3().setFromObject(group,true)];
    if(!solo)parts.push(bounds.clone());
    const total=parts.reduce((box,p)=>box.union(p),new Box3());
    const offset=total.getCenter(new Vector3()).negate();
    model.position.copy(offset);group.position.add(offset);
    total.translate(offset);
    parts.forEach(p=>p.translate(offset));
    const view={front:back?0:180,yaw:solo?-15:-19,pitch:solo?10:22,zoom:1,offset:[0,0,0]};
    cameraRig.setView(view,total.getBoundingSphere(new Sphere()).radius,total,parts);
    context.setGround(total);
  }
  return {dispose,paint,display,group,plates:panels.map(p=>p.plate),
    showOutline(value){for(const p of panels)p.border.visible=value;}};
}
