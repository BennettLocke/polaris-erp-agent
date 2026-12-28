import { useEffect, useMemo, useRef, useState, type ComponentProps, type PointerEvent } from "react";
import { Eye, EyeOff, Pipette, ZoomIn, ZoomOut } from "lucide-react";
import { Button } from "@/components/ui/button";
import { GalleryPicker } from "./product-model-gallery-picker";
import type { LidPose, ModelSample } from "@/types";
import { photo, photoId, aperture, sampleImage, samplePoint, type Sample } from "./product-model-lids";

type Props = {
  picker:Omit<ComponentProps<typeof GalleryPicker>,"url"|"choose">;
  pose:LidPose; name:string; photos:string[]; record?:ModelSample; locked:boolean;
  choice?:string;fallback?:string;onAdjust:()=>void;onChoose:(src?:string)=>void;onMeasure:(point:Sample)=>void;
};
export function SampleView({picker,pose,name,photos,record,locked,choice,fallback,onAdjust,onChoose,onMeasure}:Props) {
  const [edit,setEdit]=useState(false);
  const [hidden,setHidden]=useState(false);
  const [zoom,setZoom]=useState(false);
  const [point,setPoint]=useState<Sample["center"]>();
  const [error,setError]=useState("");
  const [photoData,setPhotoData]=useState<{data:ImageData;src:string;url:string}>();
  const drag=useRef<number|null>(null);
  const image=useRef<SVGImageElement>(null);
  const url=choice??(record?sampleImage(photos,record.image):fallback);
  const pixels=photoData?.url===url?photoData?.data:undefined;
  const center=point??(!choice?record?.center:undefined);
  const w=pixels?.width??1,h=pixels?.height??1;
  const radius=point?aperture:Math.round(Math.min(w,h)*(record?.radius??0)/1000);
  const sample=useMemo(()=>pixels&&center&&url?samplePoint(pixels,center,photoId(url)):undefined,[pixels,center,url]);
  const x=center && Math.min(w-1,Math.round(center[0]*w/1000))+.5;
  const y=center && Math.min(h-1,Math.round(center[1]*h/1000))+.5;
  useEffect(()=>{
    if(!url)return;
    const controller=new AbortController();
    let src:string|undefined;
    photo(url,AbortSignal.any([controller.signal,AbortSignal.timeout(15000)])).then(({data,blob})=>{
      if(controller.signal.aborted)return;
      src=URL.createObjectURL(blob);
      setPhotoData({data,src,url});
    }).catch(()=>{if(!controller.signal.aborted)setError("无法读取采样图");});
    return ()=>{controller.abort();if(src)URL.revokeObjectURL(src);};
  },[url]);
  function move(e:PointerEvent<SVGSVGElement>) {
    if(locked||drag.current!==e.pointerId)return;
    const matrix=image.current?.getScreenCTM();
    if(!matrix)return;
    const pos=new DOMPoint(e.clientX,e.clientY).matrixTransform(matrix.inverse());
    const norm=(v:number,n:number)=>Math.round(1000*Math.max(0,Math.min(n-1,Math.floor(v)))/n);
    setPoint([norm(pos.x,w),norm(pos.y,h)]);
    setHidden(false);
    setError("");
  }
  function measure(){
    if(!url||!pixels||!center)return;
    if(!sample){setError("可用像素不足");return;}
    onMeasure(sample);
  }
  const empty=record?record.source==="flat"?"2D 同步色 · 可按目标重校":"已保留目标色，可重校或选择新图":pose==="open"?"暂无独立内盖采样":"暂无闭盒采样，请选择闭盒图";
  return <div className="mc-photo" data-zoom={zoom}>
    {url && pixels ? <svg viewBox={"0 0 "+w+" "+h} aria-label={name+"采样图"} data-edit={edit}
      onPointerDown={e=>{
        if(locked||e.button!==0||(!edit&&e.target===image.current)||e.target===e.currentTarget)return;
        onAdjust();e.currentTarget.setPointerCapture(e.pointerId);drag.current=e.pointerId;move(e);
      }} onPointerMove={move} onLostPointerCapture={()=>{drag.current=null;}}>
      <image ref={image} href={photoData?.src} width={w} height={h} preserveAspectRatio="none"/>
      {center && !hidden && <g transform={"translate("+x+" "+y+")"}>
        <circle r={radius} stroke="#0008" strokeWidth="4" vectorEffect="non-scaling-stroke" fill="transparent"/>
        <circle r={radius} stroke="white" strokeWidth="1.5" vectorEffect="non-scaling-stroke" fill="transparent"/>
        {radius<=6 && <path d="M-22 0H-8 M8 0H22 M0 -22V-8 M0 8V22" stroke="white" strokeWidth="1.5" vectorEffect="non-scaling-stroke"/>}
      </g>}
    </svg> : <span>{error || (url?"读取采样图…":empty)}</span>}
    <div className="mc-photo-tools">
      <GalleryPicker {...picker} url={url} choose={src=>{
        setEdit(true);setPoint(undefined);
        setError("");setHidden(false);setPhotoData(undefined);
        onChoose(src);
      }}/>
      {pixels && <>
        <Button size="icon" variant="ghost" title="调整采样点" aria-pressed={edit} disabled={locked}
          onClick={()=>{setEdit(!edit);setHidden(false);}}><Pipette/></Button>
        <Button size="icon" variant="ghost" title={hidden?"显示采样圈":"隐藏采样圈"} disabled={!center}
          onClick={()=>setHidden(!hidden)}>{hidden?<EyeOff/>:<Eye/>}</Button>
        <Button size="icon" variant="ghost" title={zoom?"缩小采样图":"放大采样图"} aria-pressed={zoom}
          onClick={()=>setZoom(!zoom)}>{zoom?<ZoomOut/>:<ZoomIn/>}</Button>
      </>}
    </div>
    {sample && (point || radius<=6) && !hidden && <div className="mc-aperture">
      <span>半径 {radius} px　中心 {sample.central}　采样 {sample.target}</span>
      {sample.warning && <span className="mc-review">{sample.warning}</span>}
    </div>}
    {(point||choice||edit) && <div className="mc-adjust">
      {pixels && error && <span>{error}</span>}
      <Button variant="ghost" disabled={locked} onClick={()=>{
        if(choice && choice!==(record?sampleImage(photos,record.image):fallback))setPhotoData(undefined);
        setPoint(undefined);onChoose();setEdit(false);setError("");setHidden(false);
      }}>取消</Button>
      <Button disabled={locked||!point} onClick={measure}>用采样色校色</Button>
    </div>}
  </div>;
}
