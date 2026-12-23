// Run with an embedded box GLB and the index of its lid material. No login or uploads.
const assert = require("node:assert/strict");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const { chromium } = require(process.env.SJAGENT_PLAYWRIGHT_PATH || "playwright");
const admin = path.resolve(__dirname, "../admin");
const profile = require("../apps/admin/src/components/business/products/model-render-default.json");

async function inspect(page, label) {
  const pixels = await page.locator(".product-model-preview-canvas canvas").evaluate(async canvas => {
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    const copy = document.createElement("canvas");
    const w = copy.width = canvas.width, h = copy.height = canvas.height;
    const ctx = copy.getContext("2d");
    ctx.drawImage(canvas, 0, 0);
    const data = ctx.getImageData(0, 0, w, h).data;
    let left = 0, right = 0, edges = 0, hash = 0;
    for (let y = 0; y < h; y += 2) for (let x = 0; x < w; x += 2) {
      const i = (y*w + x)*4;
      if (Math.abs(data[i]-data[0])+Math.abs(data[i+1]-data[1])+Math.abs(data[i+2]-data[2]) < 42) continue;
      if (x < 3 || x >= w-3 || y < 3 || y >= h-3) edges++;
      if (x < w/2) left++; else right++;
      hash = Math.imul(hash ^ data[i], 16777619);
    }
    return { left, right, edges, hash };
  });
  console.log(label, pixels);
  await page.screenshot({ path: path.resolve(admin, ".tmp", label+".png") });
  assert.ok(pixels.left > 200 && pixels.right > 200 && !pixels.edges);
  assert.ok(await page.locator(".wb-layout").evaluate(el => el.scrollWidth <= el.clientWidth + 1));
  return pixels.hash;
}

async function check(browser, origin, file, index, expected) {
  const page = await browser.newPage({ viewport: { width: 1440, height: 920 } });
  const errors = [];
  page.on("pageerror", error => { console.error(error.message); errors.push(error.message); });
  await page.route("**/api/**", route => {
    if (!route.request().url().endsWith("/api/product/models/render-profile") || route.request().method() !== "GET") {
      errors.push("Unexpected API request");
      return route.abort();
    }
    return route.fulfill({ json: { code: 0, data: { revision: 1, current: profile, can_edit: false } } });
  });
  await page.goto(origin + "?lid=" + Number(index));
  await page.locator("input[type=file]").setInputFiles(file);
  const click = name => page.getByRole("button", { name, exact:true }).click();
  await click("预览配套提袋");
  const dims = await page.locator(".wb-bag-size b").allTextContents();
  console.log(path.basename(file), dims);
  if (expected) assert.equal(dims.join(","), expected);
  const read = label => page.locator('.wb-bag input[aria-label="'+label+'"][type=color]').inputValue();
  assert.equal(await read("织带"), "#442808");
  assert.equal(await read("铆钉"), "#000000");
  assert.equal(await read("袋身"), "#af0007");
  const combined = await inspect(page, "both-"+index);
  await click("仅提袋");
  const single = await inspect(page, "bag-"+index);
  assert.notEqual(combined, single);
  await click("蓝色");
  await page.waitForFunction(() => document.querySelector('.wb-bag input[aria-label=袋身]').value === "#2277cc");
  assert.notEqual(single, await inspect(page, "blue-"+index));
  await click("穿绳式");
  await page.locator('.wb-bag input[aria-label=扣眼]').fill("#ffee00");
  await click("恢复默认");
  assert.equal(await read("铆钉"), "#000000");
  await click("红色");
  await click("模型");
  await click("提袋");
  assert.equal(await inspect(page, "restored-"+index), combined);
  await page.setViewportSize({ width:390, height:844 });
  await inspect(page, "phone-"+index);
  await click("仅提袋");
  const still = await inspect(page, "portrait-"+index);
  const rect = await page.locator(".product-model-preview-canvas canvas").boundingBox();
  const y = rect.y + rect.height/2;
  await page.mouse.move(rect.x + rect.width*.3, y);
  await page.mouse.down();
  await page.mouse.move(rect.x + rect.width*.52, y, {steps:4});
  await page.mouse.up();
  assert.notEqual(still, await inspect(page, "turned-"+index));
  assert.deepEqual(errors, []);
  await page.close();
}

const harness = `
    import { createElement as h, useState } from "react";
    import { createRoot } from "react-dom/client";
    import Workbench from "./components/business/products/product-proof";
    import "./styles.css";
    const lid = Number(new URLSearchParams(location.search).get("lid"));
    const input = document.createElement("input");
    input.type = "file";
    document.body.append(input);
    input.onchange = () => {
      const file = input.files[0];
      const model = { file_name:file.name, url:URL.createObjectURL(file), materials:[], byte_size:file.size, animation_count:3 };
      const config = { version:2, material_indices:[lid], sku_colors:{red:"#AF0007",blue:"#204890"},
        material_colors:{blue:{[lid]:"#2277CC"}} };
      function Demo() {
        const [key,onColor] = useState("red");
        const comparison = { colors:[{name:"红色",key:"red"},{name:"蓝色",key:"blue"}], selectedKey:key, detailImages:[] };
        return h(Workbench, { model, file, config, comparison, onColor, activeColor:config.sku_colors[key],
          settings:{mode:"shared",margins:[0,0,0,0],enabled:false,visible:true} });
      }
      createRoot(document.getElementById("root")).render(h(Demo));
    };
`;

(async () => {
  assert.ok(process.argv[2] && process.argv[3], "Expected GLB path and lid material index");
  const { createServer } = await import(pathToFileURL(path.join(admin, "node_modules/vite/dist/node/index.js")));
  const server = await createServer({root:admin, server:{host:"127.0.0.1",port:5297,strictPort:true,open:false},
    plugins:[{name:"bag-test",enforce:"pre",load(id){if (id.endsWith("/src/main.tsx")) return harness;}}]});
  let browser;
  try {
    await server.listen();
    browser = await chromium.launch({ executablePath:process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH || undefined,
      args:["--enable-webgl","--use-gl=angle","--use-angle=swiftshader","--enable-unsafe-swiftshader"] });
    for (let i=2; i<process.argv.length; i+=3) {
      await check(browser, server.resolvedUrls.local[0], ...process.argv.slice(i,i+3));
    }
  } finally { await browser?.close(); await server.close(); }
})().catch(e => { console.error(e); process.exitCode=1; });
