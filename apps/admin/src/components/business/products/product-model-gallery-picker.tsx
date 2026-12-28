import { useEffect, useEffectEvent, useState } from "react";
import { Check, ChevronDown, ChevronLeft, ChevronRight, Images } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { galleryStep, imageKey, neighbor, type galleryPhotos } from "./product-model-gallery";

type Props = {
  gallery:ReturnType<typeof galleryPhotos>; url?:string; active:boolean; disabled:boolean;
  all:boolean; setAll:(value:boolean)=>void; choose:(url:string)=>void;
};

export function GalleryPicker({gallery,url,active,disabled,all,setAll,choose}:Props) {
  const [open,setOpen] = useState(false);
  const showAll = all || gallery.fallback;
  const items = showAll ? gallery.all : gallery.current;
  const key = url && imageKey(url);
  const index = items.findIndex(item=>imageKey(item.src)===key);
  const fixed = disabled || !items.length || (items.length===1 && index===0);
  function select(src:string) {
    setOpen(false);
    if (gallery.fallback) setAll(true);
    if (imageKey(src)!==key) choose(src);
  }
  function move(step:number) {
    const item = neighbor(items,index,step);
    if (item) select(item.src);
  }
  const navigate = useEffectEvent((event:KeyboardEvent)=>{
    const step = galleryStep(event);
    if (!step) return;
    event.preventDefault();
    move(step);
  });
  useEffect(()=>{
    if (!active || disabled) setOpen(false);
    if (!active || fixed) return;
    window.addEventListener("keydown",navigate);
    return ()=>window.removeEventListener("keydown",navigate);
  },[active,disabled,fixed]);
  return <>
    <Popover open={open && active} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button variant="ghost" className="whitespace-nowrap shrink-0" aria-label="选择采样图" disabled={disabled}>
          <Images/>选图<ChevronDown/>
        </Button>
      </PopoverTrigger>
      <PopoverContent className="mc-gallery" align="start" collisionPadding={12} aria-label="商品图片">
        <div className="mc-gallery-filter">
          <Button variant={showAll?"ghost":"default"} aria-pressed={!showAll} disabled={gallery.fallback} onClick={()=>setAll(false)}>当前颜色</Button>
          <Button variant={showAll?"default":"ghost"} aria-pressed={showAll} onClick={()=>setAll(true)}>全部图片</Button>
          <span>{items.length} 张</span>
        </div>
        {gallery.fallback && <small>当前颜色暂无匹配图片，已展示全部图片</small>}
        <div className="mc-gallery-grid" key={String(showAll)}>
          {items.map(({src,label},i)=>
            <button type="button" key={src} aria-label={label+" · 图 "+(i+1)} aria-pressed={i===index}
              ref={node=>{ if (node && i===index) node.scrollIntoView({block:"nearest"}); }}
              onClick={()=>select(src)}>
              <img src={src} alt="" loading="lazy"/>
              <span>{label}</span>
              {i===index && <Check/>}
            </button>)}
        </div>
      </PopoverContent>
    </Popover>
    <Button variant="ghost" size="icon" className="whitespace-nowrap shrink-0" aria-label="上一张" disabled={fixed} onClick={()=>move(-1)}><ChevronLeft/></Button>
    <span className="mc-page">{index<0?"–":index+1} / {items.length}</span>
    <Button variant="ghost" size="icon" className="whitespace-nowrap shrink-0" aria-label="下一张" disabled={fixed} onClick={()=>move(1)}><ChevronRight/></Button>
  </>;
}
