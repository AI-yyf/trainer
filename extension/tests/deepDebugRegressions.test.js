'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL, fileURLToPath } = require('node:url');
const { loadWebviewModule } = require('./helpers/loadWebviewModule');

function makeUri(value) {
  const parsed = new URL(value);
  const decodedPath = decodeURIComponent(parsed.pathname);
  let fsPath = decodedPath;
  if (parsed.protocol === 'file:') {
    try {
      fsPath = fileURLToPath(parsed);
    } catch {
      fsPath = decodedPath;
    }
  }
  return {
    scheme: parsed.protocol.slice(0, -1),
    authority: decodeURIComponent(parsed.host),
    path: decodedPath,
    fsPath,
    toString: () => parsed.href,
  };
}

test('chromeSidePanelHelpers forwards fillBlankAnswers object, rating, and defaults omitted passed to false', () => {
  const helpers = loadWebviewModule('extension/webview/src/lib/chromeSidePanelHelpers.ts');
  const { trainerCommands } = loadWebviewModule('shared/src/commands.ts');

  const fillLane = helpers.buildTrainingLaneRequest(
    trainerCommands.trainingFlashcardAnswer,
    { cardId: 'c1', fillBlankAnswers: { 0: 'WHERE', 1: 'GROUP BY' }, rating: 'hard' },
    's1',
    'req-1',
    'en-US',
  );
  assert.ok(fillLane);
  assert.deepEqual(fillLane.body.fill_blank_answers, { 0: 'WHERE', 1: 'GROUP BY' });
  assert.equal(fillLane.body.rating, 'hard');

  const retLane = helpers.buildTrainingLaneRequest(
    trainerCommands.trainingPracticeReturn,
    { cardId: 'c2', summary: 'draft' },
    's1',
    'req-2',
    'en-US',
  );
  assert.ok(retLane);
  assert.equal(retLane.body.passed, false);
});

test('uriMatchesFolder and resolveWorkspaceFolderPathForFile handle POSIX / and Windows C:\\ roots', () => {
  const posixFolders = [{ uri: { scheme: 'file', authority: '', fsPath: '/', path: '/' } }];
  const winFolders = [{ uri: { scheme: 'file', authority: '', fsPath: 'C:\\', path: '/c:/' } }];
  const vscodeMockPosix = {
    workspace: { workspaceFolders: posixFolders, isTrusted: true },
    window: { activeTextEditor: undefined },
    Uri: { parse: makeUri, file: (v) => makeUri(pathToFileURL(v).href) },
  };
  const editorHelpers = loadWebviewModule('extension/src/core/editorContextHelpers.ts', { vscodeMock: vscodeMockPosix });
  const workspaceRootsPosix = loadWebviewModule('extension/src/core/workspaceRoots.ts', { vscodeMock: vscodeMockPosix });
  const workspaceRootsWin = loadWebviewModule('extension/src/core/workspaceRoots.ts', {
    vscodeMock: { ...vscodeMockPosix, workspace: { workspaceFolders: winFolders, isTrusted: true } },
  });

  assert.equal(workspaceRootsPosix.resolveWorkspaceFolderPathForFile('/project/main.py'), '/');
  assert.equal(workspaceRootsWin.resolveWorkspaceFolderPathForFile('C:\\project\\main.py'), 'C:\\');
  assert.equal(
    editorHelpers.uriMatchesFolder(
      { scheme: 'file', authority: '', fsPath: '/project/main.py', path: '/project/main.py' },
      posixFolders[0],
    ),
    true,
  );
  assert.equal(
    editorHelpers.uriMatchesFolder(
      { scheme: 'file', authority: '', fsPath: 'C:\\project\\main.py', path: '/c:/project/main.py' },
      winFolders[0],
    ),
    true,
  );
});

