import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { checkUiColors, writeBaseline } from "../check_ui_colors.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "../../..");

function makeFixtureRepo({ withGit = false } = {}) {
  const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), "sj-color-gate-"));
  fs.mkdirSync(path.join(rootDir, "apps/admin/src/styles"), { recursive: true });
  fs.mkdirSync(path.join(rootDir, "apps/admin/src/components/business/sales-create"), {
    recursive: true,
  });
  fs.mkdirSync(path.join(rootDir, "apps/miniprogram/src/pages/demo"), { recursive: true });
  fs.mkdirSync(path.join(rootDir, "apps/miniprogram/src/package-model/three"), {
    recursive: true,
  });

  // Managed / whitelisted files
  fs.writeFileSync(
    path.join(rootDir, "apps/admin/src/styles/tokens.generated.css"),
    ":root { --sj-page: #ffffff; }\n"
  );
  fs.writeFileSync(
    path.join(rootDir, "apps/admin/src/styles.css"),
    ":root {\n  --sj-legacy: #123456;\n}\n.legacy-box {\n  color: #333333;\n}\n"
  );
  fs.writeFileSync(
    path.join(rootDir, "apps/admin/src/components/business/sales-create/utils.ts"),
    'export const SWATCH = "#c9352b";\n'
  );
  fs.writeFileSync(
    path.join(rootDir, "apps/miniprogram/src/package-model/three/scene.js"),
    'export const BG = "#000000";\n'
  );
  fs.writeFileSync(
    path.join(rootDir, "apps/miniprogram/src/pages/demo/index.vue"),
    "<style>\n.card { color: var(--sj-foreground); }\n</style>\n"
  );

  writeBaseline({ rootDir });

  if (withGit) {
    execFileSync("git", ["init", "-q"], { cwd: rootDir });
    execFileSync("git", ["config", "user.email", "test@example.com"], { cwd: rootDir });
    execFileSync("git", ["config", "user.name", "Test"], { cwd: rootDir });
    execFileSync("git", ["add", "."], { cwd: rootDir });
    execFileSync("git", ["commit", "-q", "-m", "init"], { cwd: rootDir });
  }

  return rootDir;
}

test("real repository passes check:ui-colors with exit code 0", () => {
  const out = execFileSync(process.execPath, ["scripts/ops/check_ui_colors.mjs"], {
    cwd: REPO_ROOT,
    encoding: "utf8",
  });
  assert.match(out, /\[check:ui-colors\] OK/);
});

test("ratchet gate blocks new files and baseline increases, allows escape hatch with reason", () => {
  const rootDir = makeFixtureRepo({ withGit: false });
  try {
    const initial = checkUiColors({ rootDir, useGit: false });
    assert.equal(initial.ok, true);
    assert.equal(initial.totalColors, 1); // only .legacy-box in styles.css, :root is skipped

    // New file with raw color -> blocked
    const newFile = path.join(rootDir, "apps/admin/src/new-panel.css");
    fs.writeFileSync(newFile, ".panel { background: #ff00aa; }\n");
    const blocked = checkUiColors({ rootDir, useGit: false });
    assert.equal(blocked.ok, false);
    assert.equal(blocked.ratchetViolations.length, 1);
    assert.equal(blocked.ratchetViolations[0].isNewFile, true);

    // CLI exits non-zero
    assert.throws(
      () =>
        execFileSync(process.execPath, ["scripts/ops/check_ui_colors.mjs", "--root", rootDir, "--no-git"], {
          cwd: REPO_ROOT,
          stdio: "pipe",
        }),
      (err) => err.status !== 0
    );

    // Empty escape hatch reason -> still blocked
    fs.writeFileSync(newFile, ".panel { background: #ff00aa; /* ui-color-allow:   */ }\n");
    const emptyReason = checkUiColors({ rootDir, useGit: false });
    assert.equal(emptyReason.ok, false);

    // Valid escape hatch with reason -> passes
    fs.writeFileSync(newFile, ".panel { background: #ff00aa; /* ui-color-allow: chart legend */ }\n");
    const allowed = checkUiColors({ rootDir, useGit: false });
    assert.equal(allowed.ok, true);
  } finally {
    fs.rmSync(rootDir, { recursive: true, force: true });
  }
});

test("git diff incremental gate catches newly added raw color even when total file count does not increase", () => {
  const rootDir = makeFixtureRepo({ withGit: true });
  try {
    // Replace existing color #333333 with a new raw color #444444 (count stays 1, but line was added!)
    const stylesPath = path.join(rootDir, "apps/admin/src/styles.css");
    fs.writeFileSync(
      stylesPath,
      ":root {\n  --sj-legacy: #123456;\n}\n.legacy-box {\n  color: #444444;\n}\n"
    );
    const res = checkUiColors({ rootDir, useGit: true });
    assert.equal(res.ok, false);
    assert.equal(res.ratchetViolations.length, 0);
    assert.equal(res.diffViolations.length, 1);
    assert.equal(res.diffViolations[0].file, "apps/admin/src/styles.css");
    assert.equal(res.diffViolations[0].line, 5);
    assert.deepEqual(res.diffViolations[0].colors, ["#444444"]);
  } finally {
    fs.rmSync(rootDir, { recursive: true, force: true });
  }
});
