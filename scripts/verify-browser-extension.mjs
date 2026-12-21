#!/usr/bin/env node
/**
 * Runtime & static integrity gate for the Trainer Capture browser extension:
 * - `--source`: static source check usable on a clean checkout BEFORE `npm run build`.
 *   Verifies manifest.json structure & include roots, all tracked source assets,
 *   _locales/__MSG_*__ completeness, JS syntax for every source script, and the
 *   presence of the sidepanel build producer inputs (`extension/webview/sidepanel.html`
 *   and `scripts/sync-browser-sidepanel.mjs`).
 * - `--artifacts` (default): post-build artifact check requiring generated outputs
 *   (`browser-extension/sidepanel/sidepanel.html` and its built assets).
 * - `--staged`: requires `extension/browser-capture/` to exist and match
 *   `browser-extension/` byte-for-byte.
 */

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  verifyBrowserExtensionArtifacts,
  verifyBrowserExtensionSource,
} from "./browser-extension-manifest.mjs";
import { verifyBrowserCaptureBundle } from "../extension/scripts/bundle-browser-capture.mjs";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const repoRoot = path.resolve(__dirname, "..");

const SIDEPANEL_PRODUCER_FILES = [
  "extension/webview/sidepanel.html",
  "scripts/sync-browser-sidepanel.mjs",
];

const BROWSER_EXTENSION_PRODUCER_FILES = [
  "browser-extension/tsconfig.json",
  "browser-extension/src/shared/index.ts",
  "browser-extension/src/background/index.ts",
  "browser-extension/src/popup/index.ts",
  "browser-extension/src/content/selection.ts",
  "browser-extension/src/content/pdfFloat.ts",
  "scripts/build-browser-extension.mjs",
];

export function runVerifyBrowserExtension({
  root = repoRoot,
  mode = "artifacts",
  checkStaged = false,
} = {}) {
  const sourceDir = path.join(root, "browser-extension");
  const extensionDir = path.join(root, "extension");
  const isSourceOnly = mode === "source";
  const sourceReport = isSourceOnly
    ? verifyBrowserExtensionSource({ sourceDir, requireBuiltArtifacts: false })
    : verifyBrowserExtensionArtifacts({ sourceDir });
  const errors = [...sourceReport.errors];

  // Verify every script loaded via importScripts(...) in the MV3 service worker exists.
  const serviceWorkerRel = sourceReport.manifest?.background?.service_worker;
  if (typeof serviceWorkerRel === "string" && serviceWorkerRel.trim()) {
    const swAbs = path.join(sourceDir, serviceWorkerRel);
    if (fs.existsSync(swAbs)) {
      const swCode = fs.readFileSync(swAbs, "utf8");
      for (const callMatch of swCode.matchAll(/importScripts\s*\(([^)]*)\)/g)) {
        for (const argMatch of callMatch[1].matchAll(/['"]([^'"]+)['"]/g)) {
          const importedRel = argMatch[1].replace(/\\/g, "/").replace(/^\.\//, "");
          if (!fs.existsSync(path.join(sourceDir, importedRel))) {
            errors.push(`${serviceWorkerRel} imports missing script via importScripts(): ${importedRel}`);
          }
        }
      }
    }
  }

  if (sourceReport.generatedFiles.length > 0) {
    for (const relProducer of SIDEPANEL_PRODUCER_FILES) {
      const absProducer = path.join(root, relProducer);
      if (!fs.existsSync(absProducer)) {
        errors.push(`Missing sidepanel build producer required for generated manifest assets: ${relProducer}`);
      }
    }
    if (isSourceOnly) {
      for (const relProducer of BROWSER_EXTENSION_PRODUCER_FILES) {
        const absProducer = path.join(root, relProducer);
        if (!fs.existsSync(absProducer)) {
          errors.push(`Missing browser extension TS build producer: ${relProducer}`);
        }
      }
    }
  }

  let bundleReport = null;
  if (checkStaged) {
    bundleReport = verifyBrowserCaptureBundle({ extensionDir, repoRoot: root });
    if (!bundleReport.ok) {
      errors.push(...bundleReport.errors);
    }
  }

  return {
    ok: errors.length === 0,
    mode: isSourceOnly ? "source" : "artifacts",
    sourceReport,
    bundleReport,
    errors,
  };
}

if (process.argv[1] && path.resolve(process.argv[1]) === __filename) {
  const args = new Set(process.argv.slice(2));
  if (args.has("--source") && args.has("--artifacts")) {
    console.error("Cannot pass both --source and --artifacts to verify-browser-extension.mjs.");
    process.exit(1);
  }
  const mode = args.has("--source") ? "source" : "artifacts";
  const checkStaged = args.has("--staged");
  const report = runVerifyBrowserExtension({ mode, checkStaged });
  if (!report.ok) {
    console.error(`Browser extension verification failed (${report.mode}):`);
    for (const err of report.errors) {
      console.error(`  - ${err}`);
    }
    process.exit(1);
  }
  const verifiedAssetCount =
    report.mode === "source"
      ? report.sourceReport.referencedFiles.length - report.sourceReport.generatedFiles.length
      : report.sourceReport.referencedFiles.length;
  console.log(
    `[verify:browser-extension:${report.mode}] OK (${report.sourceReport.checkedScripts.length} scripts parsed, ` +
      `${verifiedAssetCount} manifest assets verified` +
      `${report.mode === "source" && report.sourceReport.generatedFiles.length > 0 ? `, ${report.sourceReport.generatedFiles.length} generated asset(s) deferred to post-build artifact gate` : ""}, ` +
      `${report.sourceReport.checkedLocales.length} locales verified` +
      `${report.bundleReport ? ", staged bundle parity OK" : ""})`,
  );
}
