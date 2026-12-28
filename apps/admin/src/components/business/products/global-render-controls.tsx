import { useEffect, useRef, useState } from "react";
import { History, Upload } from "lucide-react";
import { request } from "@/api";
import { Switch } from "@/components/ui/switch";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import fallback from "./model-render-default.json";
import { lightingId } from "./product-model-sample-id";

export type Profile = typeof fallback & { settings: { reflection: { mode?: string } } };
type State = { revision: number; current: Profile; previous?: Profile; can_edit: boolean };
type Draft = { action: "rollback" | "publish"; profile: Profile };
const path = "/api/product/models/render-profile";
const post = <T,>(body: object) => request<T>(path, { method: "POST", body: JSON.stringify(body) });

export function useGlobalRender() {
  const [state, setState] = useState<State>();
  const [draft, setDraft] = useState<Draft>();
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const file = useRef<HTMLInputElement>(null);
  useEffect(() => {
    const abort = new AbortController();
    request<State>(path, { signal: abort.signal, cache: "no-store" })
      .then(value => { if (!abort.signal.aborted) setState(value); })
      .catch(() => { if (!abort.signal.aborted) setMessage("读取失败，使用内置方案"); });
    return () => abort.abort();
  }, []);

  async function preview(input: File) {
    setBusy(true);
    setMessage("");
    try {
      if (input.size > 65536) throw Error("方案不能超过 64 KB");
      const profile = await post<Profile>({ action: "preview", profile: JSON.parse(await input.text()) });
      setDraft({ action: "publish", profile });
    } catch (error) {
      setMessage(error instanceof SyntaxError ? "请选择有效的 JSON 文件" : (error as Error).message);
    } finally { setBusy(false); }
  }
  async function apply() {
    if (!draft || !state || busy) return;
    setBusy(true);
    try {
      const next = await post<State>({ ...draft, revision: state.revision });
      setState(next);
      window.dispatchEvent(new Event("model-calibration-change"));
      setDraft(undefined);
      setMessage("已应用到全部商品");
    } catch (error) { setMessage((error as Error).message); }
    finally { setBusy(false); }
  }
  const profile = draft?.profile ?? state?.current ?? fallback;
  const { reflection, lights, exposure, view } = (profile as Profile).settings;
  const mode = reflection.mode === "follow" ? "环境跟随" : profile.settings.environment.type === "SoftStudio" ? "均匀柔光" : "摄影棚";
  const shadows = profile.settings.shadows ?? { ...fallback.settings.shadows, enabled: false };
  function adjust(change: Partial<typeof shadows>) {
    setMessage("");
    setDraft({ action: "publish", profile: { ...profile, settings: {
      ...profile.settings, shadows: { ...shadows, ...change },
    } } });
  }
  function bar(ready: boolean, editable = true) {
    return <div className="global-render-controls">
      <strong>{draft ? (draft.action === "rollback" ? "上一版 · 仅预览" : "方案草稿 · 仅预览") : "全局渲染"}</strong>
      <span>{mode} · {lights.length} 灯 · 曝光 {exposure} · 水平 {+view.yaw.toFixed(2)}° · 俯视 {+view.pitch.toFixed(2)}°</span>
      {state?.can_edit && (editable || draft) && <div className="shadow-controls">
        <label><Switch disabled={busy} checked={shadows.enabled} onCheckedChange={enabled => adjust({enabled})} />真实投影</label>
        {shadows.enabled && <>
          <label>浓度 <Input type="range" min={0} max={1} step={.01} disabled={busy}
            value={shadows.opacity} onChange={e => adjust({opacity:e.target.valueAsNumber})} />
            {Math.round(shadows.opacity * 100)}%</label>
          <label>柔边 <Input type="range" min={0} max={16} step={.5} disabled={busy}
            value={shadows.radius} onChange={e => adjust({radius:e.target.valueAsNumber})} />
            {shadows.radius}</label>
          <span>PCF · {shadows.mapSize}</span>
        </>}
      </div>}
      <div role="status">{busy ? "处理中…" : message}</div>
      {state?.can_edit && (editable || draft) && (draft ? <>
        <Button type="button" size="sm" variant="outline" disabled={busy} onClick={() => { setDraft(undefined); setMessage(""); }}>取消</Button>
        <Button type="button" size="sm" disabled={busy || !ready} onClick={apply}>
          {draft.action === "rollback" ? "确认全局恢复" : "应用到全部商品"}
        </Button>
      </> : <>
        <input hidden ref={file} type="file" accept=".json,application/json" aria-label="渲染方案文件"
          onChange={e => { const selected = e.target.files?.[0]; e.target.value = ""; if (selected) void preview(selected); }} />
        <Button type="button" variant="outline" size="sm" disabled={!state.previous || busy} onClick={() => {
          if (state.previous) { setMessage(""); setDraft({ action: "rollback", profile: state.previous }); }
        }}><History />恢复上一版</Button>
        <Button type="button" variant="outline" size="sm" disabled={busy} onClick={() => file.current?.click()}><Upload />导入方案</Button>
      </>)}
    </div>;
  }
  return { profile: profile as Profile, bar, published:state && lightingId(state.current.settings), previewing:!!draft };
}
