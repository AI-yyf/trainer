'use strict';

/**
 * A stray `tsc` run without `--noEmit` leaves compiled output beside the
 * authored sources. Rollup then fails with a message that names a symbol
 * instead of the file (`SUPPORTED_LANGUAGES is not exported`), and the real
 * cause sits a directory away from the message.
 *
 * These tests drive the gate against a throwaway tree so the red case is real:
 * a fixture that reproduces the artifact has to fail, and the same fixture
 * without it has to pass. They also pin the gate into `npm run check` and the
 * copy gates into `npm run verify`, because a gate nobody runs is not a gate.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const repoRoot = process.cwd();
const gatePath = path.join(repoRoot, 'scripts', 'verify-no-stale-source-artifacts.mjs');
const packageJson = JSON.parse(fs.readFileSync(path.join(repoRoot, 'package.json'), 'utf8'));
const verifyWorkspaceSource = fs.readFileSync(
  path.join(repoRoot, 'scripts', 'verify-workspace.mjs'),
  'utf8',
);

// Kept in step with SCAN_ROOTS in the gate: a fixture that omits a root would
// fail for the wrong reason, and a fixture that adds one would prove nothing.
const SCAN_ROOTS = [
  'shared/src',
  'extension/src',
  'extension/webview/src',
  'remote-extension/src',
  'browser-extension',
  'extension/tests',
  'e2e',
  'scripts',
];

function makeFixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'trainer-artifact-gate-'));
  for (const scanRoot of SCAN_ROOTS) {
    fs.mkdirSync(path.join(root, scanRoot), { recursive: true });
  }
  return root;
}

function write(root, relativePath, contents) {
  const target = path.join(root, relativePath);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, contents);
}

function runGate(root) {
  const args = root ? [gatePath, '--root', root] : [gatePath];
  const result = spawnSync(process.execPath, args, { encoding: 'utf8' });
  return {
    status: result.status,
    stdout: result.stdout ?? '',
    stderr: result.stderr ?? '',
  };
}

function withFixture(body) {
  const root = makeFixture();
  try {
    return body(root);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}

test('the repository has no compiled artifact shadowing an authored source', () => {
  const result = runGate();
  assert.equal(result.status, 0, `gate output:\n${result.stdout}${result.stderr}`);
  assert.match(result.stdout, /0 shadowing artifacts/);
});

test('a compiled artifact beside its source fails the gate', () => {
  withFixture((root) => {
    write(root, 'shared/src/types.ts', 'export const SUPPORTED_LANGUAGES = [];\n');
    write(
      root,
      'shared/src/types.js',
      '"use strict";\nObject.defineProperty(exports, "SUPPORTED_LANGUAGES", { value: [] });\n',
    );

    const result = runGate(root);
    assert.equal(result.status, 1, 'the round-19 build breaker must not pass');
    assert.match(
      result.stderr,
      /shared\/src\/types\.js \[shadowing-js\] shadows types\.ts/,
      'the gate names the artifact and the source it shadows',
    );
  });
});

test('emit residue beside its source fails the gate', () => {
  withFixture((root) => {
    write(root, 'extension/src/foo.ts', 'export const foo = 1;\n');
    write(root, 'extension/src/foo.d.ts', 'export declare const foo: number;\n');
    write(root, 'extension/webview/src/bar.tsx', 'export const bar = 1;\n');
    write(root, 'extension/webview/src/bar.js.map', '{"version":3}\n');

    const result = runGate(root);
    assert.equal(result.status, 1, 'a stale declaration or source map must not pass');
    assert.match(result.stderr, /extension\/src\/foo\.d\.ts \[emit-residue\] shadows foo\.ts/);
    assert.match(
      result.stderr,
      /extension\/webview\/src\/bar\.js\.map \[emit-residue\] shadows bar\.tsx/,
    );
  });
});

test('authored JavaScript and ambient declarations are not artifacts', () => {
  withFixture((root) => {
    write(root, 'browser-extension/background.js', 'console.log(1);\n');
    write(root, 'scripts/thing.mjs', 'export {};\n');
    write(root, 'e2e/spec.spec.js', 'test("x", () => {});\n');
    write(root, 'extension/tests/a.test.js', 'const test = require("node:test");\n');
    // Hand-written ambient declaration with no sibling implementation.
    write(root, 'extension/webview/src/types/prismjs.d.ts', 'declare module "prismjs";\n');
    write(root, 'extension/webview/src/vite-env.d.ts', '/// <reference types="vite/client" />\n');

    const result = runGate(root);
    assert.equal(result.status, 0, `gate output:\n${result.stdout}${result.stderr}`);
  });
});

test('build output directories are not scanned', () => {
  withFixture((root) => {
    write(root, 'browser-extension/sidepanel/assets/x.ts', 'export const x = 1;\n');
    write(root, 'browser-extension/sidepanel/assets/x.js', 'export const x = 1;\n');
    write(root, 'extension/src/node_modules/pkg/y.ts', 'export const y = 1;\n');
    write(root, 'extension/src/node_modules/pkg/y.js', 'export const y = 1;\n');
    write(root, 'extension/src/dist/z.ts', 'export const z = 1;\n');
    write(root, 'extension/src/dist/z.js', 'export const z = 1;\n');

    const result = runGate(root);
    assert.equal(result.status, 0, `gate output:\n${result.stdout}${result.stderr}`);
  });
});

test('a declared source root that disappears fails the gate', () => {
  withFixture((root) => {
    fs.rmSync(path.join(root, 'remote-extension/src'), { recursive: true, force: true });

    const result = runGate(root);
    assert.equal(result.status, 1, 'coverage that shrank silently must not report green');
    assert.match(result.stderr, /remote-extension\/src \[missing-scan-root\]/);
  });
});

test('the gate runs as part of npm run check', () => {
  assert.match(
    packageJson.scripts.check,
    /verify-no-stale-source-artifacts\.mjs/,
    'npm run check must run the artifact gate, or CI never sees it',
  );
  assert.equal(
    packageJson.scripts['verify:source-artifacts'],
    'node ./scripts/verify-no-stale-source-artifacts.mjs',
    'the gate keeps a standalone entry point',
  );
});

test('npm run verify runs the i18n and copy vocabulary gates', () => {
  assert.match(
    verifyWorkspaceSource,
    /runNpm\(\["run", "verify:i18n"\]/,
    'the local one-shot runner must run the i18n gate CI runs',
  );
  assert.match(
    verifyWorkspaceSource,
    /runNpm\(\["run", "verify:copy-vocabulary"\]/,
    'the local one-shot runner must run the copy vocabulary gate CI runs',
  );
});
