import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { createSidecarRuntimeSnapshot } from "./bundle-sidecar.mjs";
import { sanitizePackagedSymlinks } from "./vsix-build-helpers.mjs";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export const SIDECAR_BINARY_MANIFEST_FILE = "trainer-sidecar-manifest.json";
export const PYINSTALLER_VERSION = "6.22.2";
export const SUPPORTED_SIDECAR_TARGETS = [
  "win32-x64",
  "win32-arm64",
  "darwin-x64",
  "darwin-arm64",
  "linux-x64",
  "linux-arm64",
];

export function resolveNativeSidecarTarget({
  platform = process.platform,
  arch = process.arch,
} = {}) {
  const targetPlatform = `${platform}-${arch}`;
  if (!SUPPORTED_SIDECAR_TARGETS.includes(targetPlatform)) {
    throw new Error(
      `Trainer does not support packaging a native sidecar for ${targetPlatform}. Build on a supported target: ${SUPPORTED_SIDECAR_TARGETS.join(", ")}.`,
    );
  }
  return targetPlatform;
}

function fail(message) {
  console.error(message);
  process.exit(1);
}

function ensureExists(targetPath, label) {
  if (!fs.existsSync(targetPath)) {
    fail(`Missing ${label}: ${targetPath}`);
  }
}

export function resolveBinaryBundlePaths({
  extensionDir = path.resolve(__dirname, ".."),
  repoRoot = path.resolve(extensionDir, ".."),
  serverDir = path.join(repoRoot, "server"),
  platform = resolveNativeSidecarTarget(),
  env = process.env,
} = {}) {
  const bundleRoot = path.join(extensionDir, "bundled", "bin", platform);
  const buildRoot = resolveSidecarBuildRoot({ extensionDir, env });
  const distRoot = path.join(buildRoot, "dist");
  const specRoot = path.join(buildRoot, "spec");
  const launcherPath = path.join(serverDir, "run_sidecar.py");
  const entryName = platform.startsWith("win32-") ? "trainer-sidecar.exe" : "trainer-sidecar";
  const manifestPath = path.join(bundleRoot, SIDECAR_BINARY_MANIFEST_FILE);

  return {
    extensionDir,
    repoRoot,
    serverDir,
    platform,
    bundleRoot,
    buildRoot,
    distRoot,
    specRoot,
    launcherPath,
    entryName,
    manifestPath,
  };
}

export function resolveSidecarBuildRoot({
  extensionDir = path.resolve(__dirname, ".."),
  env = process.env,
} = {}) {
  const configuredRoot = String(env.TRAINER_SIDECAR_BUILD_ROOT ?? "").trim();
  if (!configuredRoot) {
    return path.join(extensionDir, ".sidecar-build");
  }
  if (!path.isAbsolute(configuredRoot)) {
    throw new Error(
      "TRAINER_SIDECAR_BUILD_ROOT must be an absolute directory. Its dedicated trainer-sidecar-build child is the only directory that will be cleared.",
    );
  }
  return path.join(path.resolve(configuredRoot), "trainer-sidecar-build");
}

export function clearForeignSidecarBinaries({
  extensionDir = path.resolve(__dirname, ".."),
  targetPlatform = resolveNativeSidecarTarget(),
} = {}) {
  const binaryRoot = path.join(extensionDir, "bundled", "bin");
  if (!fs.existsSync(binaryRoot)) {
    return [];
  }

  const removedTargets = fs
    .readdirSync(binaryRoot, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && entry.name !== targetPlatform)
    .map((entry) => entry.name)
    .sort((left, right) => left.localeCompare(right));
  for (const target of removedTargets) {
    fs.rmSync(path.join(binaryRoot, target), { recursive: true, force: true });
  }
  return removedTargets;
}

export function resolvePythonBin(serverDir, platform = process.platform) {
  const candidates = platform === "win32"
    ? [
        path.join(serverDir, ".venv", "Scripts", "python.exe"),
        path.join(serverDir, ".venv-mac", "Scripts", "python.exe"),
        path.join(serverDir, ".venv", "bin", "python"),
        path.join(serverDir, ".venv-mac", "bin", "python"),
      ]
    : [
        path.join(serverDir, ".venv-mac", "bin", "python"),
        path.join(serverDir, ".venv", "bin", "python"),
        path.join(serverDir, ".venv", "Scripts", "python.exe"),
        path.join(serverDir, ".venv-mac", "Scripts", "python.exe"),
      ];

  const python = candidates.find((candidate) => fs.existsSync(candidate));
  if (!python) {
    fail("Missing local Python environment for sidecar build. Expected server/.venv or server/.venv-mac.");
  }
  return python;
}

