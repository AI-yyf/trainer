#!/usr/bin/env node
/**
 * Build the modular TypeScript sources under `browser-extension/src/` into the
 * five canonical MV3 runtime bundles expected by `manifest.json` and
 * `popup/popup.html`. Reuses the workspace's installed `esbuild` with zero new
 * dependencies.
 */

import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const repoRoot = path.resolve(__dirname, "..");
const require = createRequire(import.meta.url);
const esbuild = require(
  path.join(repoRoot, "extension", "webview", "node_modules", "esbuild", "lib", "main.js"),
);

export const BROWSER_EXTENSION_BUILD_TARGETS = [
  {
    entryPoint: "browser-extension/src/shared/index.ts",
    outfile: "browser-extension/shared.js",
    banner: "'use strict';",
    footer:
      'if (typeof module !== "undefined" && module.exports) { module.exports = (typeof self !== "undefined" && self.TrainerCapture) ? self.TrainerCapture : globalThis.TrainerCapture; }',
  },
  {
    entryPoint: "browser-extension/src/background/index.ts",
    outfile: "browser-extension/background.js",
    banner:
      '\'use strict\';\nif (typeof self !== "undefined" && !self.TrainerCapture && typeof importScripts === "function") { importScripts("shared.js"); }',
    footer: "",
  },
  {
    entryPoint: "browser-extension/src/popup/index.ts",
    outfile: "browser-extension/popup/popup.js",
    banner: "'use strict';",
    footer: "",
  },
  {
    entryPoint: "browser-extension/src/content/selection.ts",
    outfile: "browser-extension/content-selection.js",
    banner: "'use strict';",
    footer: "",
  },
  {
    entryPoint: "browser-extension/src/content/pdfFloat.ts",
    outfile: "browser-extension/pdf-float.js",
    banner: "'use strict';",
    footer: "",
  },
];

export async function buildBrowserExtension({ root = repoRoot, quiet = false } = {}) {
  for (const target of BROWSER_EXTENSION_BUILD_TARGETS) {
    await esbuild.build({
      entryPoints: [path.join(root, target.entryPoint)],
      outfile: path.join(root, target.outfile),
      bundle: true,
      format: "iife",
      platform: "browser",
      target: "es2020",
      minify: false,
      legalComments: "none",
      sourcemap: false,
      charset: "utf8",
      banner: { js: target.banner },
      ...(target.footer ? { footer: { js: target.footer } } : {}),
      logLevel: "error",
    });
  }
  if (!quiet) {
    console.log(
      `Built ${BROWSER_EXTENSION_BUILD_TARGETS.length} browser-extension MV3 bundles from browser-extension/src/.`,
    );
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === __filename) {
  buildBrowserExtension().catch((error) => {
    console.error("Failed to build browser-extension:", error);
    process.exit(1);
  });
}
