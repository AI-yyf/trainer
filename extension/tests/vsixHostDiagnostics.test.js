'use strict';

const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');

test('native launch ownership follows the physical paths of both the profile and the data directory', async (t) => {
  const { observeOwnedSidecarSpawn } = await import('../scripts/vsix-host-diagnostics.mjs');
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'trainer-paths-'));
  t.after(() => fs.rmSync(temp, { recursive: true, force: true }));
  const root = path.join(temp, 'owned');
  const profile = path.join(root, 'profile');
  const alias = path.join(temp, 'alias');
  const outside = path.join(temp, 'outside');
  fs.mkdirSync(profile, { recursive: true });
  fs.mkdirSync(outside);
  fs.symlinkSync(root, alias, 'junction');
  fs.symlinkSync(outside, path.join(profile, 'redirect'), 'junction');

  const facts = [];
  const childProcess = { spawn: () => new EventEmitter() };
  const restore = observeOwnedSidecarSpawn(childProcess, {
    executable: fs.realpathSync.native(process.execPath),
    invocationRoot: alias, profileRoot: path.join(alias, 'profile'), onFact: (fact) => facts.push(fact),
  });
  t.after(restore);
  for (const dataDir of [profile, path.join(profile, 'redirect'), path.join(root, 'missing')]) {
    childProcess.spawn(process.execPath, ['--host', '127.0.0.1', '--port', '8765'], {
      env: { TRAINER_DATA_DIR: dataDir },
    });
  }
  assert.deepEqual(facts.map((fact) => [fact.dataDirInsideOwnedProfile, fact.dataDirInsideOwnedInvocation]),
    [[true, true], [false, false], [null, null]]);
});
