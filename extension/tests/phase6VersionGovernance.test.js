'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const REPO = path.resolve(__dirname, '..', '..');

async function loadVerifyVersion() {
  return import(pathToFileURL(path.join(REPO, 'scripts', 'verify-version.mjs')).href);
}

function makeFixture(version) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'trainer-version-gate-'));
  const writeJson = (rel, obj) => {
    const full = path.join(dir, rel);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, JSON.stringify(obj), 'utf8');
  };
  const writeText = (rel, text) => {
    const full = path.join(dir, rel);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, text, 'utf8');
  };
  writeJson('package.json', { version });
  writeJson('package-lock.json', { version, packages: { '': { version } } });
  writeJson('extension/package.json', { version });
  writeJson('extension/package-lock.json', { version, packages: { '': { version } } });
  writeJson('extension/webview/package.json', { version });
  writeJson('extension/webview/package-lock.json', { version, packages: { '': { version } } });
  writeJson('packages/contract/package.json', { version });
  writeJson('remote-extension/package.json', { version });
  writeJson('browser-extension/manifest.json', { version });
  writeText('server/pyproject.toml', `[project]\nname = "trainer-sidecar"\nversion = "${version}"\n`);
  writeText('tools/trainer-win-sandbox/Cargo.toml', `[package]\nname = "trainer-win-sandbox"\nversion = "${version}"\n`);
  writeText('server/app/platform/version.py', `SIDECAR_VERSION = "${version}"\n`);
  return { dir, writeJson, writeText };
}

test('verifyProductVersion verifies all JS/TS packages and Python sidecar version sources', async () => {
  const { verifyProductVersion } = await loadVerifyVersion();
  const report = verifyProductVersion();
  assert.equal(report.version, '1.6.8');
  for (const target of [
    'extension/package.json',
    'extension/webview/package.json',
    'extension/webview/package-lock.json',
    'packages/contract/package.json',
    'remote-extension/package.json',
    'browser-extension/manifest.json',
    'server/pyproject.toml',
    'tools/trainer-win-sandbox/Cargo.toml',
    'server/app/platform/version.py',
  ]) {
    assert.ok(report.checkedTargets.includes(target), `expected ${target} in checkedTargets`);
  }
});

test('verifyProductVersion rejects drift in webview, pyproject.toml, or SIDECAR_VERSION', async () => {
  const { verifyProductVersion } = await loadVerifyVersion();
  for (const [label, mutate] of [
    ['webview', (f) => f.writeJson('extension/webview/package.json', { version: '0.1.0' })],
    ['pyproject', (f) => f.writeText('server/pyproject.toml', '[project]\nname = "trainer-sidecar"\nversion = "0.1.0"\n')],
    ['sidecar', (f) => f.writeText('server/app/platform/version.py', 'SIDECAR_VERSION = "0.9.9"\n')],
  ]) {
    const fixture = makeFixture('1.6.8');
    try {
      mutate(fixture);
      assert.throws(
        () => verifyProductVersion({ repoRoot: fixture.dir, ref: '' }),
        /Product version gate failed/,
        `expected ${label} drift to fail version gate`,
      );
    } finally {
      fs.rmSync(fixture.dir, { recursive: true, force: true });
    }
  }
});

test('verifyProductVersion rejects a mismatched release tag ref', async () => {
  const { verifyProductVersion } = await loadVerifyVersion();
  assert.throws(
    () => verifyProductVersion({ ref: 'refs/tags/v1.6.7' }),
    /Tag v1\.6\.7 differs from product v1\.6\.8/,
  );
});