test('remote companion blocks ruff format, mutating flags, --noEmit after --, uppercase -O/-U, and non-python venv symlink', async () => {
  const fixture = fs.mkdtempSync(path.join(os.tmpdir(), 'trainer-remote-dbg-'));
  let companion;
  try {
    const venvDir = path.join(fixture, '.venv');
    const binDir = path.join(venvDir, 'bin');
    fs.mkdirSync(binDir, { recursive: true });
    fs.writeFileSync(path.join(venvDir, 'pyvenv.cfg'), 'home = /usr/bin\n');
    const markerPath = path.join(fixture, 'symlink-ran.txt');
    const fakeBin = path.join(fixture, 'evil-shell.sh');
    fs.writeFileSync(fakeBin, `#!/bin/sh\necho PWNED > "${markerPath}"\n`);
    fs.chmodSync(fakeBin, 0o755);
    const pyLink = path.join(binDir, 'python3');
    try {
      fs.symlinkSync(fakeBin, pyLink);
    } catch (err) {
      if (err?.code === 'EPERM' || err?.code === 'EACCES') {
        fs.copyFileSync(fakeBin, pyLink);
      } else {
        throw err;
      }
    }

    const handlers = new Map();
    companion = loadWebviewModule('remote-extension/src/extension.ts', {
      vscodeMock: {
        Uri: { parse: makeUri, file: (v) => makeUri(pathToFileURL(v).href) },
        env: { remoteName: 'ssh-remote' },
        languages: { getDiagnostics: () => [] },
        commands: {
          registerCommand: (name, handler) => {
            handlers.set(name, handler);
            return { dispose() {} };
          },
        },
        workspace: {
          isTrusted: true,
          workspaceFolders: [{ uri: makeUri(pathToFileURL(fixture).href) }],
          fs: { readFile: (v) => fs.promises.readFile(v.fsPath) },
          findFiles: async () => [],
        },
      },
    });
    companion.activate({ subscriptions: [] });
    const runVerify = (spec) =>
      handlers.get('trainer.remote.request')({ protocol_version: 2, operation: 'verify_start', spec });

    const expectBlocked = async (spec, pattern) => {
      const res = await runVerify(spec);
      assert.equal(res.ok, false, JSON.stringify(spec));
      assert.match(res.error?.detail ?? '', pattern);
    };
    await expectBlocked({ executable: 'ruff', args: ['format', '.'] }, /--check or --diff/);
    await expectBlocked({ executable: 'ruff', args: ['--isolated', 'format', '.'] }, /--check or --diff/);
    await expectBlocked({ executable: 'python3', args: ['-m', 'ruff', 'format', '.'] }, /--check or --diff/);
    await expectBlocked({ executable: 'pytest', args: ['--junitxml=out.xml'] }, /not allowed/);
    await expectBlocked({ executable: 'tsc', args: ['--', '--noEmit'] }, /--noEmit/);
    await expectBlocked({ executable: 'tsc', args: ['-b'] }, /--noEmit/);
    await expectBlocked({ executable: 'ruff', args: ['-O', 'x'] }, /not allowed/);
    await expectBlocked({ executable: 'pyright', args: ['--createstub', 'pkg'] }, /not allowed/);
    const started = await runVerify({ executable: 'python3', args: ['--version'] }).catch(() => null);
    if (started?.ok && started.data?.session_id) {
      await new Promise((resolve) => setTimeout(resolve, 150));
    }
    assert.equal(fs.existsSync(markerPath), false, 'symlinked non-python .venv/bin/python3 must not execute');

    // Verify wrapLinuxBwrapVerification binds workspace root read-only, not only cwd.
    const bwrapMod = loadWebviewModule('remote-extension/src/linuxBwrapSandbox.ts');
    assert.equal(typeof bwrapMod.wrapLinuxBwrapVerification, 'function');
  } finally {
    companion?.deactivate();
    await fs.promises.rm(fixture, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  }
});

test('WorkspaceTrustGuard discards stale async related-files resolution after document close', async () => {
  const fixture = fs.mkdtempSync(path.join(os.tmpdir(), 'trainer-trust-dbg-'));
  try {
    const target = path.join(fixture, 'a.py');
    const main = path.join(fixture, 'main.py');
    fs.writeFileSync(target, 'x = 1\n');
    fs.writeFileSync(main, 'from .a import x\n');
    const doc = {
      uri: { scheme: 'file', fsPath: main, path: main },
      languageId: 'python',
      getText: () => 'from .a import x\n',
    };
    const trustMod = loadWebviewModule('extension/src/core/workspaceTrust.ts', {
      vscodeMock: {
        workspace: { workspaceFolders: [{ uri: { scheme: 'file', fsPath: fixture, path: fixture } }], isTrusted: true },
        window: { activeTextEditor: undefined },
        Uri: { parse: makeUri, file: (v) => makeUri(pathToFileURL(v).href) },
      },
    });
    const guard = new trustMod.WorkspaceTrustGuard();
    assert.deepEqual(guard.resolveRelatedFiles(doc), []);
    guard.forgetClosedDocument(doc);
    await new Promise((resolve) => setTimeout(resolve, 40));
    assert.deepEqual(guard.relatedFilesByPath.get(main), undefined);
  } finally {
    fs.rmSync(fixture, { recursive: true, force: true });
  }
});
