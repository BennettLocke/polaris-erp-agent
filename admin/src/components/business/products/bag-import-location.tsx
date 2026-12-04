import { useState, type ReactNode } from "react";
import { Sparkles, Undo2 } from "lucide-react";
import { AlertDialog, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import type { BagImportItem, BagImportPoint } from "@/types";
import { BagImportCropViewer, type BagGeometry } from "./bag-import-crop";
import { validBagGeometry } from "./bag-import-helpers";

export function BagImportLocation({ source, rotation, geometry, mode, automaticPoints, automaticError, disabled, onChange, onModeChange, onUndo, canUndo, tools }: {
  source: string; rotation: BagImportItem["rotation"]; geometry: BagGeometry; mode: "crop" | "quad";
  automaticPoints: BagImportPoint[] | null; automaticError?: string; disabled: boolean;
  onChange: (geometry: BagGeometry) => void; onModeChange: (mode: "crop" | "quad") => void;
  onUndo: () => void; canUndo: boolean; tools?: ReactNode;
}) {
  const [pendingMode, setPendingMode] = useState<"crop" | "quad" | null>(null);
  const [pendingRestore, setPendingRestore] = useState(false);
  const valid = validBagGeometry(geometry.crop, geometry.quad_points) && (mode !== "quad" || geometry.quad_points?.length === 4);
  const outside = geometry.quad_points?.some((point) => point.x < 0 || point.x > 1 || point.y < 0 || point.y > 1);
  function switchMode(value: "crop" | "quad") {
    if (disabled || value === mode) return;
    if (geometry.crop || geometry.quad_points?.length) setPendingMode(value);
    else onModeChange(value);
  }
  return <div className="bag-import-inline-location">
      {!disabled ? <div className="bag-import-image-tools"><Tabs value={mode} onValueChange={(value) => switchMode(value as typeof mode)}><TabsList>
        <TabsTrigger value="quad">四点定位</TabsTrigger><TabsTrigger value="crop">矩形裁剪</TabsTrigger>
      </TabsList></Tabs>
        <Tooltip><TooltipTrigger asChild><Button size="icon-sm" variant="outline" aria-label="恢复自动定位点" disabled={!automaticPoints}
          onClick={() => {
            if (geometry.crop) { setPendingRestore(true); setPendingMode("quad"); }
            else { onModeChange("quad"); onChange({ crop: null, quad_points: automaticPoints!.map((point) => ({ ...point })) }); }
          }}><Sparkles /></Button></TooltipTrigger><TooltipContent>恢复自动定位点</TooltipContent></Tooltip>
        <Tooltip><TooltipTrigger asChild><Button size="icon-sm" variant="outline" aria-label="撤销本次定位修改" disabled={!canUndo} onClick={onUndo}><Undo2 /></Button></TooltipTrigger><TooltipContent>撤销本次定位修改</TooltipContent></Tooltip>
        {tools}
      </div> : null}
      <BagImportCropViewer source={source} rotation={rotation} crop={geometry.crop} quad_points={geometry.quad_points} mode={mode}
        selecting focusOnLoad focusKey={JSON.stringify(automaticPoints)} readOnly={disabled} onChange={disabled ? undefined : onChange} />
      {!disabled ? <p className="form-error bag-import-geometry-error" role={!valid ? "alert" : undefined} style={{ visibility: valid ? "hidden" : "visible" }}>{!valid ? outside ? "定位点越界，请将四角调整到原图内" : !automaticPoints && !geometry.quad_points?.length ? automaticError || "暂无自动定位点，可手动选四点或重新生成" : geometry.quad_points?.length !== 4 ? "请完成四角定位" : "四角不能交叉或重叠，请调整定位" : null}</p> : null}
      <AlertDialog open={!!pendingMode} onOpenChange={(open) => { if (!open) { setPendingMode(null); setPendingRestore(false); } }}><AlertDialogContent>
        <AlertDialogHeader><AlertDialogTitle>切换定位模式？</AlertDialogTitle><AlertDialogDescription>切换将清除当前裁剪或四角定位。</AlertDialogDescription></AlertDialogHeader>
        <AlertDialogFooter><AlertDialogCancel>保留当前</AlertDialogCancel><Button disabled={disabled || (pendingRestore && !automaticPoints)} onClick={() => {
          onChange({ crop: null, quad_points: pendingRestore ? automaticPoints!.map((point) => ({ ...point })) : null });
          onModeChange(pendingMode!); setPendingMode(null); setPendingRestore(false);
        }}>切换并清除</Button></AlertDialogFooter>
      </AlertDialogContent></AlertDialog>
  </div>;
}
