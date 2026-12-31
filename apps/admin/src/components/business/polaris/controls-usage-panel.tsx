import { useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Switch } from "@/components/ui/switch";
import { updateConsoleControl, type ConsoleControlItem } from "./types";

export function ChannelSwitch({ control, name }: { control: ConsoleControlItem; name: string }) {
  const [nextPaused, setNextPaused] = useState<boolean | null>(null);
  const inbound = control.channel === "external_inbound";
  const client = useQueryClient();
  const change = useMutation({
    mutationFn: updateConsoleControl,
    onSuccess: () => client.invalidateQueries({ queryKey: ["agent-console", "overview"] }),
  });
  return (
    <>
      <div className="pac-toolbar-group">
        {change.error && <span role="alert">{change.error.message}</span>}
        <span>{inbound ? (control.paused ? "入站已暂停" : "入站通道") : control.paused ? "已急停" : "通道开关"}</span>
        <Switch
          checked={!control.paused}
          disabled={change.isPending}
          aria-label={name + (inbound ? "入站通道" : "通道开关")}
          onCheckedChange={(checked) => setNextPaused(!checked)}
        />
      </div>
      <AlertDialog open={nextPaused !== null} onOpenChange={(open) => !open && setNextPaused(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {nextPaused ? "暂停" : "恢复"}{name}{inbound && "入站通道"}？
            </AlertDialogTitle>
            <AlertDialogDescription>
              {nextPaused ? control.description : "恢复后立即按原有权限策略处理新请求。"}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel className="whitespace-nowrap shrink-0">取消</AlertDialogCancel>
            <AlertDialogAction
              className="whitespace-nowrap shrink-0"
              onClick={() => change.mutate({ channel: control.channel, paused: Boolean(nextPaused) })}
            >
              {nextPaused ? "确认紧急暂停" : "确认恢复通道"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}
