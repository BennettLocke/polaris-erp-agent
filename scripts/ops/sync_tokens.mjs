#!/usr/bin/env node
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const DEFAULT_REPO_ROOT = path.resolve(__dirname, "../..");
const DEFAULT_LOCAL_SOURCE = "/Users/a1-6/orca/projects/bennett-locke-ui";

export function sha256Buffer(buf) {
  return crypto.createHash("sha256").update(buf).digest("hex");
}

export function buildGeneratedBuffer(header, sourceBuf) {
  const prefix = Buffer.from(`${header}\n`, "utf8");
  return Buffer.concat([prefix, sourceBuf]);
}

export function buildVarsOnlyBuffer(header, sourceBuf) {
  const sourceText = sourceBuf.toString("utf8");
  const stripped = sourceText.replace(/\n*page\s*\{[\s\S]*?\}\s*$/, "\n");
  return Buffer.from(`${header}\n${stripped}`, "utf8");
}

export function loadLockfile(rootDir) {
  const lockPath = path.join(rootDir, "tokens.lock.json");
  if (!fs.existsSync(lockPath)) {
    throw new Error(`Missing lockfile: ${lockPath}`);
  }
  const lock = JSON.parse(fs.readFileSync(lockPath, "utf8"));
  if (!lock || !Array.isArray(lock.artifacts) || lock.artifacts.length === 0) {
    throw new Error(`Invalid lockfile (artifacts missing): ${lockPath}`);
  }
  return lock;
}

export function checkTokens({ rootDir = DEFAULT_REPO_ROOT } = {}) {
  const lock = loadLockfile(rootDir);
  const errors = [];
  const checked = [];

  for (const artifact of lock.artifacts) {
    const targetAbs = path.join(rootDir, artifact.targetPath);
    if (!fs.existsSync(targetAbs)) {
      errors.push(`[${artifact.id}] Missing generated file: ${artifact.targetPath}`);
      continue;
    }

    const actualBuf = fs.readFileSync(targetAbs);
    const expectedPrefix = Buffer.from(`${artifact.header}\n`, "utf8");

    if (
      actualBuf.length < expectedPrefix.length ||
      !actualBuf.subarray(0, expectedPrefix.length).equals(expectedPrefix)
    ) {
      errors.push(
        `[${artifact.id}] Managed header mismatch or missing in ${artifact.targetPath}. Expected prefix: ${artifact.header}`
      );
      continue;
    }

    const strippedBuf = actualBuf.subarray(expectedPrefix.length);
    const actualSourceSha = sha256Buffer(strippedBuf);
    if (actualSourceSha !== artifact.sourceSha256) {
      errors.push(
        `[${artifact.id}] Content hash mismatch in ${artifact.targetPath}: expected sourceSha256=${artifact.sourceSha256}, got ${actualSourceSha}. Do not edit generated token files directly; run 'npm run sync:tokens'.`
      );
      continue;
    }

    if (artifact.generatedSha256) {
      const actualGenSha = sha256Buffer(actualBuf);
      if (actualGenSha !== artifact.generatedSha256) {
        errors.push(
          `[${artifact.id}] Generated file hash mismatch in ${artifact.targetPath}: expected generatedSha256=${artifact.generatedSha256}, got ${actualGenSha}.`
        );
        continue;
      }
    }

    if (artifact.varsOnlyTargetPath) {
      const varsAbs = path.join(rootDir, artifact.varsOnlyTargetPath);
      if (!fs.existsSync(varsAbs)) {
        errors.push(`[${artifact.id}] Missing vars-only generated file: ${artifact.varsOnlyTargetPath}`);
        continue;
      }
      const expectedVarsBuf = buildVarsOnlyBuffer(
        artifact.varsOnlyHeader || artifact.header,
        strippedBuf
      );
      const actualVarsBuf = fs.readFileSync(varsAbs);
      if (!actualVarsBuf.equals(expectedVarsBuf)) {
        errors.push(
          `[${artifact.id}] Vars-only generated file mismatch in ${artifact.varsOnlyTargetPath}. Do not edit directly; run 'npm run sync:tokens'.`
        );
        continue;
      }
    }

    checked.push({
      id: artifact.id,
      targetPath: artifact.targetPath,
      sourceSha256: actualSourceSha,
      generatedSha256: sha256Buffer(actualBuf),
    });
  }

  return { ok: errors.length === 0, errors, checked, lock };
}

