// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { PolarisPage } from "../src/PolarisPage";

const reminder = (name, scope) => ({
  config: {
    target_group: name, scope, enabled: true, formal: true, proved: true, revision: 1, skip: [],
    slots: { evening: { time: "18:00", enabled: true }, night: { time: "23:30", enabled: true }, morning: { time: "09:30", enabled: true } },
  },
  runs: [], env: { ready: true },
});
const purchase = {
  device: { station: "one", online_status: "online", reminderCycle: true, bagSilkscreenReminder: true },
  today: { total: 3, sent: 2, failed: 0, review: 1 }, jobs: [], center: { cases: [] },
  discovery: { groups: [] }, rooms: [], now: 100,
  workReminder: reminder("礼盒群", "all"), bagReminder: reminder("提袋群", "bag_only"),
  qianniuPrintReminder: { config: { enabled: false, target_group: "", note: "" }, groups: [], runs: [] },
};
const overview = {
  channels: [{ key: "external_inbound", name: "智能体客户端" }],
  controls: [{ channel: "external_inbound", paused: false }],
};
let root, host, client, posts;
beforeEach(() => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  posts = [];
  vi.stubGlobal("confirm", vi.fn(() => true));
  vi.stubGlobal("fetch", async (path, options) => {
    if (options.body) posts.push([path, JSON.parse(options.body)]);
    const routes = {
      "/api/agent-console/overview": { code: 0, data: overview },
      "/api/agent-console/controls": { code: 0, data: {} },
      "/api/polaris/purchase": purchase,
      "/api/polaris/overview": { devices: [{ station: "one", minutes: 5, revision: 1, seen: 100 }], now: 100, history: [] },
      "/api/polaris/releases": { stations: [] },
      "/api/polaris/rules": {},
    };
    return { ok: !!routes[path], json: async () => routes[path] };
  });
});
afterEach(() => {
  act(() => root.unmount());
  client.clear();
  host.remove();
  vi.unstubAllGlobals();
});
async function flush(action) {
  await act(async () => { action(); });
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 10)); });
}
async function open(url = "/admin/polaris?x=1") {
  history.replaceState({}, "", url);
  await flush(() => root.render(<QueryClientProvider client={client}><PolarisPage /></QueryClientProvider>));
}
const click = element => flush(() => element.click());
const button = name => [...document.querySelectorAll("button")].find(el => el.textContent === name);
async function change(hash) {
  await flush(() => {
    history.replaceState({}, "", location.pathname + location.search + hash);
    window.dispatchEvent(new HashChangeEvent("hashchange"));
  });
}
const selected = () => host.querySelector(".pac-client-tabs [aria-pressed=true]")?.textContent;

test("four shortcuts and the main button open the intended panel and return to overview", async () => {
  await open();
  expect(host.querySelectorAll(".pac-primary-tabs button")).toHaveLength(3);
  for (const [i, label] of ["定时提醒", "消息队列", "千牛清单", "设备与规则"].entries()) {
    await click(host.querySelectorAll(".pac-client-links button")[i]);
    expect(selected()).toBe(label);
    await click(button("← 返回总览"));
    expect(location.hash).toBe("#channels");
    expect(host.querySelector(".pac-client-links")).toBeTruthy();
  }
  await click(button("进入智能体客户端配置 →"));
  expect(location.hash).toBe("#uv");
  expect(host.textContent).not.toMatch(/B\s*(机|工位)/);
});

test.each([["#uv", "礼盒群"], ["#bag-silkscreen", "提袋群"]])("opens %s and protects the active draft", async (hash, name) => {
  await open("/admin/polaris?x=1" + hash);
  expect(host.querySelector(".pac-reminder-card[aria-pressed=true]").textContent).toContain(name);
  expect(host.querySelectorAll(".pac-reminder-card")).toHaveLength(2);
  await click(button("修改群与时段"));
  await click(host.querySelector(".o-check input"));
  confirm.mockReturnValueOnce(false);
  await click(host.querySelector(".pac-reminder-card[aria-pressed=false]"));
  expect(confirm).toHaveBeenCalledWith(expect.stringContaining("未保存"));
  expect(location.hash).toBe(hash);
  expect(host.querySelector(".o-check input").checked).toBe(false);
  await click(host.querySelector(".pac-reminder-card[aria-pressed=false]"));
  expect(location.hash).not.toBe(hash);
  expect(button("修改群与时段")).toBeTruthy();
  expect(posts).toEqual([]);
});

test("purchase alias and hash changes preserve the path and query", async () => {
  await open("/admin/purchase?x=1");
  expect(location.hash).toBe("#purchase");
  expect(selected()).toBe("消息队列");
  for (const [hash, label] of [["#devices","设备与规则"], ["#qianniu-print","千牛清单"], ["#uv","定时提醒"], ["#bag-silkscreen","定时提醒"], ["#purchase","消息队列"]]) {
    await change(hash);
    expect(selected()).toBe(label);
  }
  for (const hash of ["#brain", "#knowledge"]) {
    await change(hash);
    expect(host.querySelector(".pac-subnav [aria-pressed=true]").textContent).toBe(hash === "#brain" ? "权限与能力" : "知识库");
  }
  await change("#controls");
  expect(location.href).toMatch(/\/admin\/purchase\?x=1#channels$/);
});

test("inbound, outgoing queue and customer wait each submit only their own action", async () => {
  await open();
  await click(host.querySelector('[role="switch"]'));
  await click(button("确认紧急暂停"));
  await change("#devices");
  await click(button("暂停队列"));
  await click(host.querySelector(".pl-management summary"));
  await click(button("暂停客服等待规则"));
  expect(posts).toEqual([
    ["/api/agent-console/controls", { channel: "external_inbound", paused: true }],
    ["/api/polaris/purchase", { op: "pause", value: true }],
    ["/api/polaris/rules", { station: "one", minutes: 5, paused: true, base_revision: 1 }],
  ]);
});
