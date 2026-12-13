import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { readZipEntries, readZipEntry } from "./vsix-archive.mjs";

import {
  createSidecarRuntimeSnapshot,
  normalizeSidecarRelativePath,
  resolveSidecarBundleTargets,
  shouldSkipBundledSidecarPath,
  walkSidecarFiles,
} from "./bundle-sidecar.mjs";
import {
  SIDECAR_BINARY_MANIFEST_FILE,
  resolveNativeSidecarTarget,
} from "./bundle-sidecar-binary.mjs";
import { verifyBrowserCaptureBundle } from "./bundle-browser-capture.mjs";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const EXPECTED_SIDECAR_BINARY_TARGETS = ["win32-x64", "darwin-arm64", "darwin-x64", "linux-x64"];

export function resolveBundledBinaryCandidates(
  extensionDir,
  targetPlatform = resolveNativeSidecarTarget(),
) {
  const executableName =
    targetPlatform.startsWith("win32-") ? "trainer-sidecar.exe" : "trainer-sidecar";
  const bundledBinaryDir = path.join(
    extensionDir,
    "bundled",
    "bin",
    targetPlatform,
  );
  return {
    bundledBinaryDir,
    candidates: [
      path.join(bundledBinaryDir, executableName),
      path.join(bundledBinaryDir, "trainer-sidecar", executableName),
    ],
  };
}

function collectBundledMetadataJunk(rootPath) {
  return walkSidecarFiles(rootPath, { skip: () => false })
    .filter((entryPath) => shouldSkipBundledSidecarPath(entryPath))
    .map((entryPath) => normalizeSidecarRelativePath(path.relative(rootPath, entryPath)));
}

function expandSidecarBundleEntries({ copyTargets, targetServerDir }) {
  const entries = [];
  for (const target of copyTargets) {
    const sourceStat = fs.statSync(target.source);
    if (sourceStat.isDirectory()) {
      const sourceFiles = walkSidecarFiles(target.source, {
        skip: shouldSkipBundledSidecarPath,
      });
      for (const sourceFile of sourceFiles) {
        const relativeFromSource = path.relative(target.source, sourceFile);
        const bundledTarget = path.join(target.target, relativeFromSource);
        entries.push({
          bundledRelativePath: normalizeSidecarRelativePath(
            path.relative(targetServerDir, bundledTarget),
          ),
          sourcePath: sourceFile,
          bundledPath: bundledTarget,
        });
      }
      continue;
    }
    entries.push({
      bundledRelativePath: normalizeSidecarRelativePath(
        path.relative(targetServerDir, target.target),
      ),
      sourcePath: target.source,
      bundledPath: target.target,
    });
  }
  entries.sort((left, right) =>
    left.bundledRelativePath.localeCompare(right.bundledRelativePath),
  );
  return entries;
}

export function verifySidecarBundleParity({
  extensionDir = path.resolve(__dirname, ".."),
  repoRoot = path.resolve(extensionDir, ".."),
} = {}) {
  const bundleTargets = resolveSidecarBundleTargets({ extensionDir, repoRoot });
  const expectedEntries = expandSidecarBundleEntries(bundleTargets);
  const expectedRelativePaths = new Set(
    expectedEntries.map((entry) => entry.bundledRelativePath),
  );
  const actualBundledFiles = walkSidecarFiles(bundleTargets.targetServerDir, {
    skip: shouldSkipBundledSidecarPath,
  }).map((entryPath) =>
    normalizeSidecarRelativePath(path.relative(bundleTargets.targetServerDir, entryPath)),
  );

  const missingBundledFiles = expectedEntries
    .filter((entry) => !fs.existsSync(entry.bundledPath))
    .map((entry) => entry.bundledRelativePath);

  const unexpectedBundledFiles = actualBundledFiles.filter(
    (relativePath) => !expectedRelativePaths.has(relativePath),
  );

  const contentMismatches = expectedEntries
    .filter((entry) => fs.existsSync(entry.bundledPath))
    .filter((entry) => {
      const sourceBytes = fs.readFileSync(entry.sourcePath);
      const bundledBytes = fs.readFileSync(entry.bundledPath);
      return !sourceBytes.equals(bundledBytes);
    })
    .map((entry) => entry.bundledRelativePath);

  return {
    sourceServerDir: bundleTargets.sourceServerDir,
    targetServerDir: bundleTargets.targetServerDir,
    checkedFileCount: expectedEntries.length,
    missingBundledFiles,
    unexpectedBundledFiles,
    contentMismatches,
  };
}

