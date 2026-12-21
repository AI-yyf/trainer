'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { loadWebviewModule } = require('./helpers/loadWebviewModule');

const {
  buildLinuxBwrapVerificationArgs,
  resolveVerificationWorkspaceRoots,
} = loadWebviewModule('remote-extension/src/linuxBwrapSandbox.ts');

test('remote bwrap uses empty rootfs and mounts every multi-root folder read-only', () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'trainer-remote-bwrap-'));
  try {
    const rootA = path.join(base, 'repo-a');
    const rootB = path.join(base, 'repo-b');
    const subB = path.join(rootB, 'sub');
    fs.mkdirSync(rootA, { recursive: true });
    fs.mkdirSync(subB, { recursive: true });

    const ordered = resolveVerificationWorkspaceRoots(
      [
        { uri: { scheme: 'file', fsPath: rootA } },
        { uri: { scheme: 'file', fsPath: rootB } },
        { uri: { scheme: 'untitled', fsPath: '/ignored' } },
      ],
      subB,
    );
    assert.deepEqual(ordered, [rootB, rootA]);

    const result = buildLinuxBwrapVerificationArgs(
      '/usr/bin/bwrap',
      '/usr/bin/python3',
      ['-m', 'pytest'],
      subB,
      ordered,
    );
    assert.ok(result);
    assert.equal(result.executable, '/usr/bin/bwrap');
    assert.ok(!result.args.includes('--dev-bind'), 'must never bind host / read-write');
    for (const flag of ['--die-with-parent', '--unshare-net', '--unshare-pid', '--unshare-ipc', '--tmpfs']) {
      assert.ok(result.args.includes(flag), `missing ${flag}`);
    }
    const roTargets = [];
    for (let i = 0; i < result.args.length - 2; i += 1) {
      if (result.args[i] === '--ro-bind') {
        roTargets.push(result.args[i + 2]);
      }
    }
    assert.ok(roTargets.includes(fs.realpathSync(rootA)), 'rootA must be mounted read-only');
    assert.ok(roTargets.includes(fs.realpathSync(rootB)), 'rootB must be mounted read-only');
    assert.ok(roTargets.includes(fs.realpathSync(subB)), 'cwd must be mounted read-only');
    const sep = result.args.indexOf('--');
    assert.deepEqual(result.args.slice(sep + 1), ['/usr/bin/python3', '-m', 'pytest']);
  } finally {
    fs.rmSync(base, { recursive: true, force: true });
  }
});
