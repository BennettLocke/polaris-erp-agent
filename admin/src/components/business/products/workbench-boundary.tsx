import {useEffect,useRef,useState,type PointerEvent} from "react";
import {Crosshair,Hand,Magnet,Maximize2,Minus,Plus,RefreshCcw,Trash2} from "lucide-react";
import {Button} from "@/components/ui/button";
import {fitScale,type Viewport} from "./workbench-scene";
import {bounds,defaultCut,pathData,rectangle,resized,round,type Box,type Point,type Cut,type Face,type Mask} from "./workbench-layout";

type Edit={face:Face;cut:Cut;mask?:Mask;change:(value:Cut,group?:string)=>void};
type Drag={start:Point;cut:Cut;id:string;group:string;view:Viewport};
const handles=["nw","n","ne","e","se","s","sw","w"];
const clamp=(n:number,l:number,h:number)=>Math.min(h,Math.max(l,n));
export const startView={w:0,h:0,zoom:1,dx:0,dy:0};
export function Boundary({face,cut,mask,change,view,setView}:Edit & {view:Viewport;setView:(v:Viewport)=>void}){
  const root=useRef<HTMLDivElement>(null);
  const drag=useRef<Drag|undefined>(undefined);
  const [snap,setSnap]=useState(true),[pan,setPan]=useState(false);
  const [width,height]=face.board;
  const [x,y,w,h]=cut.box;
  const ratio=fitScale(view,width,height);
  const left=(view.w-width*ratio)/2+view.dx,top=(view.h-height*ratio)/2+view.dy;
  const latest=useRef(view);latest.current=view;
  useEffect(()=>{
    const el=root.current!;
    const ro=new ResizeObserver(()=>setView({...latest.current,w:el.clientWidth,h:el.clientHeight}));
    ro.observe(el);
    function wheel(e:WheelEvent){e.preventDefault();const v=latest.current;setView({...v,zoom:clamp(v.zoom*(e.deltaY<0?1.15:1/1.15),.6,9)});}
    el.addEventListener("wheel",wheel,{passive:false});
    return ()=>{ro.disconnect();el.removeEventListener("wheel",wheel);};
  },[setView]);
  const handlesAt:Point[]=[[x,y],[x+w/2,y],[x+w,y],[x+w,y+h/2],[x+w,y+h],[x+w/2,y+h],[x,y+h],[x,y+h/2]];
  function down(e:PointerEvent<SVGSVGElement>){
    if(!e.isPrimary)return;
    const id=pan||e.button===1?"pan":(e.target as SVGElement).dataset.handle||"pan";
    e.currentTarget.focus();e.currentTarget.setPointerCapture(e.pointerId);
    drag.current={start:[e.clientX,e.clientY],cut,id,group:String(e.timeStamp),view};
  }
  function move(e:PointerEvent<SVGSVGElement>){
    const d=drag.current;if(!d||!e.isPrimary)return;
    const dx=e.clientX-d.start[0],dy=e.clientY-d.start[1];
    if(d.id==="pan"){setView({...d.view,dx:d.view.dx+dx,dy:d.view.dy+dy});return;}
    const a=bounds(face.outline);
    const near=(n:number,axis:0|1)=>{
      const l=axis?height:width;
      const lines=[0,l/2,l,a[axis],a[axis]+a[axis+2]];
      return snap&&!e.altKey?lines.reduce((best,v)=>Math.abs(n-v)<5/ratio&&Math.abs(n-v)<Math.abs(n-best)?v:best,n+6/ratio) : n;
    };
    function align(n:number,i:0|1){
      const v=near(n,i);return Math.abs(n-v)<5/ratio?v:n;
    }
    const {id,cut:base,group}=d;
    const [u,v,b,c]=base.box;
    const tx=dx/ratio,ty=dy/ratio;
    if(id.startsWith("v")){
      const pts=base.points.map(([px,py],j):Point=>j===+id.slice(1)?
        [round(clamp(align(px+tx,0),0,width)),round(clamp(align(py+ty,1),0,height))]:[px,py]);
      if(bounds(pts).slice(2).some(n=>n<1))return;
      change({...base,points:pts,box:bounds(pts)},group);return;
    }
    if(id.startsWith("hole")){
      change({...base,holes:base.holes.map(([hx,hy,hw,hh],i)=>i===+id.slice(4)?
        [round(clamp(hx+tx,0,width-hw)),round(clamp(hy+ty,0,height-hh)),hw,hh]:[hx,hy,hw,hh])},group);return;
    }
    if(id==="move"){
      function offset(p:number,span:number,i:0|1){
        const diff=[0,span,span/2].map(q=>align(p+q,i)-(p+q)).find(n=>Math.abs(n)>.00001);
        return clamp(p+(diff||0),0,(i?height:width)-span);
      }
      change(resized(base,[offset(u+tx,b,0),offset(v+ty,c,1),b,c]),group);return;
    }
    const l=id.includes("w")?clamp(align(u+tx,0),0,u+b-1):u;
    const r=id.includes("e")?clamp(align(u+b+tx,0),u+1,width):u+b;
    const t=id.includes("n")?clamp(align(v+ty,1),0,v+c-1):v;
    const bottom=id.includes("s")?clamp(align(v+c+ty,1),v+1,height):v+c;
    change(resized(base,[l,t,r-l,bottom-t]),group);
  }
  const zoom=(f:number)=>setView({...view,zoom:clamp(view.zoom*f,.6,9)});
  return <div ref={root} className="wb-boundary">
    <svg tabIndex={0} aria-label="设计边界编辑" data-pan={pan} onPointerDown={down} onPointerMove={move}
      onLostPointerCapture={()=>drag.current=undefined} onKeyDown={e=>{
        const dir=({ArrowLeft:[-1,0],ArrowRight:[1,0],ArrowUp:[0,-1],ArrowDown:[0,1]} as Record<string,number[]>)[e.key];
        if(!dir)return;e.preventDefault();const step=e.shiftKey?1:.1;
        change(resized(cut,[clamp(x+dir[0]*step,0,width-w),clamp(y+dir[1]*step,0,height-h),w,h]));
      }}>
      <g transform={"translate("+left+" "+top+") scale("+ratio+")"}>
        <polygon points={face.outline.map(p=>p.join(",")).join(" ")} stroke="#ffffff" fill="none" strokeDasharray="5 4" vectorEffect="non-scaling-stroke"/>
        {mask&&<path d={pathData(mask)} fillRule="evenodd" fill="#00cfac" fillOpacity=".14" stroke="#37ffe0" vectorEffect="non-scaling-stroke" strokeWidth="2"/>}
        <rect x={x} y={y} width={w} height={h} fill="transparent" data-handle="move" stroke={mask?"#165c54":"#ed4b42"} strokeDasharray="5 3" vectorEffect="non-scaling-stroke"/>
        {cut.holes.map(([u,v,b,c],i)=><rect key={i} data-handle={"hole"+i} x={u} y={v} width={b} height={c} fill="#ff58254d" stroke="#ff854a" vectorEffect="non-scaling-stroke"/>)}
        {handlesAt.map(([u,v],i)=><rect key={i} data-handle={handles[i]} style={{cursor:handles[i]+"-resize"}} x={u-5/ratio} y={v-5/ratio} width={10/ratio} height={10/ratio} fill="white" stroke="#106859" vectorEffect="non-scaling-stroke"/>)}
        {cut.kind==="polygon"&&cut.points.map(([u,v],i)=><circle key={i} cx={u} cy={v} r={6/ratio} fill="#ffd07c" stroke="#482800" data-handle={"v"+i} vectorEffect="non-scaling-stroke"/>)}
      </g>
    </svg>
    <div className="wb-floating">{([["吸附",Magnet,()=>setSnap(!snap),snap],["平移",Hand,()=>setPan(!pan),pan],
      ["缩小",Minus,()=>zoom(.8)],["放大",Plus,()=>zoom(1.25)],["适应窗口",Maximize2,()=>setView({...view,dx:0,dy:0,zoom:1})]] as const)
      .map(([title,Icon,run,pressed])=><button type="button" key={title} title={title} aria-label={title} aria-pressed={pressed} onClick={run}><Icon/></button>)}</div>
  </div>;
}