function ensurePyInstaller(serverDir) {
  const pythonBin = resolvePythonBin(serverDir);
  const check = spawnSync(pythonBin, ["-m", "PyInstaller", "--version"], {
    cwd: serverDir,
    stdio: "pipe",
    encoding: "utf8",
  });

  if (check.status === 0 && check.stdout.trim() === PYINSTALLER_VERSION) {
    return;
  }

  throw new Error(`Native packaging requires PyInstaller ${PYINSTALLER_VERSION}. ` +
    "Run uv sync --project server --frozen --extra dev --extra build --python 3.12 before packaging.");
}

function runPyInstaller(paths) {
  const { serverDir, buildRoot, distRoot, specRoot, launcherPath } = paths;
  const pythonBin = resolvePythonBin(serverDir);
  fs.rmSync(buildRoot, { recursive: true, force: true });
  fs.mkdirSync(buildRoot, { recursive: true });

  const args = [
    "-m",
    "PyInstaller",
    "--noconfirm",
    "--clean",
    "--onedir",
    "--name",
    "trainer-sidecar",
    "--collect-data",
    "app.features.learning.training",
    "--collect-data",
    "app.llm.provider",
    "--distpath",
    distRoot,
    "--workpath",
    path.join(buildRoot, "work"),
    "--specpath",
    specRoot,
    "--hidden-import",
    "uvicorn.logging",
    "--hidden-import",
    "uvicorn.loops.asyncio",
    "--hidden-import",
    "uvicorn.protocols.http.h11_impl",
    "--hidden-import",
    "uvicorn.lifespan.on",
    "--hidden-import",
    "websockets.sync.client",
    "--hidden-import",
    "pydantic.deprecated.decorator",
    "--hidden-import",
    "openai",
    "--hidden-import",
    "openai._client",
    "--hidden-import",
    "openai._base_client",
    "--hidden-import",
    "openai.types",
    // `tiktoken` loads its encoding plugins out of the `tiktoken_ext`
    // namespace package with `pkgutil.iter_modules` plus a dynamic import,
    // which PyInstaller's static analysis cannot see, and `import tiktoken`
    // itself needs that namespace package to exist in the frozen binary.
    "--hidden-import",
    "tiktoken",
    "--hidden-import",
    "tiktoken_ext",
    "--hidden-import",
    "tiktoken_ext.openai_public",
    // The sidecar app, standalone study mode, and isolated PDF worker are
    // imported lazily by the launcher; name all of them for PyInstaller.
    "--hidden-import",
    "app.main",
    "--hidden-import",
    "app.standalone",
    "--hidden-import",
    "app.features.library.resources.pdf_worker",
    // Loaded through `importlib.import_module` / `optional_import` at call
    // time, so PyInstaller's static analysis cannot see them and the frozen
    // sidecar would silently lose the capability. `server/tests/
    // test_frozen_sidecar_packaging_guardrails.py` keeps this list honest.
    "--hidden-import",
    "trafilatura",
    "--hidden-import",
    "tree_sitter",
    "--hidden-import",
    "tree_sitter_python",
    "--hidden-import",
    "tree_sitter_language_pack",
    "--hidden-import",
    "yaml",
    // PyInstaller bundles modules, not `.dist-info` directories. These
    // distributions read their own metadata while being imported
    // (`pydantic_ai` and `genai_prices` build `__version__` from
    // `importlib.metadata.version`, `pydantic_ai.workspaces._host` reads the
    // `anyio` version, `httpx2` / `httpcore2` / `trafilatura` read their own),
    // so without their metadata the frozen sidecar dies at import with
    // `PackageNotFoundError` while every source-level gate stays green.
    // `server/tests/test_frozen_sidecar_metadata_guardrails.py` keeps this list honest.
    "--copy-metadata",
    "anyio",
    "--copy-metadata",
    "genai_prices",
    "--copy-metadata",
    "httpcore2",
    "--copy-metadata",
    "httpx2",
    "--copy-metadata",
    "pydantic_ai_slim",
    "--copy-metadata",
    "trafilatura",
    // Exclude dev-only, unused, or heavy optional modules so the frozen binary
    // ships fewer native libraries and pays far less cold-start OS scanning.
    // `markitdown` (and its magika -> onnxruntime + sympy + numpy tree) was removed
    // in favor of Trainer's built-in pure-Python OpenXML/ODF/RTF/EPUB/EML parsers.
    ...[
      "numpy",
      "onnxruntime",
      "sympy",
      "magika",
      "watchfiles",
      "uvloop",
      "httptools",
      "wsproto",
      "qdrant_client",
      "grpc",
      "scipy",
      "pytest",
      "hypothesis",
      "pylsp",
      "jedi",
      "tkinter",
      "_tkinter",
      "matplotlib",
      "pandas",
      "IPython",
      "pip",
      "setuptools",
      "wheel",
    ].flatMap((mod) => ["--exclude-module", mod]),
    launcherPath,
  ];

  const result = spawnSync(pythonBin, args, {
    cwd: serverDir,
    stdio: "inherit",
  });

  if (result.status !== 0) {
    fail("PyInstaller build failed.");
  }
}

