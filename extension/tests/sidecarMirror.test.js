'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');

test('sync and packaging keep unchanged modules in place and remove obsolete files', async (t) => {
  const { bundleSidecar } = await import('../scripts/bundle-sidecar.mjs');
  const { syncBundledServer } = await import('../scripts/sync-bundled-server.mjs');
  const repoRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'trainer-mirror-'));
  t.after(() => fs.rmSync(repoRoot, { recursive: true, force: true }));
  const extensionDir = path.join(repoRoot, 'extension');
  const source = path.join(repoRoot, 'server');
  fs.mkdirSync(extensionDir);
  fs.mkdirSync(path.join(source, 'app'), { recursive: true });
  for (const name of ['pyproject.toml', 'README.md', 'run_sidecar.py', 'app/persist.py', 'app/old.py']) {
    fs.writeFileSync(path.join(source, name), 'initial');
  }
  const { targetServerDir } = await syncBundledServer({ repoRoot, extensionDir });
  const existing = path.join(targetServerDir, 'app/persist.py');
  const stamp = new Date('2020-02-01T00:00:00Z');
  fs.utimesSync(existing, stamp, stamp);
  fs.unlinkSync(path.join(source, 'app/old.py'));
  fs.writeFileSync(path.join(source, 'run_sidecar.py'), 'latest');
  bundleSidecar({ repoRoot, extensionDir });
  assert.equal(fs.statSync(existing).mtimeMs, stamp.getTime());
  assert.equal(fs.existsSync(path.join(targetServerDir, 'app/old.py')), false);
  assert.equal(fs.readFileSync(path.join(targetServerDir, 'run_sidecar.py'), 'utf8'), 'latest');
});