function NumberField({label,n,update}:{label:string;n:number;update:(v:number)=>void}){
  const [value,set]=useState(String(n));
  useEffect(()=>set(String(n)),[n]);
  return <label>{label}<input type="number" min="0" step="0.1" value={value}
    onChange={e=>set(e.target.value)} onKeyDown={e=>{if(e.key==="Enter"){e.preventDefault();e.currentTarget.blur();}}}
    onBlur={()=>{if(value!==""&&Number.isFinite(+value)&&+value>=0&&+value<=1000)update(round(+value));set(String(n));}}/></label>;
}
export function Edges({face,cut,mask,change}:Edit){
  const [link,setLink]=useState(false);
  const [x,y,w,h]=cut.box,[W,H]=face.board;
  const margins=[y,round(W-x-w),round(H-y-h),x];
  const dimensions=mask?bounds(mask.outline):null;
  const edit=(r:Box)=>{if(r[2]>0&&r[3]>0)change(resized(cut,r));};
  function updateMargin(i:number,value:number){
    const [t,r,b,l]=margins.map((n,j)=>link||i===j?value:n);
    edit([l,t,W-l-r,H-t-b]);
  }
  return <>
    <div className="wb-row"><strong>设计范围 · mm</strong><Button variant="ghost" size="sm" type="button" onClick={()=>change(defaultCut(face))}><RefreshCcw/>自动边界</Button></div>
    <div className="wb-seg">{(["rect","round","polygon"] as const).map((kind,i)=>
      <button key={kind} type="button" aria-pressed={cut.kind===kind} onClick={()=>change({...cut,kind,points:kind==="polygon"?rectangle(cut.box):[]})}>{["矩形","圆角","多边形"][i]}</button>)}</div>
    <div className="wb-row"><span>画板 {W} × {H}</span><b>可设计 {dimensions?dimensions.slice(2).join(" × "):"无效"}</b></div>
    <div className="wb-fields">{["宽","高"].map((label,i)=><NumberField key={i} label={label} n={cut.box[i+2]} update={v=>edit(i?[x,y,w,v]:[x,y,v,h])}/>)}</div>
    <div className="wb-row"><span>四边留白</span><label><input type="checkbox" checked={link} onChange={e=>setLink(e.target.checked)}/> 四边联动</label></div>
    <div className="wb-fields">{["上","右","下","左"].map((label,i)=><NumberField key={i} label={label} n={margins[i]} update={v=>updateMargin(i,v)}/>)}</div>
    <div className="wb-seg"><button type="button" onClick={()=>edit([(W-w)/2,y,w,h])}><Crosshair/>水平居中</button>
      <button type="button" onClick={()=>edit([x,(H-h)/2,w,h])}>垂直居中</button></div>
    {cut.kind==="round"&&<div className="wb-fields"><NumberField label="半径" n={cut.radius} update={radius=>change({...cut,radius:Math.min(radius,w/2,h/2)})}/></div>}
    {cut.kind==="polygon"&&<div className="wb-points">{cut.points.map(([px,py],i)=><div className="wb-row" key={i}>
      <span>{i+1} · {px}, {py}</span>
      <Button type="button" size="icon-xs" variant="outline" title="在下一条边插入点" disabled={cut.points.length>=256} onClick={()=>{
        const points=cut.points.slice(),[u,v]=points[(i+1)%points.length];points.splice(i+1,0,[round((u+px)/2),round((v+py)/2)]);change({...cut,points});
      }}><Plus/></Button>
      <Button type="button" size="icon-xs" variant="ghost" title="删除顶点" disabled={cut.points.length<=3} onClick={()=>{
        const points=cut.points.filter((_,j)=>j!==i);change({...cut,points,box:bounds(points)});
      }}><Trash2/></Button>
    </div>)}</div>}
    <div className="wb-row"><strong>排除区域</strong><Button type="button" variant="outline" size="sm" disabled={cut.holes.length>=12}
      onClick={()=>change({...cut,holes:[...cut.holes,[x+w*.4,y+h*.4,w*.2,h*.2].map(round) as Box]})}><Plus/>添加</Button></div>
    {cut.holes.map((hole,i)=><div key={i}><div className="wb-row">排除区 {i+1}<Button type="button" variant="ghost" size="icon-sm" title="删除排除区" onClick={()=>change({...cut,holes:cut.holes.filter((_,j)=>i!==j)})}><Trash2/></Button></div>
      <div className="wb-fields">{["左","上","宽","高"].map((label,j)=><NumberField key={j} label={label} n={hole[j]} update={v=>{
        const holes=cut.holes.slice();holes[i]=hole.slice() as Box;holes[i][j]=v;change({...cut,holes});
      }}/>)}</div></div>)}
  </>;
}
