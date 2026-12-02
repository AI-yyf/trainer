#!/usr/bin/env node
/**
 * Fast runtime integrity gate for the Trainer Capture browser extension:
 * - Verifies manifest.json references, _locales/__MSG_*__ completeness, and
 *   JavaScript syntax for every source script in browser-extension/.
 * - When extension/browser-capture/ is staged, verifies byte parity against
 *   browser-extension/.
 */

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { verifyBrowserExtensionSource } from "./browser-extension-manifest.mjs";
import { verifyBrowserCaptureBundle } from "../extension/scripts/bundle-browser-capture.mjs";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const repoRoot = path.resolve(__dirname, "..");

export function runVerifyBrowserExtension({ root = repoRoot, checkStaged = false } = {}) {
  const sourceDir = path.join(root, "browser-extension");
  const extensionDir = path.join(root, "extension");
  const sourceReport = verifyBrowserExtensionSource({ sourceDir });
  const errors = [...sourceReport.errors];

  let bundleReport = null;
  if (checkStaged && fs.existsSync(path.join(extensionDir, "browser-capture"))) {
    bundleReport = verifyBrowserCaptureBundle({ extensionDir, repoRoot: root });
    if (!bundleReport.ok) {
      errors.push(...bundleReport.errors);
    }
  }

  return {
    ok: errors.length === 0,
    sourceReport,
    bundleReport,
    errors,
  };
}

if (process.argv[1] && path.resolve(process.argv[1]) === __filename) {
  const checkStaged = process.argv.includes("--staged");
  const report = runVerifyBrowserExtension({ checkStaged });
  if (!report.ok) {
    console.error("Browser extension verification failed:");
    for (const err of report.errors) {
      console.error(`  - ${err}`);
    }
    process.exit(1);
  }
  console.log(
    `[verify:browser-extension] OK (${report.sourceReport.checkedScripts.length} scripts parsed, ` +
      `${report.sourceReport.referencedFiles.length} manifest assets verified, ` +
      `${report.sourceReport.checkedLocales.length} locales verified` +
      `${report.bundleReport ? ", staged bundle parity OK" : ""})`,
  );
}
