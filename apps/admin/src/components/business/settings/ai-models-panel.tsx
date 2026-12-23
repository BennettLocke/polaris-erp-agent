import { useEffect, useRef, useState } from "react";
import {
  CheckCircle2,
  Cpu,
  ExternalLink,
  ImageUpscale,
  KeyRound,
  Loader2,
  LockKeyhole,
  ScanText,
  ScanEye,
  Play,
  Pencil,
  Trash2,
} from "lucide-react";
import { request } from "@/api";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import "./ai-models.css";

const providers = {
  ark: { name: "火山方舟", label: "豆包视觉理解", console: "https://ark.volcengine.com/region:cn-beijing/apikey" },
  mediakit: {
    name: "AI MediaKit",
    label: "图像处理",
    console: "https://console.volcengine.com/imp/ai-mediakit/settings",
  },
};
type Provider = keyof typeof providers;
const tools = {
  vision: { provider: "ark", name: "图片理解", icon: ScanEye },
  ocr: { provider: "mediakit", name: "文字识别与定位", icon: ScanText },
  upscale: { provider: "mediakit", name: "高清放大", icon: ImageUpscale },
} as const;
type Tool = keyof typeof tools;
type Outcome = { outcome: string; message: string; created_at: string };
type Connection = {
  model_id: string;
  revision: number;
  configured: boolean;
  updated_at: string;
  tests: Partial<Record<Tool, Outcome>>;
};
type Snapshot = {
  business_model: string;
  connections: Record<Provider, Connection>;
  events: (Outcome & { actor_name: string; operation: Tool | "save" | "clear"; provider: Provider })[];
};
type Modal = { provider: Provider; action: "save" | "clear" } | { provider: Provider; action: "test"; tool: Tool };
const url = "/api/settings/ai-models";
const providerKeys = Object.keys(providers) as Provider[];
const toolKeys = Object.keys(tools) as Tool[];

