import type { FlatFace } from "@/types";

const mm = (n:number) => Math.round(n*100)/100;
export function defaults(cm:string[], ...labels:(string | undefined)[]):FlatFace[] {
  const [w,h,d] = cm.map(n=>mm(Number(n)*10));
  if (![w,h].every(n=>n>0 && n<=100000)) return [];
  return [
    {id:"front",name:"主盒正面",width:w,height:h},
    {id:"back",name:"主盒背面",width:w,height:h},
    ...(labels.some(label => label?.includes("小盒"))
      ? [{id:"inner1",name:"小盒正面",width:64,height:150}] : []),
    {id:"bagFront",name:"提袋正面",width:mm(w+15),height:mm(h+30)},
    {id:"bagBack",name:"提袋背面",width:mm(w+15),height:mm(h+30)},
    ...(d>0 ? [{id:"bagSide",name:"提袋侧面",width:mm(d+10),height:mm(h+30)}] : []),
  ];
}

export function calibration(faces:FlatFace[], measured:Record<string,number[]>) {
  return faces.map(face=>{
    const board = measured[face.id];
    if (!board || !board.every(n=>Number.isFinite(n)&&n>=4&&n<=100000)) return face;
    const [width,height] = board.map(mm);
    return Math.max(Math.abs(face.width-width),Math.abs(face.height-height)) > 1
      ? {...face,width,height} : face;
  });
}
