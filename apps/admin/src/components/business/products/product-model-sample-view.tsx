import { useEffect, useRef, useState, type PointerEvent } from "react";
import { Eye, EyeOff, Pipette, ZoomIn, ZoomOut } from "lucide-react";
import type { LidPose, ModelSample } from "@/types";
import { photo, photoId, radiusPerMille, sampleImage, sampleLid, type Sample } from "./product-model-lids";

type Props = {
  pose:LidPose; name:string; photos:string[]; record?:ModelSample; locked:boolean;
  choice?:string;onChoose:(src?:string)=>void;onMeasure:(point:Sample)=>void;
};
export function SampleView({pose,name,photos,record,locked,choice,onChoose,onMeasure}:Props) {
  const [edit,setEdit]=useState(false);
  const [hidden,setHidden]=useState(false);
  const [zoom,setZoom]=useState(false);
  const [point,setPoint]=useState<Sample["center"]>();
  const [error,setError]=useState("");
  const [photoData,setPhotoData]=useState<{data:ImageData;src:string}>();
  const pixels=photoData?.data;
  const drag=useRef<number|null>(null);
  const image=useRef<SVGImageElement>(null);
  const url=choice??sampleImage(photos,record?.image);
  const center=point??(!choice?record?.center:undefined);
  const w=pixels?.width??1,h=pixels?.height??1;
  const radius=Math.round(Math.min(w,h)*(point?radiusPerMille:record?.radius??radiusPerMille)/1000);
  useEffect(()=>{
    if(!url)return;
    const controller=new AbortController();
    let src:string|undefined;
    photo(url,AbortSignal.any([controller.signal,AbortSignal.timeout(15000)])).then(({data,blob})=>{
      if(controller.signal.aborted)return;
      src=URL.createObjectURL(blob);
      setPhotoData({data,src});
    }).catch(()=>{if(!controller.signal.aborted)setError("无法读取采样图");});
    return ()=>{controller.abort();if(src)URL.revokeObjectURL(src);};
  },[url]);
  function move(e:PointerEvent<SVGSVGElement>) {
    if(locked||drag.current!==e.pointerId)return;
    const matrix=image.current?.getScreenCTM();
    if(!matrix)return;
    const pos=new DOMPoint(e.clientX,e.clientY).matrixTransform(matrix.inverse());
    const norm=(v:number)=>Math.round(1000*Math.min(1,Math.max(0,v)));
    setPoint([norm(pos.x/w),norm(pos.y/h)]);
    setHidden(false);
    setError("");
  }
  function measure(){
    if(!url||!pixels||!center)return;
    const sample=sampleLid(pixels,{center},photoId(url),true);
    if(!sample){setError("可用像素不足");return;}
    onMeasure(sample);
  }
  const empty=record?"原采样图已移除":pose==="open"?"暂无独立内盖采样":"暂无闭盒采样，请选择闭盒图";
  return <div className="mc-photo" data-zoom={zoom}>
    {url && pixels ? <svg viewBox={"0 0 "+w+" "+h} aria-label={name+"采样图"} data-edit={edit}
      onPointerDown={e=>{
        if(locked||e.button!==0||(!edit&&e.target===image.current)||e.target===e.currentTarget)return;
        e.currentTarget.setPointerCapture(e.pointerId);drag.current=e.pointerId;move(e);
      }} onPointerMove={move} onLostPointerCapture={()=>{drag.current=null;}}>
      <image ref={image} href={photoData.src} width={w} height={h} preserveAspectRatio="none"/>
      {center && !hidden && <g transform={"translate("+Math.round(center[0]*w/1000)+" "+Math.round(center[1]*h/1000)+")"}>
        <circle r={radius} stroke="#0008" strokeWidth="4" vectorEffect="non-scaling-stroke" fill="transparent"/>
        <circle r={radius} stroke="white" strokeWidth="2" vectorEffect="non-scaling-stroke" fill="transparent"/>
        <circle r={radius*.06} stroke="#0008" fill="white"/>
      </g>}
    </svg> : <span>{error || (url?"读取采样图…":empty)}</span>}
    <div className="mc-photo-tools">
      <select aria-label="采样图" value={url??""} disabled={locked||!photos.length}
        onChange={e=>{
          const src=e.target.value;
          setEdit(true);setPoint(undefined);
          setError("");setHidden(false);setPhotoData(undefined);
          onChoose(src);
        }}>
        <option value="" disabled>{name} · 选图</option>
        {photos.map((src,i)=><option key={src} value={src}>{name} · 图 {i+1}</option>)}
      </select>
      {pixels && <>
        <button type="button" title="调整采样点" aria-pressed={edit} disabled={locked}
          onClick={()=>{setEdit(!edit);setHidden(false);}}><Pipette/></button>
        <button type="button" title={hidden?"显示采样圈":"隐藏采样圈"} disabled={!center}
          onClick={()=>setHidden(!hidden)}>{hidden?<EyeOff/>:<Eye/>}</button>
        <button type="button" title={zoom?"缩小采样图":"放大采样图"} aria-pressed={zoom}
          onClick={()=>setZoom(!zoom)}>{zoom?<ZoomOut/>:<ZoomIn/>}</button>
      </>}
    </div>
    {(point||choice||edit) && <div className="mc-adjust">
      {pixels && error && <span>{error}</span>}
      <button type="button" disabled={locked} onClick={()=>{
        if(choice && (!record||photoId(choice)!==record.image))setPhotoData(undefined);
        setPoint(undefined);onChoose();setEdit(false);setError("");setHidden(false);
      }}>取消</button>
      <button type="button" disabled={locked||!point} onClick={measure}>重新校色</button>
    </div>}
  </div>;
}