function copyBundle(paths) {
  const { distRoot, bundleRoot, entryName } = paths;
  const sourceDir = path.join(distRoot, "trainer-sidecar");
  const sourceExecutable = path.join(sourceDir, entryName);

  ensureExists(sourceDir, "built sidecar directory");
  ensureExists(sourceExecutable, "built sidecar executable");
  ensureExists(
    path.join(sourceDir, "_internal", "app", "features", "learning", "training", "guided_training_scenario_packs.json"),
    "bundled training scenario catalog",
  );
  ensureExists(
    path.join(sourceDir, "_internal", "app", "llm", "provider", "model_specs.json"),
    "bundled canonical model spec table",
  );

  fs.rmSync(bundleRoot, { recursive: true, force: true });
  fs.mkdirSync(path.dirname(bundleRoot), { recursive: true });
  fs.cpSync(sourceDir, bundleRoot, { recursive: true, verbatimSymlinks: true });
  sanitizePackagedSymlinks({
    extensionDir: paths.extensionDir,
    packagedTrees: [path.join("bundled", "bin", paths.platform)],
  });
  copyCondaRuntimeDlls({ serverDir: paths.serverDir, internalDir: path.join(bundleRoot, "_internal") });
  pruneBabelLocaleData(path.join(bundleRoot, "_internal"));
  copyWindowsAppContainerHelper({ extensionDir: paths.extensionDir, bundleRoot, platform: paths.platform });

  const bundledExecutable = path.join(bundleRoot, entryName);
  if (!paths.platform.startsWith("win32-")) {
    fs.chmodSync(bundledExecutable, 0o755);
  }
}

function copyWindowsAppContainerHelper({ extensionDir, bundleRoot, platform }) {
  if (!platform.startsWith("win32-")) {
    return;
  }
  const repoRoot = path.resolve(extensionDir, "..");
  const candidate = path.join(
    repoRoot,
    "tools",
    "trainer-win-sandbox",
    "target",
    "release",
    "trainer-win-sandbox.exe",
  );
  if (!fs.existsSync(candidate) && process.platform === "win32") {
    const cargoDir = path.join(repoRoot, "tools", "trainer-win-sandbox");
    if (fs.existsSync(path.join(cargoDir, "Cargo.toml"))) {
      const built = spawnSync("cargo", ["build", "--release"], { cwd: cargoDir, stdio: "inherit" });
      if (built.status !== 0) {
        fail(`Failed to build trainer-win-sandbox.exe (exit=${built.status}).`);
      }
    }
  }
  if (fs.existsSync(candidate)) {
    const probe = spawnSync(candidate, ["--probe"], { encoding: "utf8", timeout: 5000 });
    const stdout = String(probe.stdout ?? "").toLowerCase();
    if (probe.status !== 0 || !stdout.includes("ephemeral-sid-v2")) {
      throw new Error(
        `Refusing to bundle non-ephemeral-sid-v2 trainer-win-sandbox.exe (exit=${probe.status}, stdout=${stdout.trim()}).`,
      );
    }
    fs.copyFileSync(candidate, path.join(bundleRoot, "trainer-win-sandbox.exe"));
    console.log("Bundled native Windows AppContainer sandbox helper (ephemeral-sid-v2 trainer-win-sandbox.exe).");
  }
}

