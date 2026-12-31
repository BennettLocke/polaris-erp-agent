import polygon from "polygon-clipping";
import type {Region} from "./proof-geometry/proof-material.js";

export type Point=[number,number];
export type Box=[number,number,number,number];
export type Binding={auto:string}|{mesh:number;triangle:number;turn:number};
export type Face=Region & {key:string;binding:Binding;label:string;pose:"open"|"closed"|number;sourceKey:string;contract?:Surface};
export type Mapping={label:string;binding:Binding;pose:Face["pose"]};
export type Cut={kind:"auto"|"rect"|"round"|"polygon";box:Box;radius:number;points:Point[];holes:Box[];holeRings?:Point[][]};
export type Mask={outline:Point[];holes:Point[][]};
export type Surface=Mask & {id:string;cut:Cut;target?:Mapping;regionKey?:string;label?:string;pose?:Face["pose"];
  group?:"exterior"|"interior"|"insert"|"pouch";order?:number;enabled?:boolean;required?:boolean;defaultEnabled?:boolean};
export type Sheet={id:string;size:number[]};
export type Placement={face:string;sheet:string;matrix:number[]};
export type Layout={version:2|3;surfaces:Surface[];sheets:Sheet[];placements:Placement[]};
export type Settings={migration?:{reviews:{regionKey:string;reason:string}[]};assetId:number;sha256:string;spuId:number;enabled:boolean;revision:number;
  bag?:import("./carry-bag/paper-bag.js").BagTemplate;
  mode:"shared"|"individual"|"mapped";margins:number[];boards:number[][];visible?:boolean;layout?:Layout};
