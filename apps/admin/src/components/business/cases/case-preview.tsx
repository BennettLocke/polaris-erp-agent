import { useEffect, useRef, useState } from "react";
import { ChevronLeft, ChevronRight, Copy, Download, Maximize, Minimize, RotateCcw, ZoomIn, ZoomOut } from "lucide-react";
import type { CaseItem } from "@/api";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { IconButton } from "./case-controls";

type Props = {
  item?: Pick<CaseItem, "title" | "url"> & Partial<Pick<CaseItem, "code" | "category_name">>;
  position: number;
  total: number;
  move: (step: number) => void;
  close: () => void;
  error?: string;
};

export function CasePreview({ item, position, total, move, close, error }: Props) {
  const [wide, setWide] = useState(false);
  return (
    <Dialog open onOpenChange={open => { if (!open) close(); }}>
      <DialogContent className="case-preview" data-wide={wide} onKeyDown={event => {
        if (!item) return;
        if (event.key === "ArrowLeft" && position > 1) move(-1);
        if (event.key === "ArrowRight" && position < total) move(1);
      }}>
        <DialogHeader>
          <DialogTitle className="case-truncate" title={item?.title}>{item?.title ?? "案例预览"}</DialogTitle>
          <DialogDescription className="case-truncate">
            {item && [item.code || "保存前预览", item.category_name, position + " / " + total].filter(Boolean).join(" · ")}
          </DialogDescription>
        </DialogHeader>
        {item ? <Viewer key={item.url} item={item} position={position} total={total} move={move}
          wide={wide} toggle={() => setWide(!wide)} /> :
          <div className="case-empty">{error || "加载中…"}</div>}
      </DialogContent>
    </Dialog>
  );
}

const origin = { x: 0, y: 0, scale: 1 };

function Viewer({ item, position, total, move, wide, toggle }: Required<Pick<Props, "item" | "position" | "total" | "move">>
  & { wide: boolean; toggle: () => void }) {
  const image = useRef<HTMLImageElement>(null);
  const stage = useRef<HTMLDivElement>(null);
  const drag = useRef<{ x: number; y: number; id: number } | null>(null);
  const [view, setView] = useState(origin);
  const [loaded, setLoaded] = useState(false);
  const [status, setStatus] = useState("");

  function zoom(delta: number) {
    setView(prev => {
      const scale = Math.min(8, Math.max(1, prev.scale + delta));
      if (scale === 1) return origin;
      return { scale, x: prev.x * (scale - 1) / (prev.scale - 1 || 1), y: prev.y * (scale - 1) / (prev.scale - 1 || 1) };
    });
  }

  useEffect(() => {
    const node = stage.current!;
    function wheel(event: WheelEvent) {
      event.preventDefault();
      zoom(event.deltaY < 0 ? 0.25 : -0.25);
    }
    node.addEventListener("wheel", wheel, { passive: false });
    return () => node.removeEventListener("wheel", wheel);
  }, []);

  async function copy() {
    if (!navigator.clipboard?.write || !window.ClipboardItem) return setStatus("浏览器不支持复制图片，请下载");
    try {
      const source = image.current!;
      const canvas = document.createElement("canvas");
      canvas.width = source.naturalWidth;
      canvas.height = source.naturalHeight;
      canvas.getContext("2d")!.drawImage(source, 0, 0);
      const png = new Promise<Blob>((resolve, reject) => canvas.toBlob(blob => blob ? resolve(blob) : reject(), "image/png"));
      await navigator.clipboard.write([new ClipboardItem({ "image/png": png })]);
      setStatus("图片已复制");
    } catch {
      setStatus("复制失败，请检查剪贴板权限或下载图片");
    }
  }

  return (
    <>
      <div ref={stage} className="case-stage" data-pannable={view.scale > 1}
        onDoubleClick={() => view.scale === 1 ? zoom(1) : setView(origin)}
        onPointerDown={e => {
          if (view.scale <= 1 || e.button !== 0) return;
          e.currentTarget.setPointerCapture(e.pointerId);
          drag.current = { id: e.pointerId, x: e.clientX - view.x, y: e.clientY - view.y };
        }}
        onLostPointerCapture={() => { drag.current = null; }}
        onPointerMove={e => {
          const start = drag.current;
          if (!start || start.id !== e.pointerId) return;
          const clamp = (n: number, size: number) => {
            const bound = size * (view.scale - 1) / 2;
            return Math.max(-bound, Math.min(bound, n));
          };
          setView({ scale: view.scale,
            x: clamp(e.clientX - start.x, e.currentTarget.clientWidth),
            y: clamp(e.clientY - start.y, e.currentTarget.clientHeight) });
        }}>
        <img ref={image} src={item.url} alt={item.title} draggable={false} onLoad={() => setLoaded(true)}
          onError={() => setStatus("图片加载失败")}
          style={{ transform: "translate(" + view.x + "px," + view.y + "px) scale(" + view.scale + ")" }} />
      </div>
      <div className="case-preview-actions">
        <IconButton title="上一张" disabled={position <= 1} onClick={() => move(-1)}><ChevronLeft /></IconButton>
        <IconButton title="缩小" disabled={view.scale <= 1} onClick={() => zoom(-0.25)}><ZoomOut /></IconButton>
        <span>{view.scale * 100}%</span>
        <IconButton title="放大" disabled={view.scale >= 8} onClick={() => zoom(0.25)}><ZoomIn /></IconButton>
        <IconButton title="重置" onClick={() => setView(origin)}><RotateCcw /></IconButton>
        <IconButton title="复制图片" disabled={!loaded} onClick={copy}><Copy /></IconButton>
        <IconButton title="下载 JPG" asChild><a href={item.url} download={[item.code, item.title].filter(Boolean).join("-") + ".jpg"}><Download /></a></IconButton>
        <IconButton title={wide ? "退出全屏" : "全屏查看"} onClick={toggle}>{wide ? <Minimize /> : <Maximize />}</IconButton>
        <IconButton title="下一张" disabled={position >= total} onClick={() => move(1)}><ChevronRight /></IconButton>
      </div>
      {status && <div className="case-preview-status" role="status">{status}</div>}
    </>
  );
}
