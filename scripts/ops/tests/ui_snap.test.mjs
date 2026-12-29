import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { launchBrowser, parseOptions, passes } from "../ui_snap.mjs";

const script = fileURLToPath(new URL("../ui_snap.mjs", import.meta.url));
const run = (...args) => promisify(execFile)(process.execPath, [script, ...args]);
const url = ["--url", "https://example.org"];

test("desktop defaults, mobile preset and explicit overrides", () => {
  const desktop = parseOptions(url);
  const size = ({ width, height, dpr }) => [width, height, dpr];
  assert.deepEqual(size(desktop), [1440, 900, 1]);
  assert.equal(desktop.preset, "desktop");
  assert.match(desktop.out, /^\/tmp\/ui-snap\/desktop-\d+\.png$/);
  assert.equal(desktop.waitMs, 400);
  assert.equal(desktop.timeoutMs, 15000);
  const mobile = [...url, "--preset", "mobile"];
  assert.deepEqual(size(parseOptions(mobile)), [390, 844, 2]);
  const custom = parseOptions([...mobile, "--width", "800", "--height", "600", "--dpr", "1.5",
    "--full-page", "--wait-selector", "#app", "--wait-ms", "0", "--timeout-ms", "5000"]);
  assert.deepEqual(size(custom), [800, 600, 1.5]);
  assert.equal(custom["full-page"], true);
  assert.equal(custom["wait-selector"], "#app");
  assert.equal(custom.waitMs, 0);
  assert.equal(custom.timeoutMs, 5000);
});

test("reject missing URL, invalid protocol, unknown options and invalid numbers", () => {
  assert.throws(() => parseOptions([]), /--url/);
  for (const bad of ["file:///tmp/a", "javascript:alert(1)", "http://", "https:foo"]) {
    assert.throws(() => parseOptions(["--url", bad]), /--url/);
  }
  for (const args of [["--preset", "tv"], ["--wrong"], ["--width", "0"], ["--height", "1.2"],
    ["--wait-ms=-1"], ["--timeout-ms", "0"], ["--dpr", "Infinity"], ["--dpr", "abc"]]) {
    assert.throws(() => parseOptions([...url, ...args]));
  }
});

test("help and JSON usage errors work without Chromium", async () => {
  assert.match((await run("--help")).stdout, /--url.*[\s\S]*mobile/);
  await assert.rejects(run("--json"), error => {
    assert.equal(error.code, 2);
    assert.match(JSON.parse(error.stdout).error, /--url/);
    return true;
  });
});

test("each error fails independently and allowances stay scoped", () => {
  const clean = { consoleErrors: [], pageErrors: [], overflow: false };
  assert.ok(passes({}, clean));
  for (const key of ["consoleErrors", "pageErrors"]) {
    const result = { ...clean, [key]: ["bad"] };
    assert.equal(passes({ "allow-overflow": true }, result), false);
    assert.ok(passes({ "allow-console-error": true }, result));
  }
  const wide = { ...clean, overflow: true };
  assert.equal(passes({ "allow-console-error": true }, wide), false);
  assert.ok(passes({ "allow-overflow": true }, wide));
});

test("CLI writes real PNGs on pass, failure and allowed findings", async t => {
  try {
    const browser = await launchBrowser();
    await browser.close();
  } catch (error) {
    if (error.code === "MODULE_NOT_FOUND" || /executable doesn't exist/i.test(error.message)) {
      return t.skip("Playwright or Chromium unavailable");
    }
    throw error;
  }
  const dir = await mkdtemp(join(tmpdir(), "ui-snap-test-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const server = createServer((req, res) => {
    res.setHeader("Content-Type", "text/html");
    res.end(`<!doctype html><link rel="icon" href="data:,"><main>Ready</main>
      ${req.url === "/wide" ? '<div id="wide" style="width:2000px">Wide</div>' : ""}
      ${req.url === "/bad" ? `<script>console.error("one");console.error("two");throw Error("three")</script>` : ""}`);
  });
  await new Promise((resolve, reject) => server.on("error", reject).listen(0, "127.0.0.1", resolve));
  t.after(() => server.close());
  const base = "http://127.0.0.1:" + server.address().port;

  async function snap(name, route, expectedSize, ...args) {
    const out = join(dir, "nested", name + ".png");
    const result = await run("--url", base + route, "--out", out, "--json", "--wait-selector", "main",
      "--wait-ms", "10", ...args).catch(error => {
      if (error.code !== 1) throw error;
      return error;
    });
    const summary = JSON.parse(result.stdout);
    assert.equal(result.code ?? 0, summary.ok ? 0 : 1);
    assert.equal(summary.out, out);
    const png = await readFile(out);
    assert.equal(png.subarray(0, 8).toString("hex"), "89504e470d0a1a0a");
    assert.deepEqual([png.readUInt32BE(16), png.readUInt32BE(20)], expectedSize);
    assert.equal(png.toString("ascii", png.length - 8, png.length - 4), "IEND");
    return summary;
  }

  assert.ok((await snap("desktop", "/", [1440, 900])).ok);
  assert.ok((await snap("mobile", "/", [780, 1688], "--preset", "mobile")).ok);
  const bad = await snap("strict", "/bad", [1440, 900]);
  assert.equal(bad.ok, false);
  assert.equal(bad.consoleErrorCount, 2);
  assert.equal(bad.pageErrorCount, 1);
  assert.equal(bad.overflow, false);
  const allowed = await snap("allowed", "/bad", [1440, 900], "--allow-console-error");
  assert.ok(allowed.ok);
  assert.equal(allowed.consoleErrorCount, 2);

  const wide = await snap("wide", "/wide", [1440, 900]);
  assert.equal(wide.ok, false);
  assert.equal(wide.overflow, true);
  assert.ok(wide.elements.some(el => el.selector === "div#wide"));
  const allowedWide = await snap("allowed-wide", "/wide", [1440, 900], "--allow-overflow");
  assert.ok(allowedWide.ok);
  assert.equal(allowedWide.overflow, true);
});