export type Pattern="off"|"solid"|"checker"|"grid"|"edge"|"text";
export const faceLabel=(key:string)=>key==="front"?"正面":key==="back"?"背面":"小盒 "+key.slice(5);
export const round=(x:number)=>Math.round(x*1000)/1000;
export function bounds(points:number[][]):Box{
  const x=points.map(p=>p[0]),y=points.map(p=>p[1]);
  return [Math.min(...x),Math.min(...y),round(Math.max(...x)-Math.min(...x)),round(Math.max(...y)-Math.min(...y))];
}
export function rectangle([x,y,w,h]:Box,radius=0):Point[]{
  const r=Math.min(radius,w/2,h/2);
  if(!r)return [[x,y],[x+w,y],[x+w,y+h],[x,y+h]].map(p=>p.map(round) as Point);
  const out:Point[]=[];
  [[x+w-r,y+r],[x+w-r,y+h-r],[x+r,y+h-r],[x+r,y+r]].forEach(([cx,cy],i)=>{
    for(let j=0;j<=12;j++){
      const a=(i-1+j/12)*Math.PI/2;
      out.push([round(cx+Math.cos(a)*r),round(cy+Math.sin(a)*r)]);
    }
  });
  return out;
}
export function defaultCut(face:Face,margins?:number[]):Cut{
  const [t,r,b,l]=margins||[0,0,0,0];
  const box:Box=margins?.some(Number)?[l,t,round(face.board[0]-l-r),round(face.board[1]-t-b)]:bounds(face.outline);
  return {kind:margins?.some(Number)?"rect":"auto",box,radius:4,points:[],holes:[]};
}
export function initialCut(face:Face,settings:Settings,index:number):Cut{
  const saved=settings.layout?.surfaces.find(r=>r.id===face.key)?.cut;
  if(saved)return saved;
  // Legacy boards can intentionally have zero margins. Only their front used margins.
  if(settings.layout||settings.boards.length||settings.margins.some(Number))
    return defaultCut(face,index===0?settings.margins:undefined);
  return boxCut(face);
}
export function faceInset(key:string){
  if(["bag","bagFront","bagBack"].includes(key))return 50;
  return key.startsWith("inner")?1.5:2;
}
export function designMargins(width:number,height:number,inset:1.5|2|50){
  const [x,y]=[width,height].map(dim=>round(Math.min(inset,Math.max(0,(dim-1)/2))));
  return [y,x,y,x];
}
export function boxCut(face:Face):Cut{
  const inset=defaultCut(face,designMargins(face.board[0],face.board[1],faceInset(face.key)));
  // An irregular outline can split into disconnected pieces when inset.
  try{clip(face,inset);return inset;}catch{return defaultCut(face);}
}
export function resized(cut:Cut,box:Box):Cut{
  const [a,b,w,h]=cut.box;
  const transform=([x,y]:number[]):Point=>[round(box[0]+(x-a)*box[2]/w),round(box[1]+(y-b)*box[3]/h)];
  return {...cut,kind:cut.kind==="auto"?"rect":cut.kind,box:box.map(round) as Box,
    points:cut.points.map(transform),holes:cut.holes.map(r=>bounds(rectangle(r).map(transform)))};
}
export function validBox([x,y,w,h]:Box,[width,height]:number[]){
  return [x,y,w,h].every(Number.isFinite)&&w>=1&&h>=1&&x>=0&&y>=0&&x+w<=width+.0001&&y+h<=height+.0001;
}
export function clip(face:Face,cut:Cut):Mask{
  if(face.contract && JSON.stringify(cut)===JSON.stringify(face.contract.cut))
    return {outline:face.contract.outline,holes:face.contract.holes};
  if(!validBox(cut.box,face.board)||cut.holes.some(h=>!validBox(h,face.board)))throw Error("范围不能越过画板，宽高至少 1 mm");
  const safe=face.outline as Point[];
  const target=cut.kind==="polygon"?cut.points:rectangle(cut.box,cut.kind==="round"?cut.radius:0);
  if(target.length<3||target.length>256)throw Error("多边形需要 3 至 256 个点");
  const clipped=cut.kind==="auto"?[[safe]]:polygon.intersection([safe],[target]);
  if(clipped.length!==1||clipped[0].length!==1)throw Error("边界须在盒面上形成一个连续区域");
  const exclusions=cut.holeRings??cut.holes.map(h=>rectangle(h));
  const result=exclusions.length?polygon.difference(clipped,...exclusions.map(h=>[h])):clipped;
  if(result.length!==1||result[0].length!==1+exclusions.length)throw Error("排除区须在有效轮廓内，不能相交或接触边缘");
  const rings=result[0].map(ring=>{
    const pts=ring.map(([x,y])=>[round(x),round(y)] as Point);
    return pts.filter((p,i)=>String(p)!==String(pts[(i+1)%pts.length]));
  });
  if(rings.some(r=>r.length<3)||bounds(rings[0]).slice(2).some(x=>x<1))throw Error("可设计区域过小");
  return {outline:rings[0],holes:rings.slice(1)};
}
export function layout(faces:Face[],cuts:Cut[],mode:Settings["mode"],links:string[]=[]):Layout{
  if(mode==="mapped"){
    const v4=faces.every(f=>!!f.contract);
    const limit=v4?64:24;
    if(!faces.length||faces.length>limit)throw Error("请保留 1 至 "+limit+" 个设计面");
    const labels=new Set<string>();
    const surfaces=faces.map(({key:id,binding,label,pose},i)=>{
      label=label.trim();
      if(!label||labels.has(label)||/[|\\/\x00-\x1f]/.test(label)||label.length>24)
        throw Error("设计面名称请保持唯一，最多 24 个字，不能含斜线或竖线");
      labels.add(label);
      const contract=faces[i].contract;
      const mask=clip(faces[i],cuts[i]);
      const cut=cuts[i].holeRings?{...cuts[i],holeRings:mask.holes}:cuts[i];
      return {...(contract?{...contract,label,pose}:{}),id,cut,target:{binding,label,pose},...mask};
    });
    const sheets:Sheet[]=[], placements:Placement[]=[];
    for(const [i,f] of faces.entries()){
      const sheet=links[i],j=faces.findIndex(v=>v.key===sheet);
      if(j<0||j>i||links[j]!==sheet)throw Error("请重新选择画板");
      if(j===i)sheets.push({id:sheet,size:f.board});
      else if(!matchesSheet(f,surfaces[i],faces[j],surfaces[j]))throw Error("共用画板的尺寸、边界和排除区必须一致");
      placements.push({face:f.key,sheet,matrix:[1,0,0,1,0,0]});
    }
    return {version:3,...(v4?{boardBasis:"full"}:{}),surfaces,sheets,placements};
  }
  const surfaces=faces.map((f,i)=>({id:f.key,cut:cuts[i],...clip(f,cuts[i])}));
  const sheets:Sheet[]=[], placements:Placement[]=[];
  for(const [i,f] of faces.entries()){
    const sheet=mode==="shared"&&i>=2?"inner1":f.key;
    if(sheet===f.key)sheets.push({id:sheet,size:f.board});
    placements.push({face:f.key,sheet,matrix:[1,0,0,1,0,0]});
  }
  return {version:2,surfaces,sheets,placements};
}
export function pathData({outline,holes}:Mask){
  return [outline,...holes].map(r=>"M"+r.map(p=>p.join(" ")).join("L")+"Z").join("");
}
export function matchesSheet(a:Face,m:Mask,b:Face,n:Mask){
  if(String(a.board)!==String(b.board)||JSON.stringify(m.holes)!==JSON.stringify(n.holes))return false;
  const [p,q]=[m.outline,n.outline],len=p.length;
  return len===q.length&&q.some((_,j)=>[1,-1].some(dir=>p.every(([x,y],i)=>{
    const [u,v]=q[(j+dir*i+len)%len];
    return Math.hypot(x-u,y-v)<.01;
  })));
}
