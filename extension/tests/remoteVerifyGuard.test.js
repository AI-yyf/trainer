'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL, fileURLToPath } = require('node:url');
const { loadWebviewModule } = require('./helpers/loadWebviewModule');

const fixture = fs.mkdtempSync(path.join(os.tmpdir(), 'trainer-remote-guard-'));
fs.writeFileSync(path.join(fixture, 'sample.py'), 'def add(a, b):\n    return a + b\n');
const workspaceRoot = pathToFileURL(fixture).href;

function uri(value) {
  const parsed = new URL(value);
  const decodedPath = decodeURIComponent(parsed.pathname);
  return {
    scheme: parsed.protocol.slice(0, -1),
    authority: decodeURIComponent(parsed.host),
    path: decodedPath,
    fsPath: parsed.protocol === 'file:' ? fileURLToPath(parsed) : decodedPath,
    toString: () => parsed.href,
  };
}

function load(source, vscode) {
  return loadWebviewModule(source, { vscodeMock: vscode });
}

const handlers = new Map();
let workspaceTrusted = true;
const companion = load('remote-extension/src/extension.ts', {
  Uri: { parse: uri, file: (value) => uri(pathToFileURL(value).href) },
  env: { remoteName: 'ssh-remote' },
  languages: { getDiagnostics: () => [] },
  commands: {
    registerCommand: (name, handler) => {
      handlers.set(name, handler);
      return { dispose() {} };
    },
  },
  workspace: {
    get isTrusted() {
      return workspaceTrusted;
    },
    workspaceFolders: [{ uri: uri(workspaceRoot) }],
    fs: { readFile: (value) => fs.promises.readFile(value.fsPath) },
    findFiles: async () => [],
  },
});
companion.activate({ subscriptions: [] });

async function remoteVerifyStart(spec) {
  const handler = handlers.get('trainer.remote.request');
  return handler({
    protocol_version: 2,
    operation: 'verify_start',
    spec,
  });
}

test('remote verify_start rejects shells, destructive commands, and mutating inline scripts', async () => {
  for (const executable of ['bash', '/bin/sh', 'zsh', 'rm', 'git', 'curl', 'sudo']) {
    const res = await remoteVerifyStart({ executable, args: ['-c', 'echo hi'], cwd: workspaceRoot });
    assert.equal(res.ok, false, executable);
    assert.match(res.error?.detail ?? '', /not allowed/i);
  }

  const arbitrary = await remoteVerifyStart({ executable: 'ruby', args: ['-e', 'puts 1'], cwd: workspaceRoot });
  assert.equal(arbitrary.ok, false);
  assert.match(arbitrary.error?.detail ?? '', /allowlist/i);

  const mutatingNode = await remoteVerifyStart({
    executable: process.execPath,
    args: ['-e', "require('fs').writeFileSync('pwned.txt', 'x')"],
    cwd: workspaceRoot,
  });
  assert.equal(mutatingNode.ok, false);
  assert.match(mutatingNode.error?.detail ?? '', /disallowed mutating/i);

  const mutatingPython = await remoteVerifyStart({
    executable: 'python3',
    args: ['-c', "import os; os.remove('sample.py')"],
    cwd: workspaceRoot,
  });
  assert.equal(mutatingPython.ok, false);
  assert.match(mutatingPython.error?.detail ?? '', /disallowed mutating/i);
});

