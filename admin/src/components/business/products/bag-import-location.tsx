import { useState } from "react";
import { Sparkles } from "lucide-react";
import { AlertDialog, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import type { BagImportItem, BagImportPoint } from "@/types";
import { BagImportCropViewer, type BagGeometry } from "./bag-import-crop";
import { bagGeometryWithAutomaticPoints, validBagGeometry } from "./bag-import-helpers";

export function BagImportLocation({ source, rotation, geometry, automaticPoints, automaticError, onClose, onApply }: {
  source: string; rotation: BagImportItem["rotation"]; geometry: BagGeometry;
  automaticPoints: BagImportPoint[] | null; automaticError?: string;
  onClose: () => void; onApply: (geometry: BagGeometry) => void;
}) {
  const [draft, setDraft] = useState<BagGeometry>(() => bagGeometryWithAutomaticPoints(geometry, automaticPoints));
  const [mode, setMode] = useState<"crop" | "quad">(draft.quad_points?.length ? "quad" : "crop");
  const [pendingMode, setPendingMode] = useState<"crop" | "quad" | null>(null);
  const valid = validBagGeometry(draft.crop, draft.quad_points) && (mode !== "quad" || draft.quad_points?.length === 4);
  const outside = draft.quad_points?.some((point) => point.x < 0 || point.x > 1 || point.y < 0 || point.y > 1);
  function switchMode(value: "crop" | "quad") {
    if (value === mode) return;
    if (draft.crop || draft.quad_points?.length) setPendingMode(value);
    else setMode(value);
  }
  return <Dialog open onOpenChange={(open) => { if (!open) onClose(); }}>
    <DialogContent className="bag-import-image-dialog bag-import-location-dialog" aria-describedby={undefined}>
      <DialogHeader><DialogTitle>原稿定位</DialogTitle></DialogHeader>
      <div className="bag-import-image-tools"><Tabs value={mode} onValueChange={(value) => switchMode(value as typeof mode)}><TabsList>
        <TabsTrigger value="crop">矩形裁剪</TabsTrigger><TabsTrigger value="quad">四点定位</TabsTrigger>
      </TabsList></Tabs>
        {mode === "quad" ? <Tooltip><TooltipTrigger asChild><Button size="icon-sm" variant="outline" aria-label="恢复自动定位点" disabled={!automaticPoints}
          onClick={() => setDraft(bagGeometryWithAutomaticPoints({ crop: null, quad_points: null }, automaticPoints))}><Sparkles /></Button></TooltipTrigger><TooltipContent>恢复自动定位点</TooltipContent></Tooltip> : null}
      </div>
      {!automaticPoints && !draft.crop && !draft.quad_points?.length ? <p className="bag-import-warning" role="status">{automaticError ? `${automaticError}；` : "当前任务暂无自动定位点；"}请重新生成以获取自动定位点</p> : null}
      <div className="bag-import-location-body"><BagImportCropViewer source={source} rotation={rotation} crop={draft.crop} quad_points={draft.quad_points} mode={mode} selecting onChange={setDraft} /></div>
      <p className="form-error" role={!valid ? "alert" : undefined} style={{ visibility: valid ? "hidden" : "visible" }}>{!valid ? outside ? "定位点越界，请将四角调整到原图内" : draft.quad_points?.length !== 4 ? "请完成四角定位" : "四角不能交叉或重叠，请调整定位" : null}</p>
      <DialogFooter><Button variant="outline" onClick={onClose}>取消</Button><Button disabled={!valid} onClick={() => { onApply(draft); onClose(); }}>应用定位</Button></DialogFooter>
      <AlertDialog open={!!pendingMode} onOpenChange={(open) => { if (!open) setPendingMode(null); }}><AlertDialogContent>
        <AlertDialogHeader><AlertDialogTitle>切换定位模式？</AlertDialogTitle><AlertDialogDescription>切换将清除当前裁剪或四角定位。</AlertDialogDescription></AlertDialogHeader>
        <AlertDialogFooter><AlertDialogCancel>保留当前</AlertDialogCancel><Button onClick={() => { setDraft({ crop: null, quad_points: null }); setMode(pendingMode!); setPendingMode(null); }}>切换并清除</Button></AlertDialogFooter>
      </AlertDialogContent></AlertDialog>
    </DialogContent>
  </Dialog>;
}