function ConnectionDialog({
  modal,
  config,
  close,
  finished,
}: {
  modal: Modal;
  config: Connection;
  close: () => void;
  finished: (notice: string, bad: boolean) => void;
}) {
  const { provider, action } = modal;
  const meta = providers[provider];
  const [model, setModel] = useState(config.model_id);
  const [key, setKey] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const lock = useRef(false);
  const isTest = modal.action === "test";
  const clearing = action === "clear";
  const saving = action === "save";
  const title = isTest ? "测试" + tools[modal.tool].name : clearing ? "清除密钥" : "配置" + meta.name;
  const invalid =
    saving && ((!key.trim() && model.trim() === config.model_id) || (provider === "ark" && !model.trim()));

  async function submit() {
    if (lock.current || invalid) return;
    lock.current = true;
    setBusy(true);
    setError("");
    const body =
      modal.action === "test"
        ? { tool: modal.tool, confirm_cost: true }
        : clearing
          ? { confirm_clear: true }
          : { model_id: model.trim(), api_key: key.trim() };
    try {
      const response = await request<Outcome>(url + "/" + provider, {
        method: "POST",
        body: JSON.stringify({ ...body, action, revision: config.revision }),
      });
      finished(
        (isTest ? title : meta.name) + " · " + (isTest ? response.message : clearing ? "密钥已清除" : "配置已保存"),
        isTest && response.outcome !== "passed",
      );
    } catch (e) {
      setError((e instanceof Error ? e.message : "请求异常") + "。请刷新后核对结果。");
    } finally {
      lock.current = false;
      setBusy(false);
    }
  }
  return (
    <Dialog
      open
      onOpenChange={(v) => {
        if (!v && !busy) close();
      }}
    >
      <DialogContent
        className="ai-model-dialog"
        showCloseButton={!busy}
        onPointerDownOutside={(e) => e.preventDefault()}
      >
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>
            {isTest
              ? meta.name + " · " + (provider === "ark" ? config.model_id : modal.tool === "ocr" ? "OCR" : "2 倍放大")
              : clearing
                ? meta.name + " · " + meta.label
                : meta.label + " · 仅供设计助手使用"}
          </DialogDescription>
        </DialogHeader>
        {saving && (
          <>
            {provider === "ark" && (
              <label>
                视觉模型 ID 或接入点 ID
                <Input
                  autoComplete="off"
                  value={model}
                  maxLength={128}
                  placeholder="doubao-… 或 ep-…"
                  disabled={busy}
                  onChange={(e) => setModel(e.target.value)}
                />
              </label>
            )}
            <label>
              {meta.name} API Key
              <Input
                type="password"
                autoComplete="new-password"
                value={key}
                disabled={busy}
                maxLength={1024}
                placeholder={config.configured ? "已保存，留空保持不变" : "尚未配置"}
                onChange={(e) => setKey(e.target.value)}
              />
            </label>
            <a href={meta.console} target="_blank" rel="noopener noreferrer">
              前往{meta.name}管理密钥 <ExternalLink size={14} />
            </a>
          </>
        )}
        {clearing && (
          <p>
            清除后，{provider === "ark" ? "图片理解" : "文字识别和高清放大"}
            将无法调用。此操作不会注销供应商平台上的密钥。
          </p>
        )}
        {isTest && <p>将用火山引擎公开示例图发起一次真实请求，可能产生费用。不会上传客户图片。</p>}
        {error && (
          <div role="alert" className="form-error">
            {error}
          </div>
        )}
        <DialogFooter>
          <Button variant="outline" onClick={close} disabled={busy}>
            取消
          </Button>
          <Button
            variant={clearing ? "destructive" : "default"}
            onClick={() => void submit()}
            disabled={busy || invalid}
          >
            {busy && <Loader2 className="ai-model-spin" />}
            {busy ? "处理中…" : isTest ? "确认测试" : clearing ? "确认清除" : "保存配置"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export function AiModelsPanel({ isAdmin }: { isAdmin: boolean }) {
  const [data, setData] = useState<Snapshot | null>(null);
  const [modal, setModal] = useState<Modal | null>(null);
  const [notice, setNotice] = useState<{ text: string; bad: boolean } | null>(null);
  const [error, setError] = useState("");
  const [refresh, setRefresh] = useState(0);
  useEffect(() => {
    if (!isAdmin) return;
    const ctrl = new AbortController();
    request<Snapshot>(url, { signal: ctrl.signal })
      .then((d) => {
        if (!ctrl.signal.aborted) setData(d);
      })
      .catch((e) => {
        if (!ctrl.signal.aborted) setError(e instanceof Error ? e.message : "无法读取模型配置");
      });
    return () => ctrl.abort();
  }, [isAdmin, refresh]);
  if (!isAdmin) return <p>只有管理员可以管理 AI 模型。</p>;
  function finished(text: string, bad: boolean) {
    setModal(null);
    setNotice({ text, bad });
    setData(null);
    setRefresh((v) => v + 1);
  }
  return (
    <div className="ai-models">
      {notice && (
        <div role="status" className={notice.bad ? "form-error" : "form-success"}>
          {notice.text}
        </div>
      )}
      {error ? (
        <div role="alert" className="form-error">
          {error}
        </div>
      ) : !data ? (
        <div role="status">正在读取配置…</div>
      ) : (
        <>
          <section className="ai-business">
            <Cpu size={19} />
            <div>
              <h3>业务模型</h3>
              <small>工作台 · 礼盒识别</small>
            </div>
            <strong>{data.business_model || "未配置"}</strong>
            <span>
              <LockKeyhole size={14} />
              只读
            </span>
          </section>
          <section className="ai-design">
            <h3>Illustrator 设计助手</h3>
            {providerKeys.map((id) => {
              const p = providers[id],
                c = data.connections[id];
              return (
                <section key={id} className="ai-provider" aria-label={p.name}>
                  <div className="ai-provider-heading">
                    <div>
                      <h4>{p.name}</h4>
                      <span className={"ai-model-state " + (c.configured ? "ok" : "")}>
                        {c.configured ? <CheckCircle2 size={14} /> : <KeyRound size={14} />}
                        {c.configured ? "密钥已保存" : "待配置"}
                      </span>
                    </div>
                    <div>
                      {c.configured && (
                        <Button
                          size="icon-sm"
                          variant="ghost"
                          title="清除密钥"
                          aria-label={"清除" + p.name + "密钥"}
                          onClick={() => setModal({ provider: id, action: "clear" })}
                        >
                          <Trash2 />
                        </Button>
                      )}
                      <Button
                        size="sm"
                        variant="outline"
                        aria-label={"配置" + p.name}
                        onClick={() => setModal({ provider: id, action: "save" })}
                      >
                        {c.configured ? <Pencil /> : <KeyRound />}配置
                      </Button>
                    </div>
                  </div>
                  {toolKeys
                    .filter((k) => tools[k].provider === id)
                    .map((k) => {
                      const tool = tools[k],
                        Icon = tool.icon,
                        result = c.tests[k];
                      return (
                        <div key={k} className="ai-tool">
                          <div>
                            <Icon size={18} />
                            <div>
                              <b>{tool.name}</b>
                              <small>
                                {k === "vision"
                                  ? c.model_id || "豆包视觉模型未指定"
                                  : k === "ocr"
                                    ? "OCR · 文字、坐标、置信度"
                                    : "超分辨率 · 2 倍测试"}
                              </small>
                            </div>
                          </div>
                          <span
                            className={
                              "ai-model-state " +
                              (!result
                                ? ""
                                : result.outcome === "passed"
                                  ? "ok"
                                  : result.outcome === "running"
                                    ? ""
                                    : "warn")
                            }
                          >
                            {result ? result.message : c.configured ? "待测试" : "未测试"}
                            {result && <small>{result.created_at}</small>}
                          </span>
                          <Button
                            size="sm"
                            variant="outline"
                            disabled={!c.configured || result?.outcome === "running"}
                            aria-label={"测试" + tool.name}
                            onClick={() => setModal({ provider: id, action: "test", tool: k })}
                          >
                            <Play />
                            测试
                          </Button>
                        </div>
                      );
                    })}
                </section>
              );
            })}
          </section>
          <section className="ai-history">
            <h3>最近操作</h3>
            {!data.events.length ? (
              <small>暂无操作记录</small>
            ) : (
              data.events.map((e, i) => (
                <div className="ai-event" key={i}>
                  <time>{e.created_at}</time>
                  <span>{e.actor_name}</span>
                  <span>
                    {providers[e.provider].name} ·{" "}
                    {e.operation === "save"
                      ? "保存配置"
                      : e.operation === "clear"
                        ? "清除密钥"
                        : tools[e.operation].name}
                  </span>
                  <span>{e.message}</span>
                </div>
              ))
            )}
          </section>
          {modal && (
            <ConnectionDialog
              modal={modal}
              config={data.connections[modal.provider]}
              close={() => setModal(null)}
              finished={finished}
            />
          )}
        </>
      )}
    </div>
  );
}
