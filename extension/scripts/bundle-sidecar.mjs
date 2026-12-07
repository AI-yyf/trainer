import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export const SIDECAR_BUNDLE_IGNORED_NAMES = new Set([
  "__pycache__",
  ".pytest_cache",
  ".ruff_cache",
  ".hypothesis",
  ".trainer",
  ".trainer-memory",
  ".tmp-test",
  ".venv",
  ".venv-mac",
  "trainer_sidecar.egg-info",
  ".DS_Store",
]);

function ensureExists(targetPath) {
  if (!fs.existsSync(targetPath)) {
    throw new Error(`Missing required sidecar asset: ${targetPath}`);
  }
}

export function shouldSkipBundledSidecarPath(itemPath) {
  // Bundled sidecar paths may be authored with either separator depending on
  // the host that produced them; match the basename under both conventions.
  const name = path.basename(String(itemPath).replace(/\\/g, "/"));
  return (
    name.startsWith("._")
    || name.endsWith(".pyc")
    || name.endsWith(".pyo")
    || SIDECAR_BUNDLE_IGNORED_NAMES.has(name)
  );
}

export function normalizeSidecarRelativePath(value) {
  return value.replace(/\\/g, "/");
}

export function walkSidecarFiles(rootPath, { skip } = {}) {
  if (!fs.existsSync(rootPath)) {
    return [];
  }
  const files = [];
  const pending = [rootPath];
  while (pending.length > 0) {
    const current = pending.pop();
    for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
      const entryPath = path.join(current, entry.name);
      if (skip && skip(entryPath)) {
        continue;
      }
      if (entry.isDirectory()) {
        pending.push(entryPath);
        continue;
      }
      if (entry.isFile()) {
        files.push(entryPath);
      }
    }
  }
  files.sort((left, right) => left.localeCompare(right));
  return files;
}

export function resolveSidecarBundleTargets({
  extensionDir = path.resolve(__dirname, ".."),
  repoRoot = path.resolve(extensionDir, ".."),
} = {}) {
  const sourceServerDir = path.join(repoRoot, "server");
  const targetServerDir = path.join(extensionDir, "bundled", "server");
  return {
    extensionDir,
    repoRoot,
    sourceServerDir,
    targetServerDir,
    copyTargets: [
      { source: path.join(sourceServerDir, "app"), target: path.join(targetServerDir, "app") },
      { source: path.join(sourceServerDir, "pyproject.toml"), target: path.join(targetServerDir, "pyproject.toml") },
      { source: path.join(sourceServerDir, "README.md"), target: path.join(targetServerDir, "README.md") },
      { source: path.join(sourceServerDir, "run_sidecar.py"), target: path.join(targetServerDir, "run_sidecar.py") },
      ...(fs.existsSync(path.join(sourceServerDir, "uv.lock"))
        ? [{ source: path.join(sourceServerDir, "uv.lock"), target: path.join(targetServerDir, "uv.lock") }]
        : []),
    ],
  };
}

export function resolveSidecarRuntimeManifestTargets(serverDir) {
  return [
    path.join(serverDir, "app"),
    path.join(serverDir, "pyproject.toml"),
    path.join(serverDir, "run_sidecar.py"),
    ...(fs.existsSync(path.join(serverDir, "uv.lock")) ? [path.join(serverDir, "uv.lock")] : []),
  ];
}

export function expandSidecarSnapshotEntries({
  rootDir,
  targets,
  skip = shouldSkipBundledSidecarPath,
} = {}) {
  const entries = [];
  for (const targetPath of targets) {
    ensureExists(targetPath);
    const targetStat = fs.statSync(targetPath);
    if (targetStat.isDirectory()) {
      const files = walkSidecarFiles(targetPath, { skip });
      for (const filePath of files) {
        entries.push({
          absolutePath: filePath,
          relativePath: normalizeSidecarRelativePath(path.relative(rootDir, filePath)),
        });
      }
      continue;
    }
    entries.push({
      absolutePath: targetPath,
      relativePath: normalizeSidecarRelativePath(path.relative(rootDir, targetPath)),
    });
  }
  entries.sort((left, right) => left.relativePath.localeCompare(right.relativePath));
  return entries;
}

export function createSidecarRuntimeSnapshot({ serverDir } = {}) {
  if (!serverDir) {
    throw new Error("createSidecarRuntimeSnapshot requires a serverDir.");
  }

  const entries = expandSidecarSnapshotEntries({
    rootDir: serverDir,
    targets: resolveSidecarRuntimeManifestTargets(serverDir),
  });
  const digest = crypto.createHash("sha256");
  for (const entry of entries) {
    digest.update(entry.relativePath);
    digest.update("\0");
    digest.update(fs.readFileSync(entry.absolutePath));
    digest.update("\0");
  }

  return {
    fileCount: entries.length,
    sha256: digest.digest("hex"),
  };
}

// Keep live modules readable during builds. Replace changed files by rename,
// then prune entries that no longer belong to the manifest.
function mirrorChildren(directory, entries, stagingFile) {
  const existing = fs.lstatSync(directory, { throwIfNoEntry: false });
  if (existing && !existing.isDirectory()) fs.rmSync(directory, { force: true });
  fs.mkdirSync(directory, { recursive: true });
  const names = new Set();
  for (const { source, target } of entries) {
    names.add(path.basename(target));
    const stat = fs.lstatSync(source);
    if (stat.isDirectory()) {
      const children = fs.readdirSync(source).filter(name => !shouldSkipBundledSidecarPath(name));
      mirrorChildren(target, children.map(name => ({
        source: path.join(source, name), target: path.join(target, name),
      })), stagingFile);
      continue;
    }
    if (!stat.isFile()) throw new Error(`Expected a regular sidecar source file: ${source}`);
    const previous = fs.lstatSync(target, { throwIfNoEntry: false });
    if (previous?.isFile() && fs.readFileSync(source).equals(fs.readFileSync(target))) continue;
    fs.copyFileSync(source, stagingFile);
    if (previous?.isDirectory()) fs.rmSync(target, { recursive: true, force: true });
    fs.renameSync(stagingFile, target);
  }
  for (const name of fs.readdirSync(directory)) {
    if (!names.has(name)) fs.rmSync(path.join(directory, name), { recursive: true, force: true });
  }
}

export function bundleSidecar({
  extensionDir = path.resolve(__dirname, ".."),
  repoRoot = path.resolve(extensionDir, ".."),
} = {}) {
  const {
    sourceServerDir,
    targetServerDir,
    copyTargets,
  } = resolveSidecarBundleTargets({ extensionDir, repoRoot });

  for (const { source } of copyTargets) {
    ensureExists(source);
  }

  const staging = fs.mkdtempSync(path.join(extensionDir, ".sidecar-sync-"));
  try {
    mirrorChildren(targetServerDir, copyTargets, path.join(staging, "replacement"));
  } finally {
    fs.rmSync(staging, { recursive: true, force: true });
  }

  return {
    extensionDir,
    repoRoot,
    sourceServerDir,
    targetServerDir,
    copyTargets,
  };
}

if (process.argv[1] && path.resolve(process.argv[1]) === __filename) {
  const result = bundleSidecar();
  console.log(
    `Bundled Trainer sidecar into ${path.relative(result.extensionDir, result.targetServerDir)}`,
  );
}