async function fetchSourceBuffer(lock, artifact, sourceDir) {
  const candidateDirs = [];
  if (sourceDir) {
    candidateDirs.push(sourceDir);
  } else {
    if (process.env.BENNETT_LOCKE_UI_DIR) candidateDirs.push(process.env.BENNETT_LOCKE_UI_DIR);
    if (process.env.TOKENS_SOURCE_DIR) candidateDirs.push(process.env.TOKENS_SOURCE_DIR);
    candidateDirs.push(DEFAULT_LOCAL_SOURCE);
  }

  for (const dir of candidateDirs) {
    const localFile = path.join(dir, artifact.sourcePath);
    if (fs.existsSync(localFile)) {
      return {
        buffer: fs.readFileSync(localFile),
        origin: localFile,
      };
    }
  }

  if (sourceDir) {
    throw new Error(
      `[${artifact.id}] Source file not found in --source directory: ${path.join(sourceDir, artifact.sourcePath)}`
    );
  }

  const rawUrl = `https://raw.githubusercontent.com/${lock.repo}/${lock.tag}/${artifact.sourcePath}`;
  const response = await fetch(rawUrl);
  if (!response.ok) {
    throw new Error(`[${artifact.id}] Failed to fetch ${rawUrl}: HTTP ${response.status}`);
  }
  const arrayBuf = await response.arrayBuffer();
  return {
    buffer: Buffer.from(arrayBuf),
    origin: rawUrl,
  };
}

export async function syncTokens({ rootDir = DEFAULT_REPO_ROOT, sourceDir = null } = {}) {
  const lock = loadLockfile(rootDir);
  const synced = [];

  for (const artifact of lock.artifacts) {
    const { buffer: sourceBuf, origin } = await fetchSourceBuffer(lock, artifact, sourceDir);
    const actualSourceSha = sha256Buffer(sourceBuf);
    if (actualSourceSha !== artifact.sourceSha256) {
      throw new Error(
        `[${artifact.id}] Source SHA256 mismatch from ${origin}: expected ${artifact.sourceSha256}, got ${actualSourceSha}`
      );
    }

    const generatedBuf = buildGeneratedBuffer(artifact.header, sourceBuf);
    const generatedSha = sha256Buffer(generatedBuf);
    if (artifact.generatedSha256 && generatedSha !== artifact.generatedSha256) {
      throw new Error(
        `[${artifact.id}] Generated SHA256 mismatch: expected ${artifact.generatedSha256}, got ${generatedSha}`
      );
    }

    const targetAbs = path.join(rootDir, artifact.targetPath);
    fs.mkdirSync(path.dirname(targetAbs), { recursive: true });
    fs.writeFileSync(targetAbs, generatedBuf);

    if (artifact.varsOnlyTargetPath) {
      const varsBuf = buildVarsOnlyBuffer(artifact.varsOnlyHeader || artifact.header, sourceBuf);
      const varsAbs = path.join(rootDir, artifact.varsOnlyTargetPath);
      fs.mkdirSync(path.dirname(varsAbs), { recursive: true });
      fs.writeFileSync(varsAbs, varsBuf);
    }

    synced.push({
      id: artifact.id,
      origin,
      targetPath: artifact.targetPath,
      sourceSha256: actualSourceSha,
      generatedSha256: generatedSha,
    });
  }

  return { ok: true, synced, lock };
}

function parseArgs(argv) {
  const args = {
    check: false,
    sourceDir: null,
    rootDir: DEFAULT_REPO_ROOT,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--check") {
      args.check = true;
    } else if (arg === "--source" && argv[i + 1]) {
      args.sourceDir = path.resolve(argv[++i]);
    } else if (arg === "--root" && argv[i + 1]) {
      args.rootDir = path.resolve(argv[++i]);
    } else if (arg === "--help" || arg === "-h") {
      console.log(
        "Usage: node scripts/ops/sync_tokens.mjs [--check] [--source <dir>] [--root <dir>]"
      );
      process.exit(0);
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }
  return args;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.check) {
    const result = checkTokens({ rootDir: args.rootDir });
    if (!result.ok) {
      console.error("[check:tokens] FAILED:");
      for (const err of result.errors) {
        console.error(`  - ${err}`);
      }
      process.exit(1);
    }
    console.log(
      `[check:tokens] OK (${result.checked.length} artifacts verified against ${result.lock.repo}@${result.lock.tag})`
    );
    for (const item of result.checked) {
      console.log(`  - ${item.targetPath} (source=${item.sourceSha256.slice(0, 12)}...)`);
    }
    return;
  }

  const result = await syncTokens({ rootDir: args.rootDir, sourceDir: args.sourceDir });
  console.log(
    `[sync:tokens] Synced ${result.synced.length} artifacts from ${result.lock.repo}@${result.lock.tag}`
  );
  for (const item of result.synced) {
    console.log(`  - ${item.targetPath} <- ${item.origin}`);
    console.log(`    sourceSha256:    ${item.sourceSha256}`);
    console.log(`    generatedSha256: ${item.generatedSha256}`);
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === __filename) {
  main().catch((err) => {
    console.error(`[sync_tokens] ERROR: ${err.message}`);
    process.exit(1);
  });
}
