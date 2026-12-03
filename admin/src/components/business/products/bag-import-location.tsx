import { useState } from "react";
import { AlertDialog, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import type { BagImportItem } from "@/types";
import { BagImportCropViewer, type BagGeometry } from "./bag-import-crop";
import { validBagGeometry } from "./bag-import-helpers";

export function BagImportLocation({ source, rotation, geometry, onClose, onApply }: {
  source: string; rotation: BagImportItem["rotation"]; geometry: BagGeometry;
  onClose: () => void; onApply: (geometry: BagGeometry) => void;
}) {
  const [draft, setDraft] = useState<BagGeometry>(geometry);
  const [mode, setMode] = useState<"crop" | "quad">(geometry.quad_points?.length ? "quad" : "crop");
  const [pendingMode, setPendingMode] = useState<"crop" | "quad" | null>(null);
  const valid = validBagGeometry(draft.crop, draft.quad_points);
  function switchMode(value: "crop" | "quad") {
    if (value === mode) return;
    if (draft.crop || draft.quad_points?.length) setPendingMode(value);
    else setMode(value);
  }
  return <Dialog open onOpenChange={(open) => { if (!open) onClose(); }}>
    <DialogContent className="bag-import-image-dialog bag-import-location-dialog" aria-describedby={undefined}>
      <DialogHeader><DialogTitle>原稿定位</DialogTitle></DialogHeader>
      <Tabs value={mode} onValueChange={(value) => switchMode(value as typeof mode)}><TabsList>
        <TabsTrigger value="crop">矩形裁剪</TabsTrigger><TabsTrigger value="quad">四点定位</TabsTrigger>
      </TabsList></Tabs>
      <div className="bag-import-location-body"><BagImportCropViewer source={source} rotation={rotation} crop={draft.crop} quad_points={draft.quad_points} mode={mode} selecting onChange={setDraft} /></div>
      {!valid ? <p className="form-error" role="alert">{draft.quad_points?.length !== 4 ? "请完成四角定位" : "四角不能交叉或重叠，请调整定位"}</p> : null}
      <DialogFooter><Button variant="outline" onClick={onClose}>取消</Button><Button disabled={!valid} onClick={() => { onApply(draft); onClose(); }}>应用定位</Button></DialogFooter>
      <AlertDialog open={!!pendingMode} onOpenChange={(open) => { if (!open) setPendingMode(null); }}><AlertDialogContent>
        <AlertDialogHeader><AlertDialogTitle>切换定位模式？</AlertDialogTitle><AlertDialogDescription>切换将清除当前裁剪或四角定位。</AlertDialogDescription></AlertDialogHeader>
        <AlertDialogFooter><AlertDialogCancel>保留当前</AlertDialogCancel><Button onClick={() => { setDraft({ crop: null, quad_points: null }); setMode(pendingMode!); setPendingMode(null); }}>切换并清除</Button></AlertDialogFooter>
      </AlertDialogContent></AlertDialog>
    </DialogContent>
  </Dialog>;
}
