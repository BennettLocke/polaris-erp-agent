import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { checkTokens, sha256Buffer, syncTokens } from "../sync_tokens.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "../../..");

function makeFixture() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "sj-sync-tokens-"));
  const sourceDir = path.join(tmpDir, "source");
  const rootDir = path.join(tmpDir, "consumer");
  fs.mkdirSync(path.join(sourceDir, "dist"), { recursive: true });
  fs.mkdirSync(rootDir, { recursive: true });

  const adminCss = Buffer.from(":root {\n  --sj-page: #ffffff;\n}\n", "utf8");
  const miniScss = Buffer.from("$sj-page: #fafafa;\n\npage {\n  --sj-page: #fafafa;\n}\n", "utf8");
  fs.writeFileSync(path.join(sourceDir, "dist/admin.tokens.css"), adminCss);
  fs.writeFileSync(path.join(sourceDir, "dist/miniprogram.tokens.scss"), miniScss);

  const lock = {
    schemaVersion: 1,
    repo: "BennettLocke/bennett-locke-ui",
    tag: "v1.0.0",
    commit: "906c3c6265605ff354b7b2691ca8640898fb60db",
    artifacts: [
      {
        id: "admin",
        sourcePath: "dist/admin.tokens.css",
        targetPath: "apps/admin/src/styles/tokens.generated.css",
        header: "/* GENERATED - DO NOT EDIT */",
        sourceSha256: sha256Buffer(adminCss),
      },
      {
        id: "miniprogram",
        sourcePath: "dist/miniprogram.tokens.scss",
        targetPath: "apps/miniprogram/src/styles/tokens.generated.scss",
        header: "// GENERATED - DO NOT EDIT",
        sourceSha256: sha256Buffer(miniScss),
        varsOnlyTargetPath: "apps/miniprogram/src/styles/tokens.vars.generated.scss",
        varsOnlyHeader: "// GENERATED VARS - DO NOT EDIT",
      },
    ],
  };
  fs.writeFileSync(path.join(rootDir, "tokens.lock.json"), JSON.stringify(lock, null, 2));
  return { tmpDir, sourceDir, rootDir };
}

test("real repository passes offline check:tokens with exit code 0", () => {
  const out = execFileSync(process.execPath, ["scripts/ops/sync_tokens.mjs", "--check"], {
    cwd: REPO_ROOT,
    encoding: "utf8",
  });
  assert.match(out, /\[check:tokens\] OK/);
});

test("syncTokens writes managed headers and vars-only scss, and checkTokens detects tampering", async () => {
  const { tmpDir, sourceDir, rootDir } = makeFixture();
  try {
    const syncRes = await syncTokens({ rootDir, sourceDir });
    assert.equal(syncRes.ok, true);
    assert.equal(syncRes.synced.length, 2);

    const okCheck = checkTokens({ rootDir });
    assert.equal(okCheck.ok, true);

    const varsContent = fs.readFileSync(
      path.join(rootDir, "apps/miniprogram/src/styles/tokens.vars.generated.scss"),
      "utf8"
    );
    assert.match(varsContent, /\$sj-page: #fafafa;/);
    assert.doesNotMatch(varsContent, /page\s*\{/);

    // Tamper with generated CSS
    const adminTarget = path.join(rootDir, "apps/admin/src/styles/tokens.generated.css");
    const original = fs.readFileSync(adminTarget, "utf8");
    fs.writeFileSync(adminTarget, original.replace("#ffffff", "#000000"), "utf8");

    const tamperedCheck = checkTokens({ rootDir });
    assert.equal(tamperedCheck.ok, false);
    assert.match(tamperedCheck.errors[0], /Content hash mismatch/);

    // CLI also exits non-zero on tampered file
    assert.throws(
      () =>
        execFileSync(process.execPath, ["scripts/ops/sync_tokens.mjs", "--check", "--root", rootDir], {
          cwd: REPO_ROOT,
          stdio: "pipe",
        }),
      (err) => err.status !== 0
    );

    // Restore and tamper with vars-only file
    fs.writeFileSync(adminTarget, original, "utf8");
    const varsTarget = path.join(rootDir, "apps/miniprogram/src/styles/tokens.vars.generated.scss");
    fs.appendFileSync(varsTarget, "$sj-extra: #ff0000;\n", "utf8");
    const varsTampered = checkTokens({ rootDir });
    assert.equal(varsTampered.ok, false);
    assert.match(varsTampered.errors[0], /Vars-only generated file mismatch/);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("syncTokens aborts when source SHA256 does not match lockfile", async () => {
  const { tmpDir, sourceDir, rootDir } = makeFixture();
  try {
    fs.writeFileSync(path.join(sourceDir, "dist/admin.tokens.css"), ":root { --sj-page: #111111; }\n");
    await assert.rejects(() => syncTokens({ rootDir, sourceDir }), /Source SHA256 mismatch/);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
