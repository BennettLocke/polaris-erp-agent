import { mkdir } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";

const presets = {
  desktop: { width: 1440, height: 900, dpr: 1 },
  mobile: { width: 390, height: 844, dpr: 2 },
};

const help = `用法：npm run ui:snap -- --url <http(s)://地址> [选项]
  --preset desktop（默认 1440×900 @1x）或 mobile（390×844 @2x）
  --out <PNG 路径>（默认 /tmp/ui-snap/<preset>-<时间戳>.png）
  --width <宽> --height <高> --dpr <倍率> --full-page（整页）
  --wait-selector <CSS> --wait-ms <默认 400> --timeout-ms <默认 15000>
  --allow-console-error（允许控制台错误及未捕获异常） --allow-overflow（允许横向溢出）
  --json（机器可读摘要） --help（显示帮助）
需已有 Playwright 和 Chromium，可指定 SJAGENT_PLAYWRIGHT_PATH 和
PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH 或 CHROME_PATH。截图仍需目视验收。
示例：
  npm run ui:snap -- --url http://localhost:5173
  npm run ui:snap -- --url http://localhost:5173 --preset mobile --out /tmp/mobile.png --json`;

export function parseOptions(args) {
  const string = { type: "string" };
  const flag = { type: "boolean" };
  const { values: v } = parseArgs({ args, options: {
    url: string, preset: string, out: string, width: string, height: string, dpr: string,
    "wait-selector": string, "wait-ms": string, "timeout-ms": string, "full-page": flag,
    "allow-console-error": flag, "allow-overflow": flag, json: flag, help: flag,
  } });
  if (v.help) return v;
  if (!/^https?:\/\/[^/\s]/i.test(v.url) || !URL.canParse(v.url)) {
    throw new Error("--url 必填，仅支持 http:// 或 https:// 地址");
  }
  const preset = v.preset ?? "desktop";
  if (!Object.hasOwn(presets, preset)) throw new Error("--preset 仅支持 desktop 或 mobile");
  const defaults = presets[preset];
  function number(key, fallback) {
    if (v[key] === undefined) return fallback;
    const value = Number(v[key]);
    const valid = key === "dpr" ? Number.isFinite(value) : Number.isSafeInteger(value);
    if (!v[key].trim() || !valid || (key === "wait-ms" ? value < 0 : value <= 0)) {
      throw new Error(`--${key} 数值无效`);
    }
    return value;
  }
  return {
    ...v, preset, out: resolve(v.out ?? `/tmp/ui-snap/${preset}-${Date.now()}.png`),
    width: number("width", defaults.width), height: number("height", defaults.height),
    dpr: number("dpr", defaults.dpr), waitMs: number("wait-ms", 400),
    timeoutMs: number("timeout-ms", 15000),
  };
}

export async function launchBrowser() {
  const require = createRequire(import.meta.url);
  const { chromium } = require(process.env.SJAGENT_PLAYWRIGHT_PATH || "playwright");
  return chromium.launch({
    headless: true,
    executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH || process.env.CHROME_PATH || undefined,
  });
}

function measureOverflow() {
  const { scrollWidth } = document.documentElement;
  const { innerWidth } = window;
  const overflow = scrollWidth > innerWidth + 1;
  const elements = [];
  if (overflow) {
    for (const el of document.querySelectorAll("body, body *")) {
      const { left, right, width } = el.getBoundingClientRect();
      if (right <= innerWidth + 1 && left >= -1) continue;
      const classes = [...el.classList].slice(0, 3).map(c => "." + c).join("");
      const selector = el.localName + (el.id ? "#" + el.id : "") + classes;
      elements.push({ selector, left, right, width });
      if (elements.length === 10) break;
    }
  }
  return { overflow, scrollWidth, innerWidth, elements };
}

export function passes(options, { consoleErrors, pageErrors, overflow }) {
  return (!!options["allow-console-error"] || !(consoleErrors.length || pageErrors.length)) &&
    (!!options["allow-overflow"] || !overflow);
}

async function capture(options) {
  const { url, out, preset, width, height, dpr } = options;
  const browser = await launchBrowser();
  try {
    const page = await browser.newPage({ viewport: { width, height }, deviceScaleFactor: dpr });
    page.setDefaultTimeout(options.timeoutMs);
    const consoleErrors = [];
    const pageErrors = [];
    page.on("console", msg => {
      if (msg.type() === "error") consoleErrors.push(msg.text());
    });
    page.on("pageerror", error => pageErrors.push(error.message));
    await page.goto(url, { waitUntil: "domcontentloaded" });
    if (options["wait-selector"]) await page.waitForSelector(options["wait-selector"]);
    await page.waitForTimeout(options.waitMs);
    const layout = await page.evaluate(measureOverflow);
    await mkdir(dirname(out), { recursive: true });
    await page.screenshot({ path: out, type: "png", fullPage: options["full-page"] });
    const result = { url, out, preset, width, height, dpr, ...layout, consoleErrors, pageErrors,
      consoleErrorCount: consoleErrors.length, pageErrorCount: pageErrors.length };
    return { ok: passes(options, result), ...result };
  } finally {
    await browser.close();
  }
}

async function main(args) {
  try {
    const options = parseOptions(args);
    if (options.help) return console.log(help);
    const result = await capture(options);
    if (options.json) {
      console.log(JSON.stringify(result));
    } else {
      console.log(`${result.ok ? "PASS" : "FAIL"} ${result.out}`);
      console.log(`console.error: ${result.consoleErrorCount}, pageerror: ${result.pageErrorCount}, 横向溢出: ${result.overflow}`);
      for (const error of [...result.consoleErrors, ...result.pageErrors]) console.log(error);
      if (result.overflow) console.table(result.elements);
    }
    if (!result.ok) process.exitCode = 1;
  } catch (error) {
    if (args.includes("--json")) console.log(JSON.stringify({ ok: false, error: error.message }));
    else console.error(error.message, "\n运行 --help 查看用法");
    process.exitCode = 2;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await main(process.argv.slice(2));
}
