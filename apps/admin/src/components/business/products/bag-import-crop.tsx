import { useEffect, useRef, useState, type PointerEvent, type ReactNode } from "react";
import { Focus, Hand, Maximize, Minus, Plus, RotateCcw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import type { BagImportCrop, BagImportItem, BagImportPoint } from "@/types";
import { bagFocusTransform, normalizedBagCrop, normalizedBagPoint } from "./bag-import-helpers";

export type BagGeometry = { crop: BagImportCrop | null; quad_points: BagImportPoint[] | null };
const corners = ["左上", "右上", "右下", "左下"];

export function BagImportCropViewer({ source, rotation, crop, quad_points = null, mode = "crop", selecting = false,
  focusOnLoad = false, focusKey, readOnly = false, disabled = false, onChange }: {
  source: string; rotation: BagImportItem["rotation"]; crop: BagImportCrop | null;
  quad_points?: BagImportPoint[] | null; mode?: "crop" | "quad"; selecting?: boolean;
  /** Focus once after load; change focusKey when a new detection should be framed on the same source. */
  focusOnLoad?: boolean; focusKey?: string | number;
  /** readOnly blocks geometry edits; disabled also blocks navigation. selecting still defaults to false. */
  readOnly?: boolean; disabled?: boolean;
  onChange?: (geometry: BagGeometry) => void;
}) {
  const viewport = useRef<HTMLDivElement>(null), frame = useRef<HTMLDivElement>(null);
  const focused = useRef<{ source: string; rotation: BagImportItem["rotation"]; key?: string | number } | null>(null);
  const gesture = useRef<{ pointer: number; x: number; y: number; kind: "pan" | "crop" | "point"; index?: number; pan: BagImportPoint } | null>(null);
  const [size, setSize] = useState({ width: 1, height: 1 });
  const [image, setImage] = useState({ source: "", width: 1, height: 1, loaded: false, failed: false });
  const [drawing, setDrawing] = useState<BagImportCrop | null>(null);
  const [zoom, setZoom] = useState(1), [pan, setPan] = useState({ x: 0, y: 0 });
  const [hand, setHand] = useState(false), [space, setSpace] = useState(false);
  const interactive = selecting && !disabled;
  const editable = interactive && !readOnly;
  const loaded = image.loaded && image.source === source;
  useEffect(() => {
    const node = viewport.current;
    if (!node) return;
    const observer = new ResizeObserver(([entry]) => setSize({ width: entry.contentRect.width, height: entry.contentRect.height }));
    observer.observe(node);
    return () => observer.disconnect();
  }, []);
  useEffect(() => {
    focused.current = null;
    setImage({ source, width: 1, height: 1, loaded: false, failed: false });
    gesture.current = null; setDrawing(null); setZoom(1); setPan({ x: 0, y: 0 });
  }, [source]);
  useEffect(() => { focused.current = null; setZoom(1); setPan({ x: 0, y: 0 }); gesture.current = null; setDrawing(null); }, [rotation]);
  function scaleTo(next: number, anchor = { x: 0, y: 0 }) {
    next = Math.max(.25, Math.min(8, next));
    setPan({ x: anchor.x - (anchor.x - pan.x) * next / zoom, y: anchor.y - (anchor.y - pan.y) * next / zoom });
    setZoom(next);
  }
  useEffect(() => {
    const node = viewport.current;
    if (!interactive || !loaded || !node) return;
    const wheel = (event: WheelEvent) => {
      event.preventDefault();
      const bounds = node.getBoundingClientRect();
      scaleTo(zoom * Math.exp(-event.deltaY * .0015), { x: event.clientX - bounds.left - bounds.width / 2, y: event.clientY - bounds.top - bounds.height / 2 });
    };
    node.addEventListener("wheel", wheel, { passive: false });
    return () => node.removeEventListener("wheel", wheel);
  }, [interactive, loaded, zoom, pan]);
  const quarter = rotation === 90 || rotation === 270;
  const ratio = quarter ? image.height / image.width : image.width / image.height;
  const fitWidth = Math.max(1, Math.min(size.width - (selecting ? 48 : 0), (size.height - (selecting ? 48 : 0)) * ratio));
  const width = fitWidth * zoom, height = width / ratio;
  const focus = bagFocusTransform(size, { width: fitWidth, height: fitWidth / ratio }, { crop, quad_points });
  function focusBag() {
    if (!loaded || disabled || !focus) return;
    cancel(); setZoom(focus.zoom); setPan(focus.pan);
  }
  useEffect(() => {
    if (!focusOnLoad) { focused.current = null; return; }
    if (!loaded || disabled || size.width <= 1 || size.height <= 1) return;
    const previous = focused.current;
    if (previous?.source === source && previous.rotation === rotation && Object.is(previous.key, focusKey)) return;
    // Consume the load even without geometry, so the first manual drag cannot trigger a surprise refocus.
    focused.current = { source, rotation, key: focusKey };
    focusBag();
  }, [focusOnLoad, focusKey, source, rotation, loaded, disabled, size.width, size.height, crop, quad_points]);
  useEffect(() => { cancel(); setSpace(false); }, [editable, disabled, mode]);
  function coords(event: { clientX: number; clientY: number }) { return { x: event.clientX, y: event.clientY }; }
  function bounds() { return frame.current!.getBoundingClientRect(); }
  function cancel() { gesture.current = null; setDrawing(null); }
  function start(event: PointerEvent<HTMLDivElement>) {
    if (!interactive || !loaded || ![0, 1].includes(event.button)) return;
    event.preventDefault();
    event.currentTarget.focus({ preventScroll: true });
    if (event.button === 1 || hand || space) {
      gesture.current = { pointer: event.pointerId, ...coords(event), kind: "pan", pan };
    } else {
      if (!editable) return;
      const rect = bounds();
      if (event.clientX < rect.left || event.clientX > rect.right || event.clientY < rect.top || event.clientY > rect.bottom) return;
      if (mode === "quad") {
        if ((quad_points?.length || 0) < 4) onChange?.({ crop: null, quad_points: [...(quad_points || []), normalizedBagPoint(coords(event), rect)!] });
        return;
      }
      gesture.current = { pointer: event.pointerId, ...coords(event), kind: "crop", pan };
      setDrawing(null);
    }
    event.currentTarget.setPointerCapture(event.pointerId);
  }
  function move(event: PointerEvent<HTMLDivElement>) {
    const current = gesture.current;
    if (!current || current.pointer !== event.pointerId) return;
    if (!interactive || (current.kind !== "pan" && !editable)) { cancel(); return; }
    if (current.kind === "pan") setPan({ x: current.pan.x + event.clientX - current.x, y: current.pan.y + event.clientY - current.y });
    else if (current.kind === "point") {
      onChange?.({ crop: null, quad_points: (quad_points || []).map((p, index) => index === current.index ? normalizedBagPoint(coords(event), bounds())! : p) });
    } else setDrawing(normalizedBagCrop(current, coords(event), bounds()));
  }
  function end(event: PointerEvent<HTMLDivElement>) {
    const current = gesture.current;
    if (!current || current.pointer !== event.pointerId) return;
    if (!interactive || (current.kind !== "pan" && !editable)) { cancel(); return; }
    if (current.kind === "crop") {
      const next = normalizedBagCrop(current, coords(event), bounds());
      if (next) onChange?.({ crop: next, quad_points: null });
    }
    cancel();
    if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
  }
  const selection = drawing || crop;
  function tool(label: string, icon: ReactNode, action: () => void, pressed?: boolean, unavailable = false) {
    const blocked = disabled || !loaded || unavailable;
    return <Tooltip><TooltipTrigger asChild><Button type="button" size="icon-sm" variant="outline" aria-label={label} aria-pressed={pressed}
      disabled={blocked} onClick={() => { if (!blocked) action(); }}>{icon}</Button></TooltipTrigger><TooltipContent>{label}</TooltipContent></Tooltip>;
  }
  return <div className="bag-import-location-viewer">
    {selecting ? <div className="bag-import-location-tools">
      {tool("缩小", <Minus />, () => scaleTo(zoom / 1.25))}<output aria-label="缩放比例">{Math.round(zoom * 100)}%</output>
      {tool("放大", <Plus />, () => scaleTo(zoom * 1.25))}
      {tool("适应窗口", <Maximize />, () => { setZoom(1); setPan({ x: 0, y: 0 }); })}
      {tool("聚焦泡袋", <Focus />, focusBag, undefined, !focus)}
      {tool("抓手平移", <Hand />, () => setHand(!hand), hand)}
      {tool(mode === "quad" ? "重新选择四点" : "重置定位", <RotateCcw />, () => onChange?.({ crop: null, quad_points: null }), undefined, !editable)}
      <span className="bag-import-meta" role="status">{mode === "quad" ? (quad_points?.length === 4 ? "四角已定位" : `定位${corners[quad_points?.length || 0]}`) : "矩形裁剪"}</span>
    </div> : null}
    <div ref={viewport} className="bag-import-source-viewport" tabIndex={interactive ? 0 : undefined} data-hand={interactive && (hand || space)} aria-disabled={disabled || undefined}
      onPointerDown={start} onPointerMove={move} onPointerUp={end} onPointerCancel={cancel} onLostPointerCapture={cancel}
      onKeyDown={(event) => { if (interactive && loaded && event.code === "Space") { event.preventDefault(); setSpace(true); } }}
      onKeyUp={(event) => { if (event.code === "Space") setSpace(false); }} onBlur={() => setSpace(false)}>
      {image.failed ? <p role="alert">原稿加载失败</p> : null}
      <div ref={frame} className="bag-import-crop-frame" data-selecting={editable && loaded}
        style={{ width, height, left: `calc(50% + ${pan.x}px)`, top: `calc(50% + ${pan.y}px)`, visibility: loaded ? "visible" : "hidden" }}>
        <img key={source} src={source} alt="泡袋原稿" draggable={false}
          style={{ width: quarter ? height : width, height: quarter ? width : height, transform: `translate(-50%, -50%) rotate(${rotation}deg)` }}
          onLoad={(event) => setImage({ source, width: event.currentTarget.naturalWidth, height: event.currentTarget.naturalHeight, loaded: true, failed: false })}
          onError={() => setImage((current) => ({ ...current, loaded: false, failed: true }))} />
        {selection ? <div className="bag-import-crop-rectangle" style={{ left: `${selection.x * 100}%`, top: `${selection.y * 100}%`, width: `${selection.width * 100}%`, height: `${selection.height * 100}%` }} /> : null}
        {quad_points?.length ? <svg className="bag-import-quad-outline" viewBox="0 0 1000 1000" preserveAspectRatio="none" aria-hidden="true">
          <polygon points={quad_points.map((p) => `${p.x * 1000},${p.y * 1000}`).join(" ")} />
        </svg> : null}
        {quad_points?.map((p, index) => <button key={index} type="button" className="bag-import-quad-handle" aria-label={`${corners[index]}定位点`}
          disabled={!editable || !loaded} style={{ left: `${p.x * 100}%`, top: `${p.y * 100}%` }}
          onPointerDown={(event) => {
            if (!editable || !loaded || event.button !== 0) return;
            event.preventDefault(); event.stopPropagation();
            gesture.current = { pointer: event.pointerId, ...coords(event), kind: "point", index, pan };
            viewport.current?.setPointerCapture(event.pointerId);
          }} onKeyDown={(event) => {
            if (!editable || !loaded) return;
            const keys: Record<string, BagImportPoint> = { ArrowLeft: { x: -.001, y: 0 }, ArrowRight: { x: .001, y: 0 }, ArrowUp: { x: 0, y: -.001 }, ArrowDown: { x: 0, y: .001 } };
            const delta = keys[event.key]; if (!delta) return;
            event.preventDefault(); event.stopPropagation();
            onChange?.({ crop: null, quad_points: quad_points.map((point, i) => i === index ? { x: Math.min(1, Math.max(0, point.x + delta.x)), y: Math.min(1, Math.max(0, point.y + delta.y)) } : point) });
          }}>{index + 1}</button>)}
      </div>
    </div>
  </div>;
}
