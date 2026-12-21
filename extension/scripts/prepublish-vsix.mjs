import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { verifyProductVersion } from "../../scripts/verify-version.mjs";

import { resolveNpmExecPath, sanitizePackagedSymlinks } from "./vsix-build-helpers.mjs";
import {
  clearForeignSidecarBinaries,
  resolveNativeSidecarTarget,
} from "./bundle-sidecar-binary.mjs";
import { syncBrowserCaptureExtension } from "./bundle-browser-capture.mjs";
import {
  assertPackageVerified,
  verifyBundledBinaryManifest,
} from "./verify-package.mjs";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export function shouldReuseVerifiedSidecarBinary(env = process.env) {
  return env.TRAINER_REUSE_VERIFIED_SIDECAR_BINARY === "1";
}

export function assertReusableSidecarBinary({
  extensionDir = path.resolve(__dirname, ".."),
  repoRoot = path.resolve(extensionDir, ".."),
} = {}) {
  const report = verifyBundledBinaryManifest({ extensionDir, repoRoot });
  const executablePath = report.executableCandidates.find((candidate) => fs.existsSync(candidate));
  if (report.errors.length > 0 || !executablePath) {
    const reasons = [
      ...report.errors.map((message) => `- ${message}`),
      !executablePath
        ? `- Bundled sidecar binary executable missing: ${report.executableCandidates[0]}`
        : "",
    ].filter(Boolean);
    throw new Error(
      [
        "TRAINER_REUSE_VERIFIED_SIDECAR_BINARY=1 requires a sidecar binary whose manifest matches the current server source.",
        ...reasons,
      ].join("\n"),
    );
  }
  return {
    ...report,
    executablePath,
  };
}

function runCheckedCommand(command, args, { cwd, env, label }) {
  const result = spawnSync(command, args, {
    cwd,
    env,
    encoding: "utf8",
  });
  if (result.status !== 0) {
    throw new Error(
      [
        `VSIX prepublish step failed: ${label}`,
        result.error ? `${result.error.name}: ${result.error.message}` : "",
        (result.stdout ?? "").trim(),
        (result.stderr ?? "").trim(),
      ]
        .filter(Boolean)
        .join("\n"),
    );
  }
}

function runNpmScript(scriptName, { extensionDir, env }) {
  const npmExecPath = resolveNpmExecPath();
  runCheckedCommand(process.execPath, [npmExecPath, "run", scriptName], {
    cwd: extensionDir,
    env,
    label: `npm run ${scriptName}`,
  });
}

function runNodeScript(scriptPath, { cwd, env, label = path.basename(scriptPath) }) {
  runCheckedCommand(process.execPath, [scriptPath], { cwd, env, label });
}

export function prepublishVsix({
  extensionDir = path.resolve(__dirname, ".."),
  repoRoot = path.resolve(path.resolve(extensionDir), ".."),
  env = process.env,
  runScript = runNpmScript,
  runNode = runNodeScript,
} = {}) {
  const resolvedExtensionDir = path.resolve(extensionDir);
  const resolvedRepoRoot = path.resolve(repoRoot);
  verifyProductVersion({ repoRoot: resolvedRepoRoot, ref: env.GITHUB_REF ?? "" });

  // Authoritative build sequence matching root `package.json`:
  // 1) build extension/webview
  // 2) sync compiled sidepanel into browser-extension/sidepanel/
  // 3) clean + build extension
  // 4) stage browser-extension/ (including sidepanel/) into extension/browser-capture/
  runScript("build:webview", { extensionDir: resolvedExtensionDir, env });
  const syncSidepanelScript = path.join(resolvedRepoRoot, "scripts", "sync-browser-sidepanel.mjs");
  if (fs.existsSync(syncSidepanelScript)) {
    runNode(syncSidepanelScript, {
      cwd: resolvedRepoRoot,
      env,
      label: "node ./scripts/sync-browser-sidepanel.mjs",
    });
  }
  const buildBrowserExtensionScript = path.join(
    resolvedRepoRoot,
    "scripts",
    "build-browser-extension.mjs",
  );
  if (fs.existsSync(buildBrowserExtensionScript)) {
    runNode(buildBrowserExtensionScript, {
      cwd: resolvedRepoRoot,
      env,
      label: "node ./scripts/build-browser-extension.mjs",
    });
  }
  for (const scriptName of ["clean", "build"]) {
    runScript(scriptName, { extensionDir: resolvedExtensionDir, env });
  }
  // The VSIX ships the unpacked browser capture extension so a user can load it
  // with "Load unpacked" straight from ~/.trainer/browser-capture. Staging runs
  // after browser-extension/sidepanel is synced and before package verification,
  // which asserts the staged tree when this repository carries browser-extension/ source.
  const browserCapture = syncBrowserCaptureExtension({
    extensionDir: resolvedExtensionDir,
    repoRoot: resolvedRepoRoot,
    env,
  });

  const targetPlatform = resolveNativeSidecarTarget();
  const reusedBinary = shouldReuseVerifiedSidecarBinary(env);
  let binaryReport;
  if (reusedBinary) {
    binaryReport = assertReusableSidecarBinary({
      extensionDir: resolvedExtensionDir,
      repoRoot: resolvedRepoRoot,
    });
  } else {
    runScript("bundle:sidecar:binary", { extensionDir: resolvedExtensionDir, env });
  }

  const removedForeignTargets = clearForeignSidecarBinaries({
    extensionDir: resolvedExtensionDir,
    targetPlatform,
  });
  runScript("bundle:sidecar", { extensionDir: resolvedExtensionDir, env });
  // The final gate checks the Companion as well as the native runtime.
  // Build it inside this dependency chain, before any verification runs.
  runScript("package:remote-companion", { extensionDir: resolvedExtensionDir, env });
  // Materialize or drop symlinks before the packaged trees are verified and
  // zipped: the vsce secret scanner reads every packaged file and aborts
  // packaging when it hits a symlinked directory or a dangling link (the
  // PyInstaller onedir bundle preserves dylib symlinks on macOS/Linux).
  // Runs before verify:sidecar-runtime so the runtime check validates the
  // sanitized bundle.
  const sanitizedSymlinks = sanitizePackagedSymlinks({ extensionDir: resolvedExtensionDir });
  runScript("verify:sidecar-runtime", { extensionDir: resolvedExtensionDir, env });
  const packageReport = assertPackageVerified({
    extensionDir: resolvedExtensionDir,
    repoRoot: resolvedRepoRoot,
    env,
  });
  return {
    targetPlatform,
    removedForeignTargets,
    reusedBinary,
    binaryReport,
    sanitizedSymlinks,
    browserCapture,
    packageReport,
  };
}

if (process.argv[1] && path.resolve(process.argv[1]) === __filename) {
  try {
    if (process.env.TRAINER_VSIX_PREPARED === "1") {
      // package-vsix already prepared this exact tree; vsce invokes its hook
      // again. Recheck the inputs without a second native build.
      assertPackageVerified();
      console.log("Trainer VSIX prepared inputs verified.");
      process.exit(0);
    }
    const result = prepublishVsix();
    const detail = result.reusedBinary
      ? `Reused verified bundled sidecar binary at ${result.binaryReport.executablePath}.`
      : "Rebuilt bundled sidecar binary.";
    console.log(`Trainer VSIX prepublish verification passed. ${detail}`);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error(`Trainer VSIX prepublish failed.\n${message}`);
    process.exit(1);
  }
}