function snapshotsMatch(expectedSnapshot, actualSnapshot) {
  return (
    Boolean(actualSnapshot) &&
    expectedSnapshot.fileCount === actualSnapshot.fileCount &&
    expectedSnapshot.sha256 === actualSnapshot.sha256
  );
}

function normalizeSnapshot(value) {
  if (!value || typeof value !== "object") {
    return undefined;
  }
  const fileCount = Number(value.fileCount);
  const sha256 = typeof value.sha256 === "string" ? value.sha256.trim() : "";
  if (!Number.isInteger(fileCount) || fileCount < 0 || !/^[a-f0-9]{64}$/i.test(sha256)) {
    return undefined;
  }
  return {
    fileCount,
    sha256,
  };
}

export function verifyBundledBinaryManifest({
  extensionDir = path.resolve(__dirname, ".."),
  repoRoot = path.resolve(extensionDir, ".."),
  serverDir = path.join(repoRoot, "server"),
  targetPlatform = `${process.platform}-${process.arch}`,
} = {}) {
  const binaryPaths = resolveBundledBinaryTargetPaths({ extensionDir, targetPlatform, serverDir });
  const manifestRelativePath = normalizeSidecarRelativePath(
    path.relative(extensionDir, binaryPaths.manifestPath),
  );
  const reportBase = {
    targetPlatform: binaryPaths.targetPlatform,
    executableCandidates: binaryPaths.executableCandidates,
  };
  const errors = [];
  let expectedSourceSnapshot;

  if (!fs.existsSync(binaryPaths.serverDir)) {
    errors.push(
      `Expected sidecar source directory missing for binary verification: ${normalizeSidecarRelativePath(path.relative(extensionDir, binaryPaths.serverDir))}`,
    );
    return {
      ...reportBase,
      manifestPath: binaryPaths.manifestPath,
      manifestRelativePath,
      exists: fs.existsSync(binaryPaths.manifestPath),
      expectedSourceSnapshot: undefined,
      actualSourceSnapshot: undefined,
      manifest: undefined,
      errors,
    };
  }

  try {
    expectedSourceSnapshot = createSidecarRuntimeSnapshot({
      serverDir: binaryPaths.serverDir,
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    errors.push(
      `Expected sidecar source snapshot could not be computed: ${normalizeSidecarRelativePath(path.relative(extensionDir, binaryPaths.serverDir))} (${message})`,
    );
    return {
      ...reportBase,
      manifestPath: binaryPaths.manifestPath,
      manifestRelativePath,
      exists: fs.existsSync(binaryPaths.manifestPath),
      expectedSourceSnapshot: undefined,
      actualSourceSnapshot: undefined,
      manifest: undefined,
      errors,
    };
  }

  if (!fs.existsSync(binaryPaths.manifestPath)) {
    errors.push(`Bundled sidecar binary manifest missing: ${manifestRelativePath}`);
    return {
      ...reportBase,
      manifestPath: binaryPaths.manifestPath,
      manifestRelativePath,
      exists: false,
      expectedSourceSnapshot,
      actualSourceSnapshot: undefined,
      manifest: undefined,
      errors,
    };
  }

  let manifest;
  try {
    manifest = JSON.parse(fs.readFileSync(binaryPaths.manifestPath, "utf8"));
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    errors.push(
      `Bundled sidecar binary manifest is invalid JSON: ${manifestRelativePath} (${message})`,
    );
    return {
      ...reportBase,
      manifestPath: binaryPaths.manifestPath,
      manifestRelativePath,
      exists: true,
      expectedSourceSnapshot,
      actualSourceSnapshot: undefined,
      manifest: undefined,
      errors,
    };
  }

  const actualSourceSnapshot = normalizeSnapshot(manifest?.sourceSnapshot);
  if (manifest?.manifestVersion !== 1) {
    errors.push(
      `Bundled sidecar binary manifest has unsupported version: ${manifestRelativePath}`,
    );
  }
  if (manifest?.platform !== binaryPaths.targetPlatform) {
    errors.push(
      `Bundled sidecar binary manifest targets ${String(manifest?.platform ?? "") || "unknown"}, expected ${binaryPaths.targetPlatform}: ${manifestRelativePath}`,
    );
  }
  if (manifest?.entryName !== binaryPaths.entryName) {
    errors.push(
      `Bundled sidecar binary manifest entry mismatch: ${manifestRelativePath}`,
    );
  }
  if (!actualSourceSnapshot) {
    errors.push(
      `Bundled sidecar binary manifest is missing a valid source snapshot: ${manifestRelativePath}`,
    );
  } else if (!snapshotsMatch(expectedSourceSnapshot, actualSourceSnapshot)) {
    errors.push(
      `Bundled sidecar binary drift detected: ${manifestRelativePath} (${actualSourceSnapshot.sha256} != ${expectedSourceSnapshot.sha256})`,
    );
  }

  return {
    ...reportBase,
    manifestPath: binaryPaths.manifestPath,
    manifestRelativePath,
    exists: true,
    expectedSourceSnapshot,
    actualSourceSnapshot,
    manifest,
    errors,
  };
}

function resolveBundledBinaryTargetPaths({ extensionDir, targetPlatform, serverDir }) {
  const entryName = targetPlatform.startsWith("win32-")
    ? "trainer-sidecar.exe"
    : "trainer-sidecar";
  const bundleRoot = path.join(extensionDir, "bundled", "bin", targetPlatform);
  return {
    targetPlatform,
    serverDir,
    entryName,
    bundleRoot,
    manifestPath: path.join(bundleRoot, SIDECAR_BINARY_MANIFEST_FILE),
    executableCandidates: [
      path.join(bundleRoot, entryName),
      path.join(bundleRoot, "trainer-sidecar", entryName),
    ],
  };
}

function listBundledBinaryTargets(extensionDir) {
  const binaryRoot = path.join(extensionDir, "bundled", "bin");
  if (!fs.existsSync(binaryRoot)) {
    return [];
  }
  return fs
    .readdirSync(binaryRoot, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort((left, right) => left.localeCompare(right));
}

export function verifyBundledBinaryTargets({
  extensionDir = path.resolve(__dirname, ".."),
  repoRoot = path.resolve(extensionDir, ".."),
  serverDir = path.join(repoRoot, "server"),
} = {}) {
  const targets = listBundledBinaryTargets(extensionDir);
  const reports = targets.map((targetPlatform) => {
    const report = verifyBundledBinaryManifest({
      extensionDir,
      repoRoot,
      serverDir,
      targetPlatform,
    });
    const executablePath = report.executableCandidates.find((candidate) => fs.existsSync(candidate));
    if (!executablePath) {
      report.errors.push(
        `Bundled sidecar binary executable missing: ${normalizeSidecarRelativePath(path.relative(extensionDir, report.executableCandidates[0]))}`,
      );
    }
    return {
      ...report,
      executablePath,
    };
  });
  const presentTargets = new Set(targets);
  const missingExpectedTargets = EXPECTED_SIDECAR_BINARY_TARGETS.filter(
    (targetPlatform) => !presentTargets.has(targetPlatform),
  );
  const invalidTargets = reports.filter((report) => report.errors.length > 0).map((report) => report.targetPlatform);
  return {
    expectedTargets: [...EXPECTED_SIDECAR_BINARY_TARGETS],
    reports,
    missingExpectedTargets,
    invalidTargets,
    complete: missingExpectedTargets.length === 0 && invalidTargets.length === 0,
  };
}

export function verifyWebviewDist({
  webviewDistDir,
} = {}) {
  const requiredEntries = ["index.html", "vscode-preview.html"];
  const missingEntries = requiredEntries.filter((entry) => !fs.existsSync(path.join(webviewDistDir, entry)));
  const missingAssets = [];
  const invalidReferences = [];
  const references = [];
  for (const entry of requiredEntries) {
    const entryPath = path.join(webviewDistDir, entry);
    if (!fs.existsSync(entryPath)) continue;
    const html = fs.readFileSync(entryPath, "utf8");
    for (const match of html.matchAll(/(?:src|href)=["']([^"']+)["']/gi)) {
      const reference = match[1];
      if (/^(?:[a-z]+:|\/\/|data:|#)/i.test(reference)) continue;
      const cleanReference = reference.split(/[?#]/, 1)[0];
      const resolved = path.resolve(path.dirname(entryPath), cleanReference);
      if (resolved !== webviewDistDir && !resolved.startsWith(`${path.resolve(webviewDistDir)}${path.sep}`)) {
        invalidReferences.push({ entry, reference });
        continue;
      }
      references.push({ entry, reference });
      if (!fs.existsSync(resolved)) missingAssets.push({ entry, reference });
    }
  }
  return {
    requiredEntries,
    missingEntries,
    missingAssets,
    invalidReferences,
    references,
    ok: missingEntries.length === 0 && missingAssets.length === 0 && invalidReferences.length === 0,
  };
}

const REMOTE_COMPANION_RELATIVE_PATH = path.join("bundled", "remote", "trainer-workspace-companion.vsix");

/** The subjects a Trainer package must be able to teach out of the box. */
export const SHIPPED_SUBJECT_PROFILES = [
  "code",
  "literature",
  "french-writing",
  "german-grammar",
  "japanese-learning",
];
const SUBJECT_PROFILES_RELATIVE_DIR = path.join("app", "features", "learning", "training", "profiles");

function isNonEmptyFile(filePath) {
  try {
    return fs.statSync(filePath).isFile() && fs.statSync(filePath).size > 0;
  } catch {
    return false;
  }
}

function missingProfilesIn(directory) {
  return SHIPPED_SUBJECT_PROFILES.filter(
    (name) => !isNonEmptyFile(path.join(directory, `${name}.profile.json`)),
  );
}

/**
 * The subject profiles are package data, and every layout that can start a
 * sidecar must carry them: the bundled `server/app` tree and the frozen
 * binary. They used to sit at the repository root, so a packaged Trainer
 * shipped none and every language-learning subject fell back to the code
 * profile without a word.
 */
export function verifySubjectProfilesShipped({ targetServerDir, bundledBinaryPath } = {}) {
  const errors = [];
  const sourceDir = path.join(targetServerDir, SUBJECT_PROFILES_RELATIVE_DIR);
  for (const name of missingProfilesIn(sourceDir)) {
    errors.push(
      `Bundled sidecar source lacks the "${name}" subject profile (${normalizeSidecarRelativePath(
        path.join(SUBJECT_PROFILES_RELATIVE_DIR, `${name}.profile.json`),
      )}).`,
    );
  }

  if (bundledBinaryPath && fs.existsSync(bundledBinaryPath)) {
    const binaryDir = path.dirname(bundledBinaryPath);
    // PyInstaller's onedir layout keeps data in `_internal` beside the
    // executable (older specs use the executable's own directory). A build
    // that carries package data at all carries it there, so the profiles are
    // required as soon as that directory exists.
    const frozenDir = [path.join(binaryDir, "_internal"), binaryDir].find((directory) =>
      fs.existsSync(path.join(directory, "app")),
    );
    if (frozenDir) {
      for (const name of missingProfilesIn(path.join(frozenDir, SUBJECT_PROFILES_RELATIVE_DIR))) {
        errors.push(`The frozen sidecar lacks the "${name}" subject profile.`);
      }
    }
  }
  return { ok: errors.length === 0, errors };
}
const REMOTE_COMPANION_PACKAGE_RELATIVE_PATH = path.join("..", "remote-extension", "package.json");

/**
 * The bundled Remote Workspace Companion VSIX must exist and contain the
 * compiled entrypoint its manifest `main` field promises. ZIP file names are
 * stored uncompressed, so a byte scan for the entry path is sufficient here.
 */
export function verifyRemoteCompanionBundle({ extensionDir } = {}) {
  const vsixPath = path.join(extensionDir, REMOTE_COMPANION_RELATIVE_PATH);
  if (!fs.existsSync(vsixPath)) {
    return {
      ok: false,
      vsixRelativePath: REMOTE_COMPANION_RELATIVE_PATH,
      errors: [
        `Bundled Remote Workspace Companion VSIX is missing: ${REMOTE_COMPANION_RELATIVE_PATH}. Run "npm run package:remote-companion" first.`,
      ],
    };
  }
  const manifestPath = path.resolve(extensionDir, REMOTE_COMPANION_PACKAGE_RELATIVE_PATH);
  let mainField = "";
  let manifest;
  try {
    manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
    mainField = String(manifest.main ?? "").trim();
  } catch (error) {
    return {
      ok: false,
      vsixRelativePath: REMOTE_COMPANION_RELATIVE_PATH,
      errors: [`Remote companion package.json is unreadable: ${error instanceof Error ? error.message : String(error)}`],
    };
  }
  if (!mainField) {
    return {
      ok: false,
      vsixRelativePath: REMOTE_COMPANION_RELATIVE_PATH,
      errors: ["Remote companion package.json has no main entrypoint."],
    };
  }
  const entryName = `extension/${mainField.replace(/^\.\//, "")}`;
  const errors = [];
  try {
    const bytes = fs.readFileSync(vsixPath);
    const entries = readZipEntries(bytes);
    if (!entries.has(entryName)) {
      errors.push(`Bundled Remote Workspace Companion VSIX lacks its entrypoint ${entryName}.`);
    }
    const packageEntry = entries.get("extension/package.json");
    if (!packageEntry) {
      errors.push("Bundled Remote Workspace Companion VSIX lacks extension/package.json.");
    } else {
      const packaged = JSON.parse(readZipEntry(bytes, packageEntry).toString("utf8"));
      for (const field of ["name", "version", "main"]) {
        if (packaged[field] !== manifest[field]) {
          errors.push(`Bundled Remote Workspace Companion ${field} differs from current source.`);
        }
      }
      if (!packaged.extensionKind?.includes("workspace")) {
        errors.push("Bundled Remote Workspace Companion must run on the workspace host.");
      }
    }
  } catch (error) {
    errors.push(`Bundled Remote Workspace Companion archive is invalid: ${error instanceof Error ? error.message : String(error)}`);
  }
  return {
    ok: errors.length === 0,
    vsixRelativePath: REMOTE_COMPANION_RELATIVE_PATH,
    errors,
  };
}

function findExternalExtensionRuntimeRequires(extensionDir) {
  const roots = [
    path.join(extensionDir, "dist", "extension", "src"),
    path.join(extensionDir, "dist", "shared", "src"),
  ];
  const disallowed = [];
  const builtins = new Set([
    "assert", "buffer", "child_process", "crypto", "dgram", "dns", "events", "fs",
    "http", "https", "module", "net", "os", "path", "perf_hooks", "process",
    "querystring", "readline", "stream", "string_decoder", "timers", "tls", "tty",
    "url", "util", "v8", "vm", "worker_threads", "zlib",
  ]);
  for (const root of roots) {
    if (!fs.existsSync(root)) continue;
    for (const filePath of walkSidecarFiles(root, { skip: () => false })) {
      if (!filePath.endsWith(".js") && !filePath.endsWith(".cjs")) continue;
      const content = fs.readFileSync(filePath, "utf8");
      for (const match of content.matchAll(/\brequire\(\s*["']([^"']+)["']\s*\)/g)) {
        const spec = match[1];
        if (spec.startsWith(".") || spec.startsWith("/") || spec.startsWith("node:") || spec === "vscode") {
          continue;
        }
        const bare = spec.split("/")[0];
        if (builtins.has(bare)) continue;
        disallowed.push({
          file: normalizeSidecarRelativePath(path.relative(extensionDir, filePath)),
          specifier: spec,
        });
      }
    }
  }
  return disallowed;
}

export function verifyPackage({
  extensionDir = path.resolve(__dirname, ".."),
  repoRoot = path.resolve(extensionDir, ".."),
  targetPlatform,
  env = process.env,
} = {}) {
  const { targetServerDir } = resolveSidecarBundleTargets({ extensionDir, repoRoot });
  const nativeTarget = resolveNativeSidecarTarget();
  const packageTarget = resolvePackageTarget({ targetPlatform, env, nativeTarget });
  const { bundledBinaryDir, candidates: bundledBinaryCandidates } =
    resolveBundledBinaryCandidates(extensionDir, packageTarget);
  const bundledBinaryPath = bundledBinaryCandidates.find((candidate) =>
    fs.existsSync(candidate),
  );
  const requiredPaths = [
    {
      label: "extension entrypoint",
      path: path.join(extensionDir, "dist", "extension", "src", "extension.js"),
    },
    {
      label: "bundled pdfjs module",
      path: path.join(extensionDir, "dist", "pdfjs", "pdf.mjs"),
    },
    {
      label: "bundled pdfjs worker",
      path: path.join(extensionDir, "dist", "pdfjs", "pdf.worker.mjs"),
    },
    {
      label: "webview bundle html",
      path: path.join(extensionDir, "webview", "dist", "index.html"),
    },
    {
      label: "bundled sidecar source",
      path: path.join(targetServerDir, "run_sidecar.py"),
    },
    {
      label: "bundled sidecar binary directory",
      path: bundledBinaryDir,
    },
    {
      label: "bundled sidecar executable",
      path:
        bundledBinaryPath ??
        bundledBinaryCandidates[0],
    },
  ];

  const missingRequiredPaths = requiredPaths
    .filter((item) => !fs.existsSync(item.path))
    .map((item) => ({
      label: item.label,
      relativePath: normalizeSidecarRelativePath(path.relative(extensionDir, item.path)),
    }));

  const webviewDist = verifyWebviewDist({
    webviewDistDir: path.join(extensionDir, "webview", "dist"),
  });
  const remoteCompanion = verifyRemoteCompanionBundle({ extensionDir });
  // The capture bundle is staged from repo-root browser-extension/ by the
  // prepublish chain. It is asserted whenever that source exists, so a package
  // built from this repository always ships an installable capture extension.
  const browserCapture = verifyBrowserCaptureBundle({ extensionDir, repoRoot });
  const sidecarParity = verifySidecarBundleParity({ extensionDir, repoRoot });
  const binaryManifest = verifyBundledBinaryManifest({
    extensionDir,
    repoRoot,
    targetPlatform: packageTarget,
  });
  const binaryTargetCoverage = verifyBundledBinaryTargets({ extensionDir, repoRoot });
  const subjectProfiles = verifySubjectProfilesShipped({
    targetServerDir,
    bundledBinaryPath: bundledBinaryPath ?? bundledBinaryCandidates[0],
  });
  const metadataJunk = [
    ...collectBundledMetadataJunk(targetServerDir).map((relativePath) => ({
      scope: "bundled/server",
      relativePath,
    })),
    ...collectBundledMetadataJunk(bundledBinaryDir).map((relativePath) => ({
      scope: `bundled/bin/${packageTarget}`,
      relativePath,
    })),
  ];

  const externalRuntimeRequires = findExternalExtensionRuntimeRequires(extensionDir);

  const ok =
    missingRequiredPaths.length === 0 &&
    externalRuntimeRequires.length === 0 &&
    webviewDist.ok &&
    remoteCompanion.ok &&
    subjectProfiles.ok &&
    (browserCapture.ok || !browserCapture.staged) &&
    metadataJunk.length === 0 &&
    sidecarParity.missingBundledFiles.length === 0 &&
    sidecarParity.unexpectedBundledFiles.length === 0 &&
    sidecarParity.contentMismatches.length === 0 &&
    binaryManifest.errors.length === 0;

  return {
    ok,
    extensionDir,
    repoRoot,
    missingRequiredPaths,
    externalRuntimeRequires,
    webviewDist,
    remoteCompanion,
    subjectProfiles,
    browserCapture,
    metadataJunk,
    sidecarParity,
    binaryManifest,
    nativeTarget,
    targetPlatform: packageTarget,
    binaryTargetCoverage,
  };
}

export function resolvePackageTarget({
  targetPlatform,
  env = process.env,
  nativeTarget = resolveNativeSidecarTarget(),
} = {}) {
  const configuredTarget = String(env.TRAINER_VSIX_TARGET ?? "").trim();
  const requestedTarget = (targetPlatform ?? configuredTarget) || nativeTarget;
  if (requestedTarget !== nativeTarget) {
    throw new Error(
      `Trainer packages a native sidecar for ${nativeTarget}; refusing to label it as ${requestedTarget}. Build the VSIX on its target platform instead.`,
    );
  }
  return nativeTarget;
}

export function formatPackageVerificationErrors(report) {
  const lines = [];
  for (const item of report.missingRequiredPaths) {
    lines.push(`- Missing ${item.label}: ${item.relativePath}`);
  }
  for (const item of report.externalRuntimeRequires ?? []) {
    lines.push(`- Unbundled external require("${item.specifier}") in ${item.file} (VSIX strips node_modules)`);
  }
  for (const entry of report.webviewDist?.missingEntries ?? []) {
    lines.push(`- Missing webview entry: webview/dist/${entry}`);
  }
  for (const item of report.webviewDist?.missingAssets ?? []) {
    lines.push(`- Missing webview asset referenced by ${item.entry}: ${item.reference}`);
  }
  for (const item of report.webviewDist?.invalidReferences ?? []) {
    lines.push(`- Invalid webview asset reference in ${item.entry}: ${item.reference}`);
  }
  for (const message of report.remoteCompanion?.errors ?? []) {
    lines.push(`- ${message}`);
  }
  for (const message of report.subjectProfiles?.errors ?? []) {
    lines.push(`- ${message}`);
  }
  for (const message of report.browserCapture?.errors ?? []) {
    lines.push(`- ${message}`);
  }
  for (const item of report.metadataJunk) {
    lines.push(`- Metadata junk in ${item.scope}: ${item.relativePath}`);
  }
  for (const relativePath of report.sidecarParity.missingBundledFiles) {
    lines.push(`- Bundled sidecar file missing: bundled/server/${relativePath}`);
  }
  for (const relativePath of report.sidecarParity.unexpectedBundledFiles) {
    lines.push(`- Unexpected bundled sidecar file: bundled/server/${relativePath}`);
  }
  for (const relativePath of report.sidecarParity.contentMismatches) {
    lines.push(`- Bundled sidecar drift detected: bundled/server/${relativePath}`);
  }
  for (const message of report.binaryManifest.errors) {
    lines.push(`- ${message}`);
  }
  return lines;
}

export function assertPackageVerified(options = {}) {
  const report = verifyPackage(options);
  if (!report.ok) {
    const detail = formatPackageVerificationErrors(report).join("\n");
    throw new Error(`Trainer package verification failed.\n${detail}`);
  }
  return report;
}

if (process.argv[1] && path.resolve(process.argv[1]) === __filename) {
  const report = assertPackageVerified();
  console.log(
    `Trainer package verification passed for ${report.targetPlatform}. Checked ${report.sidecarParity.checkedFileCount} bundled sidecar files and ${SIDECAR_BINARY_MANIFEST_FILE}.`,
  );
}
