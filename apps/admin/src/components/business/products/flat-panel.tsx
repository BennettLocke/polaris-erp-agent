import { designMargins } from "./workbench-layout";
import { useEffect, useRef, useState, type MouseEvent } from "react";
import { WandSparkles, Pipette, Plus, RotateCcw, Trash2 } from "lucide-react";
import { analyzer } from "./model-analysis";
import { photo, type Row } from "./product-model-lids";
import { extract, plausibleTone, previewInk, samplePoint } from "./product-model-sampling";
import type { FlatFace, ProductModelConfig } from "@/types";
import { Button } from "@/components/ui/button";
import { Card, CardAction, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import "./flat-panel.css";

export function pointColor(data:ImageData, rect:DOMRect, x:number, y:number) {
  const px = Math.max(0, Math.min(data.width-1, Math.floor((x-rect.left)*data.width/rect.width)));
  const py = Math.max(0, Math.min(data.height-1, Math.floor((y-rect.top)*data.height/rect.height)));
  return samplePoint(data,px,py);
}

async function readablePhoto(url:string, signal:AbortSignal) {
  try {
    // photo uses CORS fetch + ImageBitmap, the equivalent of an anonymous image.
    return (await photo(url,signal)).data;
  } catch {
    signal.throwIfAborted();
    const response = await fetch("/api/product/sample-photo", {
      method:"POST", headers:{"Content-Type":"application/json"}, body:JSON.stringify({url}), signal
    });
    if(!response.ok) throw Error();
    const blob = URL.createObjectURL(await response.blob());
    try { return (await photo(blob,signal)).data; }
    finally { URL.revokeObjectURL(blob); }
  }
}

export function PhotoPicker({url,disabled,pick}:{url:string;disabled:boolean;pick:(value:string)=>void}) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const lens = useRef<HTMLCanvasElement>(null);
  const [pixels,setPixels] = useState<ImageData>();
  const [hover,setHover] = useState("");
  const [failed,setFailed] = useState(false);
  useEffect(()=>{
    const controller = new AbortController();
    const signal = AbortSignal.any([controller.signal,AbortSignal.timeout(20000)]);
    readablePhoto(url,signal).then(data=>{
      if(signal.aborted || !canvas.current)return;
      canvas.current.width=data.width;
      canvas.current.height=data.height;
      canvas.current.getContext("2d")!.putImageData(data,0,0);
      setPixels(data);
    }).catch(()=>{if(!controller.signal.aborted)setFailed(true);});
    return ()=>controller.abort();
  },[url]);
  function read(e:MouseEvent<HTMLCanvasElement>,commit=false) {
    if(!pixels || disabled)return;
    try {
      const rect=e.currentTarget.getBoundingClientRect();
      const value=pointColor(pixels,rect,e.clientX,e.clientY);
      if(lens.current) {
        const ctx=lens.current.getContext("2d")!;
        const x=(e.clientX-rect.left)*pixels.width/rect.width;
        const y=(e.clientY-rect.top)*pixels.height/rect.height;
        ctx.imageSmoothingEnabled=false;
        ctx.clearRect(0,0,72,72);
        ctx.drawImage(e.currentTarget,x-12,y-12,24,24,0,0,72,72);
        ctx.strokeStyle="#fff";
        ctx.strokeRect(25.5,25.5,21,21);
        lens.current.style.left = e.clientX < rect.left+rect.width/2 ? "auto" : "12px";
        lens.current.style.right = e.clientX < rect.left+rect.width/2 ? "12px" : "auto";
      }
      setHover(value);
      if(commit)pick(value);
    } catch { setHover(""); }
  }
  return <div className="flat-picker">
    <div>{failed?"无法读取实拍图，请手动调色":pixels?"点击盒面取色，避开文字和反光":"正在读取实拍图…"}
      {hover && <output><i style={{background:hover}}/>{hover}</output>}</div>
    <canvas className="flat-lens" aria-hidden="true" ref={lens} hidden={!hover} width={72} height={72}/>
    <canvas className="flat-source" hidden={!pixels} ref={canvas} aria-label="实拍主图取色" onMouseMove={e=>read(e)}
      onMouseLeave={()=>setHover("")} onClick={e=>read(e,true)}/>
  </div>;
}