const KEPT_BABEL_LOCALE_PREFIXES = new Set([
  "root", "en", "zh", "es", "fr", "de", "ja", "ko", "pt", "ru", "ar", "it", "nl", "pl", "tr", "vi",
]);

function pruneBabelLocaleData(internalDir) {
  const localeDir = path.join(internalDir, "babel", "locale-data");
  if (!fs.existsSync(localeDir)) {
    return;
  }
  for (const entry of fs.readdirSync(localeDir)) {
    if (!entry.endsWith(".dat")) continue;
    const stem = entry.slice(0, -4);
    const prefix = stem.split("_")[0].toLowerCase();
    if (!KEPT_BABEL_LOCALE_PREFIXES.has(prefix)) {
      fs.rmSync(path.join(localeDir, entry), { force: true });
    }
  }
}

function copyCondaRuntimeDlls({ serverDir, internalDir }) {
  // Conda-style interpreters keep the DLLs that extension modules
  // (ctypes/_sqlite3/ssl) load at runtime in <base>/Library/bin, which
  // PyInstaller does not scan. Copy the known runtime set if present.
  if (!fs.existsSync(internalDir)) {
    return;
  }
  let baseDir = "";
  try {
    const cfgPath = path.join(serverDir, ".venv", "pyvenv.cfg");
    if (fs.existsSync(cfgPath)) {
      const cfg = fs.readFileSync(cfgPath, "utf8");
      baseDir = (cfg.match(/home\s*=\s*(.+)/) || [])[1]?.trim() || "";
    }
  } catch {
    return;
  }
  if (!baseDir) {
    return;
  }
  const condaBin = path.join(baseDir, "Library", "bin");
  if (!fs.existsSync(condaBin)) {
    return;
  }
  const runtimeDlls = [
    "ffi-8.dll",
    "sqlite3.dll",
    "liblzma.dll",
    "zlib1.dll",
    "libbz2.dll",
    "libcrypto-3-x64.dll",
    "libssl-3-x64.dll",
    "libcrypto-1_1-x64.dll",
    "libssl-1_1-x64.dll",
  ];
  let copied = 0;
  for (const name of runtimeDlls) {
    const from = path.join(condaBin, name);
    if (fs.existsSync(from)) {
      fs.copyFileSync(from, path.join(internalDir, name));
      copied += 1;
    }
  }
  if (copied > 0) {
    console.log(`Copied ${copied} conda runtime DLL(s) into the sidecar bundle.`);
  }
}

export function createSidecarBinaryManifest(paths) {
  const { serverDir, platform, entryName } = paths;
  return {
    manifestVersion: 1,
    platform,
    entryName,
    generatedAt: new Date().toISOString(),
    sourceSnapshot: createSidecarRuntimeSnapshot({ serverDir }),
  };
}

function recordBuildEnvironment(paths) {
  const pythonBin = resolvePythonBin(paths.serverDir);
  const result = spawnSync(pythonBin, ["-c", "import importlib.metadata, json, platform; print(json.dumps({'python': platform.python_version(), 'dependencies': dict(sorted((dist.metadata['Name'], dist.version) for dist in importlib.metadata.distributions()))}))"],
    { cwd: paths.serverDir, encoding: "utf8" });
  if (result.status !== 0) {
    throw new Error("Cannot record the native sidecar dependency environment.");
  }
  return JSON.parse(result.stdout);
}

export function writeSidecarBinaryManifest(paths) {
  const manifest = createSidecarBinaryManifest(paths);
  fs.mkdirSync(paths.bundleRoot, { recursive: true });
  fs.writeFileSync(paths.manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, "utf8");
  return manifest;
}

export function bundleSidecarBinary(options = {}) {
  const paths = resolveBinaryBundlePaths(options);

  ensureExists(paths.serverDir, "server directory");
  resolvePythonBin(paths.serverDir);
  ensureExists(paths.launcherPath, "server sidecar launcher");

  ensurePyInstaller(paths.serverDir);
  runPyInstaller(paths);
  copyBundle(paths);
  const manifest = { ...createSidecarBinaryManifest(paths), buildEnvironment: recordBuildEnvironment(paths) };
  fs.writeFileSync(paths.manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, "utf8");

  return {
    ...paths,
    manifest,
  };
}

if (process.argv[1] && path.resolve(process.argv[1]) === __filename) {
  const result = bundleSidecarBinary();
  console.log(
    `Bundled Trainer sidecar binary into ${path.relative(result.extensionDir, result.bundleRoot)}`,
  );
}
