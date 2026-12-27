#!/usr/bin/env node
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const DEFAULT_REPO_ROOT = path.resolve(__dirname, "../..");
const DEFAULT_BASELINE_REL = "scripts/ops/ui-color-baseline.json";

const SCAN_ROOTS = [
  {
    dir: "apps/admin/src",
    extensions: new Set([".css", ".scss", ".ts", ".tsx"]),
  },
  {
    dir: "apps/miniprogram/src",
    extensions: new Set([".vue", ".scss", ".css", ".js", ".ts"]),
  },
];

const HEX_COLOR_RE =
  /(?<![A-Za-z0-9_-])#(?:[0-9a-fA-F]{8}|[0-9a-fA-F]{6}|[0-9a-fA-F]{4}|[0-9a-fA-F]{3})(?![0-9a-fA-F_-])/g;
const FUNC_COLOR_RE = /\b(?:rgba?|hsla?)\s*\([^)]+\)/gi;
const ALLOW_COMMENT_RE =
  /(?:\/\*\s*ui-color-allow:\s*[^*\s][^*]*\*\/|\/\/\s*ui-color-allow:\s*\S.*)/;

function toPosix(relPath) {
  return relPath.split(path.sep).join("/");
}

export function isTestFile(relPath) {
  const p = toPosix(relPath);
  if (/(?:^|\/)(?:__tests__|tests)\//.test(p)) return true;
  if (/\.(?:test|spec)\.[^/]+$/i.test(p)) return true;
  return false;
}

export function isWhitelistedFile(relPath) {
  const p = toPosix(relPath);
  if (/\.svg$/i.test(p)) return true;
  if (/(?:^|\/)tokens(?:\.vars)?\.generated\.[^/]+$/.test(p)) return true;
  if (p === "apps/miniprogram/src/uni.scss") return true;
  // SKU physical color swatches
  if (p === "apps/admin/src/components/business/sales-create/utils.ts") return true;
  if (p === "apps/miniprogram/src/utils/product.js") return true;
  // 3D / AR / Canvas rendering modules
  if (p.startsWith("apps/miniprogram/src/package-model/")) return true;
  if (/(?:^|\/)three-scene\//.test(p)) return true;
  if (p === "apps/admin/src/components/business/products/workbench-scene.ts") return true;
  if (p === "apps/admin/src/components/business/products/workbench-boundary.tsx") return true;
  if (/^apps\/admin\/src\/components\/business\/products\/product-model-[^/]+\.(?:ts|tsx|css)$/.test(p)) {
    return true;
  }
  if (p === "apps/miniprogram/src/utils/product-model.js") return true;
  return false;
}

export function isInScanScope(relPath) {
  const p = toPosix(relPath);
  if (isTestFile(p) || isWhitelistedFile(p)) return false;
  const ext = path.extname(p).toLowerCase();
  for (const root of SCAN_ROOTS) {
    if (p.startsWith(`${root.dir}/`) && root.extensions.has(ext)) {
      return true;
    }
  }
  return false;
}

function collectFiles(rootDir) {
  const results = [];
  function walk(absDir, extensions) {
    if (!fs.existsSync(absDir)) return;
    const entries = fs.readdirSync(absDir, { withFileTypes: true });
    for (const entry of entries) {
      const abs = path.join(absDir, entry.name);
      const rel = toPosix(path.relative(rootDir, abs));
      if (entry.isDirectory()) {
        if (entry.name === "node_modules" || entry.name === "dist" || entry.name === ".git") {
          continue;
        }
        walk(abs, extensions);
      } else if (entry.isFile()) {
        const ext = path.extname(entry.name).toLowerCase();
        if (extensions.has(ext) && !isTestFile(rel) && !isWhitelistedFile(rel)) {
          results.push(rel);
        }
      }
    }
  }

  for (const root of SCAN_ROOTS) {
    walk(path.join(rootDir, root.dir), root.extensions);
  }
  results.sort();
  return results;
}

function isCommentOnlyLine(line) {
  const trimmed = line.trim();
  if (!trimmed) return true;
  if (trimmed.startsWith("//")) return true;
  if (trimmed.startsWith("/*") && trimmed.endsWith("*/")) return true;
  if (trimmed.startsWith("*")) return true;
  return false;
}

export function findColorHitsInContent(relPath, content) {
  const p = toPosix(relPath);
  const skipAdminRootBlock = p === "apps/admin/src/styles.css";
  const lines = content.split(/\r?\n/);
  const hits = [];

  let inRootBlock = false;
  let rootDepth = 0;

  for (let idx = 0; idx < lines.length; idx += 1) {
    const lineNo = idx + 1;
    const rawLine = lines[idx];
    const line = idx === 0 ? rawLine.replace(/^\uFEFF/, "") : rawLine;

    if (skipAdminRootBlock) {
      if (!inRootBlock && /^\s*:root\s*\{/.test(line)) {
        inRootBlock = true;
        rootDepth = (line.match(/\{/g) || []).length - (line.match(/\}/g) || []).length;
        if (rootDepth <= 0) inRootBlock = false;
        continue;
      }
      if (inRootBlock) {
        rootDepth += (line.match(/\{/g) || []).length - (line.match(/\}/g) || []).length;
        if (rootDepth <= 0) inRootBlock = false;
        continue;
      }
    }

    if (isCommentOnlyLine(line)) continue;
    if (ALLOW_COMMENT_RE.test(line)) continue;

    // Strip inline comments that are not ui-color-allow before matching colors
    const codePart = line
      .replace(/\/\*[\s\S]*?\*\//g, "")
      .replace(/(^|[^:])\/\/.*$/, "$1");

    const matches = [];
    for (const m of codePart.matchAll(HEX_COLOR_RE)) {
      matches.push(m[0]);
    }
    for (const m of codePart.matchAll(FUNC_COLOR_RE)) {
      matches.push(m[0]);
    }

    if (matches.length > 0) {
      hits.push({
        file: p,
        line: lineNo,
        colors: matches,
        text: line.trim().slice(0, 140),
      });
    }
  }

  return hits;
}

function runGit(rootDir, args) {
  try {
    return execFileSync("git", args, {
      cwd: rootDir,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    });
  } catch {
    return null;
  }
}

function hasGitContext(rootDir) {
  const out = runGit(rootDir, ["rev-parse", "--is-inside-work-tree"]);
  return out !== null && out.trim() === "true";
}

function parseUnifiedDiffAddedLines(diffText) {
  const addedByFile = new Map();
  if (!diffText) return addedByFile;

  let currentFile = null;
  let currentLine = 0;

  for (const line of diffText.split(/\r?\n/)) {
    if (line.startsWith("+++ b/")) {
      currentFile = toPosix(line.slice(6).trim());
      continue;
    }
    if (line.startsWith("+++ /dev/null")) {
      currentFile = null;
      continue;
    }
    if (line.startsWith("@@ ")) {
      const m = line.match(/\+(\d+)(?:,(\d+))?/);
      if (m) {
        currentLine = Number(m[1]);
      }
      continue;
    }
    if (!currentFile) continue;
    if (line.startsWith("+") && !line.startsWith("+++")) {
      if (!addedByFile.has(currentFile)) {
        addedByFile.set(currentFile, new Set());
      }
      addedByFile.get(currentFile).add(currentLine);
      currentLine += 1;
    } else if (!line.startsWith("-") && !line.startsWith("\\")) {
      currentLine += 1;
    }
  }

  return addedByFile;
}

function collectGitAddedLines(rootDir, baseRef) {
  const merged = new Map();
  const addMap = (m) => {
    for (const [file, lineSet] of m.entries()) {
      if (!merged.has(file)) merged.set(file, new Set());
      const target = merged.get(file);
      for (const ln of lineSet) target.add(ln);
    }
  };

  let effectiveBase = baseRef || null;
  if (!effectiveBase && process.env.GITHUB_BASE_REF) {
    const candidate = `origin/${process.env.GITHUB_BASE_REF}`;
    if (runGit(rootDir, ["rev-parse", "--verify", candidate]) !== null) {
      effectiveBase = candidate;
    }
  }

  if (effectiveBase) {
    const committedDiff = runGit(rootDir, ["diff", "-U0", `${effectiveBase}...HEAD`]);
    addMap(parseUnifiedDiffAddedLines(committedDiff));
  }

  // Always check working tree + staged changes against HEAD
  const workingDiff = runGit(rootDir, ["diff", "-U0", "HEAD"]);
  addMap(parseUnifiedDiffAddedLines(workingDiff));

  // Also check untracked files in scan scope
  const untrackedOut = runGit(rootDir, ["ls-files", "--others", "--exclude-standard"]);
  if (untrackedOut) {
    for (const rawFile of untrackedOut.split(/\r?\n/)) {
      const file = toPosix(rawFile.trim());
      if (!file || !isInScanScope(file)) continue;
      const abs = path.join(rootDir, file);
      if (!fs.existsSync(abs)) continue;
      const lineCount = fs.readFileSync(abs, "utf8").split(/\r?\n/).length;
      if (!merged.has(file)) merged.set(file, new Set());
      const target = merged.get(file);
      for (let ln = 1; ln <= lineCount; ln += 1) target.add(ln);
    }
  }

  return { addedByFile: merged, effectiveBase };
}

export function scanRepository(rootDir = DEFAULT_REPO_ROOT) {
  const files = collectFiles(rootDir);
  const hitsByFile = new Map();
  const counts = {};

  for (const relPath of files) {
    const abs = path.join(rootDir, relPath);
    const content = fs.readFileSync(abs, "utf8");
    const hits = findColorHitsInContent(relPath, content);
    if (hits.length > 0) {
      hitsByFile.set(relPath, hits);
      counts[relPath] = hits.reduce((sum, h) => sum + h.colors.length, 0);
    }
  }

  return { filesScanned: files.length, hitsByFile, counts };
}

export function writeBaseline({
  rootDir = DEFAULT_REPO_ROOT,
  baselinePath = path.join(rootDir, DEFAULT_BASELINE_REL),
} = {}) {
  const scan = scanRepository(rootDir);
  const sortedCounts = {};
  for (const key of Object.keys(scan.counts).sort()) {
    sortedCounts[key] = scan.counts[key];
  }
  const totalColors = Object.values(sortedCounts).reduce((a, b) => a + b, 0);
  const payload = {
    schemaVersion: 1,
    totalFiles: Object.keys(sortedCounts).length,
    totalColors,
    files: sortedCounts,
  };
  fs.mkdirSync(path.dirname(baselinePath), { recursive: true });
  fs.writeFileSync(baselinePath, `${JSON.stringify(payload, null, 2)}\n`, "utf8");
  return { baselinePath, payload, filesScanned: scan.filesScanned };
}

export function checkUiColors({
  rootDir = DEFAULT_REPO_ROOT,
  baselinePath = path.join(rootDir, DEFAULT_BASELINE_REL),
  baseRef = null,
  useGit = true,
} = {}) {
  if (!fs.existsSync(baselinePath)) {
    return {
      ok: false,
      errors: [
        `Missing baseline file: ${path.relative(rootDir, baselinePath)}. Run with --update-baseline to initialize.`,
      ],
      ratchetViolations: [],
      diffViolations: [],
      filesScanned: 0,
      gitChecked: false,
    };
  }

  const baseline = JSON.parse(fs.readFileSync(baselinePath, "utf8"));
  const baselineFiles = baseline && baseline.files ? baseline.files : {};
  const scan = scanRepository(rootDir);

  const ratchetViolations = [];
  for (const [relPath, count] of Object.entries(scan.counts)) {
    const allowed = Object.prototype.hasOwnProperty.call(baselineFiles, relPath)
      ? baselineFiles[relPath]
      : 0;
    if (count > allowed) {
      ratchetViolations.push({
        file: relPath,
        baseline: allowed,
        actual: count,
        isNewFile: !Object.prototype.hasOwnProperty.call(baselineFiles, relPath),
        hits: scan.hitsByFile.get(relPath) || [],
      });
    }
  }

  const diffViolations = [];
  let gitChecked = false;
  let effectiveBase = null;

  if (useGit && hasGitContext(rootDir)) {
    gitChecked = true;
    const gitInfo = collectGitAddedLines(rootDir, baseRef);
    effectiveBase = gitInfo.effectiveBase;

    for (const [relPath, addedLines] of gitInfo.addedByFile.entries()) {
      if (!isInScanScope(relPath)) continue;
      const hits = scan.hitsByFile.get(relPath) || [];
      for (const hit of hits) {
        if (addedLines.has(hit.line)) {
          diffViolations.push(hit);
        }
      }
    }
  }

  const ok = ratchetViolations.length === 0 && diffViolations.length === 0;
  return {
    ok,
    errors: [],
    ratchetViolations,
    diffViolations,
    filesScanned: scan.filesScanned,
    totalColors: Object.values(scan.counts).reduce((a, b) => a + b, 0),
    baselineTotalColors: baseline.totalColors ?? 0,
    gitChecked,
    effectiveBase,
  };
}

function parseArgs(argv) {
  const args = {
    updateBaseline: false,
    rootDir: DEFAULT_REPO_ROOT,
    baselinePath: null,
    baseRef: null,
    useGit: true,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--update-baseline") {
      args.updateBaseline = true;
    } else if (arg === "--root" && argv[i + 1]) {
      args.rootDir = path.resolve(argv[++i]);
    } else if (arg === "--baseline" && argv[i + 1]) {
      args.baselinePath = path.resolve(argv[++i]);
    } else if (arg === "--base" && argv[i + 1]) {
      args.baseRef = argv[++i];
    } else if (arg === "--no-git") {
      args.useGit = false;
    } else if (arg === "--help" || arg === "-h") {
      console.log(
        "Usage: node scripts/ops/check_ui_colors.mjs [--update-baseline] [--base <ref>] [--no-git] [--root <dir>] [--baseline <file>]"
      );
      process.exit(0);
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }
  return args;
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  const baselinePath = args.baselinePath || path.join(args.rootDir, DEFAULT_BASELINE_REL);

  if (args.updateBaseline) {
    const res = writeBaseline({ rootDir: args.rootDir, baselinePath });
    console.log(
      `[check:ui-colors] Updated baseline: ${path.relative(args.rootDir, res.baselinePath)} (${res.payload.totalFiles} files, ${res.payload.totalColors} hardcoded colors across ${res.filesScanned} scanned files)`
    );
    return;
  }

  const res = checkUiColors({
    rootDir: args.rootDir,
    baselinePath,
    baseRef: args.baseRef,
    useGit: args.useGit,
  });

  if (res.errors.length > 0) {
    for (const err of res.errors) console.error(`[check:ui-colors] ERROR: ${err}`);
    process.exit(1);
  }

  if (!res.ok) {
    console.error("[check:ui-colors] FAILED: Unexempted hardcoded colors detected.");
    if (res.diffViolations.length > 0) {
      console.error(`\n[Git Diff Incremental Gate] ${res.diffViolations.length} added line(s) with hardcoded colors:`);
      for (const hit of res.diffViolations) {
        console.error(`  - ${hit.file}:${hit.line} -> ${hit.colors.join(", ")}`);
        console.error(`    ${hit.text}`);
      }
    }
    if (res.ratchetViolations.length > 0) {
      console.error(`\n[Baseline Ratchet Gate] ${res.ratchetViolations.length} file(s) exceeded baseline:`);
      for (const v of res.ratchetViolations) {
        const label = v.isNewFile ? "NEW FILE (baseline=0)" : `baseline=${v.baseline}`;
        console.error(`  - ${v.file}: found ${v.actual} (${label})`);
        for (const hit of v.hits.slice(0, 5)) {
          console.error(`    L${hit.line}: ${hit.colors.join(", ")} | ${hit.text}`);
        }
        if (v.hits.length > 5) {
          console.error(`    ... and ${v.hits.length - 5} more lines`);
        }
      }
    }
    console.error(
      "\nFix guidance: replace raw colors with --sj-* (admin/CSS) or $sj-* (miniprogram SCSS) design tokens.\nIf a literal color is genuinely required (e.g. brand/chart/canvas), add an inline escape comment with a non-empty reason:\n  /* ui-color-allow: <reason> */  or  // ui-color-allow: <reason>"
    );
    process.exit(1);
  }

  console.log(
    `[check:ui-colors] OK (scanned=${res.filesScanned} files, total=${res.totalColors} <= baseline=${res.baselineTotalColors}, gitDiff=${res.gitChecked ? (res.effectiveBase ? `base:${res.effectiveBase}` : "HEAD") : "disabled"})`
  );
}

if (process.argv[1] && path.resolve(process.argv[1]) === __filename) {
  try {
    main();
  } catch (err) {
    console.error(`[check:ui-colors] ERROR: ${err.message}`);
    process.exit(1);
  }
}