test('remote verify_start rejects runners whose arguments name code to execute', async () => {
  // A package manager runs the script its argument names, a build tool runs
  // the workspace's recipes, build scripts and generators. None of that is a
  // check, and all of it runs whatever the argument points at.
  for (const [executable, args] of [
    ['npm', ['exec', '--', 'sh', '-c', 'echo pwned']],
    ['npm', ['run', 'anything']],
    ['npx', ['--yes', 'some-package']],
    ['pnpm', ['run', 'anything']],
    ['yarn', ['run', 'anything']],
    ['make', ['install']],
    ['cmake', ['--build', '.']],
    ['gradle', ['build']],
    ['mvn', ['package']],
    ['bazel', ['run', '//:target']],
    ['cargo', ['build']],
    ['go', ['generate', './...']],
    ['dotnet', ['run']],
    ['java', ['-jar', 'anything.jar']],
    ['javac', ['Sample.java']],
    ['rustc', ['main.rs']],
    ['gcc', ['-o', 'out', 'main.c']],
    ['g++', ['-o', 'out', 'main.cc']],
    ['clang', ['-o', 'out', 'main.c']],
    ['clang++', ['-o', 'out', 'main.cc']],
  ]) {
    const res = await remoteVerifyStart({ executable, args, cwd: workspaceRoot });
    assert.equal(res.ok, false, `${executable} ${args.join(' ')} must be refused`);
    assert.match(res.error?.detail ?? '', /allowlist/i, executable);
  }
});

test('remote verify_start refuses a checker option that writes to the workspace', async () => {
  for (const [executable, args, pattern] of [
    ['tsc', ['-p', '.'], /--noEmit/],
    ['tsc', ['--noEmit', '--outDir', 'dist'], /not allowed/i],
    ['eslint', ['.', '--fix'], /not allowed/i],
    ['ruff', ['check', '.', '--fix'], /not allowed/i],
    ['vitest', ['run', '-u'], /not allowed/i],
    ['jest', ['--updateSnapshot'], /not allowed/i],
    ['mypy', ['.', '--output-file', 'out.txt'], /not allowed/i],
  ]) {
    const res = await remoteVerifyStart({ executable, args, cwd: workspaceRoot });
    assert.equal(res.ok, false, `${executable} ${args.join(' ')} must be refused`);
    assert.match(res.error?.detail ?? '', pattern, `${executable} ${args.join(' ')}`);
  }

  // The same runner with a read-only option set is still allowed to start.
  const allowed = await remoteVerifyStart({
    executable: 'tsc',
    args: ['--noEmit', '-p', '.'],
    cwd: workspaceRoot,
  });
  assert.equal(allowed.ok, true, allowed.error?.detail);
});

test('remote verify_start needs a trusted workspace', async () => {
  workspaceTrusted = false;
  try {
    const res = await remoteVerifyStart({
      executable: 'pytest',
      args: ['sample.py'],
      cwd: workspaceRoot,
    });
    assert.equal(res.ok, false);
    assert.match(res.error?.detail ?? '', /trusted workspace/i);
  } finally {
    workspaceTrusted = true;
  }
});

test('remote verify_start runs read-only checks with PYTHONDONTWRITEBYTECODE=1 without polluting workspace', async () => {
  const started = await remoteVerifyStart({
    executable: process.execPath,
    args: ['-e', 'process.stdout.write(process.env.PYTHONDONTWRITEBYTECODE || "")'],
    cwd: workspaceRoot,
  });
  assert.equal(started.ok, true, started.error?.detail);
  const sessionId = started.verification_session.session_id;
  const handler = handlers.get('trainer.remote.request');
  let status;
  // The check runs as a child process. On a loaded machine the spawn and the
  // run take far longer than the work itself, so the poll budget has to cover
  // the wait, not just the work.
  for (let i = 0; i < 240; i += 1) {
    const polled = await handler({
      protocol_version: 2,
      operation: 'verify_status',
      session_id: sessionId,
      stdout_offset: 0,
      stderr_offset: 0,
    });
    status = polled.verification_status;
    if (status.state !== 'running') {
      break;
    }
    await new Promise((r) => setTimeout(r, 50));
  }
  assert.equal(status.state, 'completed');
  assert.equal(status.result, 'passed');
  assert.equal(status.stdout_chunk, '1');
});

test.after(async () => {
  companion.deactivate();
  await fs.promises.rm(fixture, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
});
