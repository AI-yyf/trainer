'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const Module = require('node:module');
const { pathToFileURL } = require('node:url');
const { buildSync } = require('../webview/node_modules/esbuild');

const root = path.resolve(__dirname, '../..');
const fixture = fs.mkdtempSync(path.join(os.tmpdir(), 'trainer-remote-guard-'));
fs.writeFileSync(path.join(fixture, 'sample.py'), 'def add(a, b):\n    return a + b\n');
const workspaceRoot = pathToFileURL(fixture).href;

function uri(value) {
  const parsed = new URL(value);
  return {
    scheme: parsed.protocol.slice(0, -1),
    authority: decodeURIComponent(parsed.host),
    path: decodeURIComponent(parsed.pathname),
    fsPath: decodeURIComponent(parsed.pathname),
    toString: () => parsed.href,
  };
}

function load(source, vscode) {
  const filename = path.join(root, source);
  const { outputFiles } = buildSync({
    entryPoints: [filename],
    bundle: true,
    platform: 'node',
    format: 'cjs',
    write: false,
    external: ['vscode'],
  });
  const mod = new Module(filename, module);
  mod.filename = filename;
  mod.paths = Module._nodeModulePaths(path.dirname(filename));
  const originalRequire = mod.require.bind(mod);
  mod.require = (request) => (request === 'vscode' ? vscode : originalRequire(request));
  mod._compile(outputFiles[0].text, filename);
  return mod.exports;
}

const handlers = new Map();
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
  for (let i = 0; i < 40; i += 1) {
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
    await new Promise((r) => setTimeout(r, 25));
  }
  assert.equal(status.state, 'completed');
  assert.equal(status.result, 'passed');
  assert.equal(status.stdout_chunk, '1');
});

test.after(async () => {
  companion.deactivate();
  await fs.promises.rm(fixture, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
});