export function FlatPanel({ faces, automatic, reset, change, disabled, colors, skuColors, fallback, onColor }: {
  colors: Row[];
  skuColors: Record<string,string>;
  fallback: ProductModelConfig | null;
  onColor: (key:string, value:string)=>void;
  faces: FlatFace[];
  automatic: boolean;
  reset?: () => void;
  change: (faces: FlatFace[]) => void;
  disabled: boolean;
}) {
  const [selected, select] = useState("");
  const current = faces.find(f => f.id === selected) ?? faces[0];
  const inset = current?.id==="bagFront" || current?.id==="bagBack" ? 50 : 15;
  const [y,x] = designMargins(current?.width??0,current?.height??0,inset);

  const [picker,setPicker] = useState(false);
  const [active, setActive] = useState("");
  const [sampling, setSampling] = useState(false);
  const [message, setMessage] = useState("");
  const sku = colors.find(c=>c.key===active) ?? colors.find(c=>!skuColors[c.key]) ?? colors[0];
  useEffect(()=>{
    if(!disabled && sku && active!==sku.key)setActive(sku.key);
  },[active,disabled,sku?.key]);
  const tone = (key:string) => skuColors[key] ?? fallback?.samples?.[key]?.closed?.target ?? fallback?.sku_colors[key];
  const fill = sku && tone(sku.key);
  const ink = fill ? previewInk(fill) : "var(--sj-muted)";

  useEffect(()=>{
    setMessage("");
    setSampling(false);
  }, [sku?.key, sku?.image, sku?.name]);

  useEffect(()=>{
    if(!sampling) return;
    if(!sku?.image || disabled) { setSampling(false); return; }
    const controller = new AbortController();
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(15000)]);
    async function sample(url:string) {
      let worker: ReturnType<typeof analyzer>;
      try {
        worker = analyzer(signal);
        const result = await photo(url, signal, false, worker, sku.name);
        signal.throwIfAborted();
        const candidate = result.tone ?? extract(result.data, sku.name);
        if(!plausibleTone(candidate.main, sku.name)) throw Error();
        onColor(sku.key, candidate.main);
        setMessage(candidate.uncertain ? "取色置信度较低，请核对" : "已取色，随商品保存");
      } catch {
        if(!controller.signal.aborted) setMessage("取色失败，请点击色块手动调整");
      } finally {
        worker?.close();
        if(!controller.signal.aborted) setSampling(false);
      }
    }
    void sample(sku.image);
    return ()=>controller.abort();
  }, [sampling, sku?.key, sku?.image, sku?.name, disabled]);

  function add() {
    let n = 1;
    while (faces.some(f => f.id === "face" + n)) n++;
    const face = { id: "face" + n, name: "新增面 " + n, width: 100, height: 100 };
    change([...faces, face]);
    select(face.id);
  }

  return <Card size="sm" className="flat-panel">
    <CardHeader>
      <CardTitle>2D 设计区域</CardTitle>
      <CardDescription>{automatic ? "已按商品尺寸自动生成，如需调整可直接修改并保存。" :
        faces.length ? "面位已自定义，修改后随商品保存。" : "可手动添加面位，或在基础信息中填写礼盒长宽。"}</CardDescription>
      <CardAction>
        {reset && !automatic && <Button size="sm" variant="ghost" type="button" disabled={disabled} onClick={() => {
          if (!faces.length || window.confirm("重置后将替换当前面位，继续吗？")) {
            reset();
            select("front");
          }
        }}><RotateCcw />重置为商品尺寸</Button>}
        <Button type="button" size="sm" variant="outline" disabled={disabled || faces.length >= 64} onClick={add}>
          <Plus />添加面位
        </Button>
      </CardAction>
    </CardHeader>
    {!!sku && <CardContent className="flat-colors">
      <div className="flat-swatches" role="group" aria-label="预览颜色">
        {colors.map(c=><button key={c.key} type="button" aria-pressed={sku.key===c.key}
          disabled={sampling} onClick={()=>setActive(c.key)}>
          <i title={tone(c.key) ? undefined : "未取色"} data-missing={!tone(c.key)} style={{backgroundColor:tone(c.key)}}/>{c.name}
        </button>)}
      </div>
      <div className="flat-tools">
        <label title="微调底色">
          <input type="color" aria-label="微调底色" value={fill ?? "#FFFFFF"} disabled={disabled || sampling}
            onChange={e=>{onColor(sku.key,e.target.value.toUpperCase());setMessage("");}}/>
          {fill ?? "未取色"}
        </label>
        <Button type="button" variant={picker?"secondary":"outline"} size="sm" aria-pressed={picker}
          disabled={disabled || sampling || !sku.image} onClick={()=>setPicker(!picker)}>
          <Pipette/>{picker?"收起吸管":"实拍图吸管取色"}</Button>
        <Button type="button" variant="outline" size="sm" disabled={disabled || sampling || !sku.image}
          onClick={()=>setSampling(true)}><WandSparkles/>{sampling?"取色中…":"一键自动取色"}</Button>
      </div>
      {(message || !sku.image) && <small role="status">{message || "请先添加该规格的实拍图"}</small>}
    </CardContent>}
    {(current || (picker && sku?.image)) && <CardContent className="flat-grid">
      {picker && sku?.image ? <PhotoPicker key={sku.key+":"+sku.image} url={sku.image}
        disabled={disabled || sampling} pick={value=>{onColor(sku.key,value);setMessage("");}}/> : <div>
        <div className="flat-row flat-labels"><span>面位名称</span><span>宽度 (mm)</span><span>高度 (mm)</span></div>
        {faces.map(face => {
          const update = (patch: Partial<FlatFace>) => change(faces.map(f => f === face ? { ...f, ...patch } : f));
          return <div key={face.id} className="flat-row" data-current={current === face}
            onClick={() => select(face.id)} onFocus={() => select(face.id)}>
            <Input disabled={disabled} aria-label="面位名称" maxLength={32} value={face.name}
              onChange={e => update({ name: e.target.value })} />
            {(["width", "height"] as const).map(axis => <Input key={axis} type="number" disabled={disabled}
              min={1} max={100000} step={0.01} aria-label={face.name + (axis === "width" ? "宽度" : "高度")}
              value={face[axis] || ""} onChange={e => update({ [axis]: Number(e.target.value) })} />)}
            <Button type="button" size="icon-sm" variant="ghost" disabled={disabled} aria-label={"删除" + face.name}
              title={"删除" + face.name} onClick={() => change(faces.filter(f => f !== face))}><Trash2 /></Button>
          </div>;
        })}
      </div>}
      {current && <figure className="flat-preview">
        <figcaption>{current.name} <span>{current.width} × {current.height} mm</span></figcaption>
        {current.width >= 1 && current.height >= 1 ? <svg key={current.id} viewBox={`0 0 ${current.width} ${current.height}`}
          role="img" aria-label="整面尺寸与安全留边">
          <rect width="100%" height="100%" stroke="var(--sj-ring)" fill={fill ?? "var(--sj-surface)"} vectorEffect="non-scaling-stroke" />
          <rect x={x} y={y} width={current.width - 2*x} height={current.height - 2*y}
            fill="none" stroke={ink} strokeDasharray="4 3" vectorEffect="non-scaling-stroke" />
          {fill && <text x="50%" y="50%" textAnchor="middle" dominantBaseline="central" fill={ink}
            fontSize={Math.min(current.width/10, current.height/6)}>{fill}</text>}
        </svg> : <span>宽高至少为 1 mm</span>}
        <small>左右 {x} mm · 上下 {y} mm</small>
      </figure>}
    </CardContent>}
  </Card>;
}
