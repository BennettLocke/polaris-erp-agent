import { useEffect, useRef, useState, type PointerEvent } from "react";
import type { BagImportCrop, BagImportItem } from "@/types";
import { normalizedBagCrop } from "./bag-import-helpers";

export function BagImportCropViewer({ source, rotation, crop, selecting = false, onCrop }: {
  source: string;
  rotation: BagImportItem["rotation"];
  crop: BagImportCrop | null;
  selecting?: boolean;
  onCrop?: (crop: BagImportCrop | null) => void;
}) {
  const viewport = useRef<HTMLDivElement>(null);
  const start = useRef<{ x: number; y: number; pointer: number } | null>(null);
  const [size, setSize] = useState({ width: 1, height: 1 });
  const [image, setImage] = useState({ width: 1, height: 1, loaded: false, failed: false });
  const [drawing, setDrawing] = useState<BagImportCrop | null>(null);
  useEffect(() => {
    const node = viewport.current;
    if (!node) return;
    const observer = new ResizeObserver(([entry]) => setSize({ width: entry.contentRect.width, height: entry.contentRect.height }));
    observer.observe(node);
    return () => observer.disconnect();
  }, []);
  useEffect(() => {
    setImage({ width: 1, height: 1, loaded: false, failed: false });
    start.current = null;
    setDrawing(null);
  }, [source]);
  const quarterTurn = rotation === 90 || rotation === 270;
  const ratio = quarterTurn ? image.height / image.width : image.width / image.height;
  const width = Math.max(1, Math.min(size.width, size.height * ratio));
  const height = width / ratio;
  const selection = drawing || crop;
  function point(event: PointerEvent<HTMLDivElement>) { return { x: event.clientX, y: event.clientY }; }
  function cancel() { start.current = null; setDrawing(null); }
  return (
    <div ref={viewport} className="bag-import-source-viewport">
      {image.failed ? <p role="alert">原稿加载失败</p> : null}
      <div className="bag-import-crop-frame" data-selecting={selecting && image.loaded}
        style={{ width, height, visibility: image.loaded ? "visible" : "hidden" }}
        onPointerDown={(event) => {
          if (!selecting || !image.loaded || event.button !== 0) return;
          event.preventDefault();
          start.current = { ...point(event), pointer: event.pointerId };
          event.currentTarget.setPointerCapture(event.pointerId);
          setDrawing(null);
        }}
        onPointerMove={(event) => {
          if (start.current?.pointer !== event.pointerId) return;
          setDrawing(normalizedBagCrop(start.current, point(event), event.currentTarget.getBoundingClientRect()));
        }}
        onPointerUp={(event) => {
          if (start.current?.pointer !== event.pointerId) return;
          const next = normalizedBagCrop(start.current, point(event), event.currentTarget.getBoundingClientRect());
          cancel();
          if (next) onCrop?.(next);
          event.currentTarget.releasePointerCapture(event.pointerId);
        }} onPointerCancel={cancel} onLostPointerCapture={cancel}>
        <img key={source} src={source} alt="泡袋原稿" draggable={false}
          style={{ width: quarterTurn ? height : width, height: quarterTurn ? width : height, transform: `translate(-50%, -50%) rotate(${rotation}deg)` }}
          onLoad={(event) => setImage({ width: event.currentTarget.naturalWidth, height: event.currentTarget.naturalHeight, loaded: true, failed: false })}
          onError={() => setImage((current) => ({ ...current, loaded: false, failed: true }))} />
        {selection ? <div className="bag-import-crop-rectangle" style={{ left: `${selection.x * 100}%`, top: `${selection.y * 100}%`, width: `${selection.width * 100}%`, height: `${selection.height * 100}%` }} /> : null}
      </div>
    </div>
  );
}
