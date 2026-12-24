"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { pathToFileURL } = require("node:url");

/**
 * VSIX freshness.
 *
 * A GUI gate that installs a stale VSIX verifies the wrong code: the reports
 * it writes then describe an artifact the source tree no longer matches.
 */
const repoRoot = path.resolve(__dirname, "..", "..");

function readSource(relativePath) {
  return fs.readFileSync(path.join(repoRoot, relativePath), "utf8");
}

let freshnessPromise = null;
function loadFreshness() {
  freshnessPromise ??= import(pathToFileURL(path.join(repoRoot, "scripts", "vsix-freshness.mjs")).href);
  return freshnessPromise;
}

/** The packaged artifact must be newer than the sources it packages. */
function makeFixture() {
  const repoRoot = fs.mkdtempSync(path.join(require("node:os").tmpdir(), "trainer-vsix-freshness-"));
  const write = (relativePath, content) => {
    const absolute = path.join(repoRoot, relativePath);
    fs.mkdirSync(path.dirname(absolute), { recursive: true });
    fs.writeFileSync(absolute, content, "utf8");
    return absolute;
  };
  write("extension/src/extension.ts", "export const extension = 1;\n");
  write("extension/package.json", "{}\n");
  write("extension/webview/src/App.tsx", "export const App = 1;\n");
  write("shared/src/models.ts", "export type Model = 1;\n");
  write("server/app/main.py", "app = 1\n");
  write("browser-extension/src/shared/index.ts", "export const shared = 1;\n");
  write("browser-extension/shared.js", "const shared = 1;\n");
  write("remote-extension/src/extension.ts", "export const remote = 1;\n");
  // Build outputs and dependency trees never ship as packaged sources.
  write("extension/webview/dist/index.html", "<html></html>\n");
  write("extension/node_modules/dep/index.js", "module.exports = 1;\n");
  write("extension/webview/node_modules/dep/index.js", "module.exports = 1;\n");
  const vsixPath = path.join(repoRoot, "trainer-extension-test.vsix");
  fs.writeFileSync(vsixPath, "vsix", "utf8");
  return { repoRoot, vsixPath };
}

function age(file, secondsAgo) {
  const when = new Date(Date.now() - secondsAgo * 1000);
  fs.utimesSync(file, when, when);
}

test("a packaged artifact newer than every source is current", async () => {
  const { collectVsixSourceInputs, resolveVsixFreshness } = await loadFreshness();
  const { repoRoot, vsixPath } = makeFixture();
  for (const input of collectVsixSourceInputs({ repoRoot })) {
    age(input.file, 120);
  }
  age(vsixPath, 10);
  const freshness = resolveVsixFreshness({ repoRoot, vsixPath });
  assert.equal(freshness.exists, true);
  assert.equal(freshness.stale, false);
  assert.equal(freshness.staleInputs.length, 0);
  assert.ok(freshness.inputCount > 0);
});

test("a source newer than the artifact is stale and is named", async () => {
  const { collectVsixSourceInputs, resolveVsixFreshness, describeVsixFreshness } =
    await loadFreshness();
  const { repoRoot, vsixPath } = makeFixture();
  for (const input of collectVsixSourceInputs({ repoRoot })) {
    age(input.file, 600);
  }
  age(vsixPath, 300);
  const newer = path.join(repoRoot, "shared/src/models.ts");
  age(newer, 5);
  const freshness = resolveVsixFreshness({ repoRoot, vsixPath });
  assert.equal(freshness.stale, true);
  assert.equal(path.resolve(freshness.newestInput.file), path.resolve(newer));
  const report = describeVsixFreshness({ repoRoot, vsixPath });
  assert.match(report, /older than the sources it packages/);
  assert.match(report, /shared\/src\/models\.ts/);
  assert.match(report, /npm run package:vsix/);
});

test("a missing artifact is stale and the report names the packaging command", async () => {
  const { resolveVsixFreshness, describeVsixFreshness } = await loadFreshness();
  const { repoRoot, vsixPath } = makeFixture();
  fs.rmSync(vsixPath);
  const freshness = resolveVsixFreshness({ repoRoot, vsixPath });
  assert.equal(freshness.exists, false);
  assert.equal(freshness.stale, true);
  assert.match(describeVsixFreshness({ repoRoot, vsixPath }), /missing/);
});

test("build outputs and dependency trees are never packaged sources", async () => {
  const { collectVsixSourceInputs, resolveVsixFreshness } = await loadFreshness();
  const { repoRoot, vsixPath } = makeFixture();
  // The artifact is newer than every packaged source, but the regenerated
  // outputs and dependency trees are newer still: they must not report a
  // stale artifact.
  age(vsixPath, 10);
  for (const input of collectVsixSourceInputs({ repoRoot })) {
    age(input.file, 120);
  }
  for (const output of [
    path.join(repoRoot, "extension/webview/dist/index.html"),
    path.join(repoRoot, "extension/node_modules/dep/index.js"),
    path.join(repoRoot, "extension/webview/node_modules/dep/index.js"),
  ]) {
    age(output, 1);
  }
  const freshness = resolveVsixFreshness({ repoRoot, vsixPath });
  assert.equal(freshness.stale, false);
  assert.equal(freshness.staleInputs.length, 0);
});

test("packaged sources cover the extension, webview, shared, server and browser trees", async () => {
  const { collectVsixSourceInputs } = await loadFreshness();
  const { repoRoot } = makeFixture();
  const files = collectVsixSourceInputs({ repoRoot }).map((input) =>
    path.relative(repoRoot, input.file).split(path.sep).join("/"));
  for (const expected of [
    "extension/src/extension.ts",
    "extension/package.json",
    "extension/webview/src/App.tsx",
    "shared/src/models.ts",
    "server/app/main.py",
    "browser-extension/src/shared/index.ts",
    "remote-extension/src/extension.ts",
  ]) {
    assert.ok(files.includes(expected), `missing packaged source: ${expected}`);
  }
  assert.ok(!files.includes("browser-extension/shared.js"), "generated browser bundle must be ignored");
  assert.ok(!files.some((file) => file.includes("/node_modules/")));
  assert.ok(!files.some((file) => file.includes("/webview/dist/")));
});
