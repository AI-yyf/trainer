'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const { loadWithVscodeMock } = require('./helpers/loadWithVscodeMock');

const repoRoot = path.resolve(__dirname, '..', '..');

test('enrichMacQuarantineHint appends xattr recovery command for macOS Gatekeeper blocks only', () => {
  const modPath = path.join(repoRoot, 'extension', 'dist', 'extension', 'src', 'core', 'macosQuarantineRecovery.js');
  const { enrichMacQuarantineHint } = require(modPath);

  const macSigkill = enrichMacQuarantineHint(
    'Sidecar exited before readiness (code=null, signal=SIGKILL)',
    '/Users/demo/.vscode/extensions/trainer/bundled/bin/darwin-arm64/trainer-sidecar',
    'darwin',
  );
  assert.match(macSigkill, /xattr -dr com\.apple\.quarantine/);
  assert.match(macSigkill, /darwin-arm64/);

  const macNormal = enrichMacQuarantineHint('Connection refused', '/tmp/bin/trainer-sidecar', 'darwin');
  assert.equal(macNormal, 'Connection refused');

  const linuxSigkill = enrichMacQuarantineHint(
    'Sidecar exited before readiness (code=null, signal=SIGKILL)',
    '/opt/trainer/trainer-sidecar',
    'linux',
  );
  assert.equal(linuxSigkill, 'Sidecar exited before readiness (code=null, signal=SIGKILL)');
});

test('browser extension manifest enforces minimal loopback-only mandatory host_permissions and ships PRIVACY.md', () => {
  const manifest = JSON.parse(
    fs.readFileSync(path.join(repoRoot, 'browser-extension', 'manifest.json'), 'utf8'),
  );
  assert.deepEqual(manifest.host_permissions, ['http://127.0.0.1/*', 'http://localhost/*']);
  assert.ok(Array.isArray(manifest.optional_host_permissions));
  assert.ok(manifest.optional_host_permissions.includes('https://*/*'));

  const privacyPath = path.join(repoRoot, 'PRIVACY.md');
  assert.equal(fs.existsSync(privacyPath), true);
  const privacyText = fs.readFileSync(privacyPath, 'utf8');
  assert.match(privacyText, /127\.0\.0\.1/);
  assert.match(privacyText, /does \*\*not\*\* read, export, sync, or store browser cookies/i);
});

test('remoteVerifyActiveFileCommand supports TypeScript and JavaScript files beyond Python', async () => {
  const remoteVerificationModulePath = path.join(
    repoRoot,
    'extension',
    'dist',
    'extension',
    'src',
    'commands',
    'remoteVerificationCommands.js',
  );
  const launchedSpecs = [];
  for (const [fileName, expectedExec, expectedFirstArg] of [
    ['app.ts', 'tsc', '--noEmit'],
    ['helper.js', 'node', '--check'],
    ['helper.test.js', 'node', '--test'],
  ]) {
    const uri = {
      scheme: 'vscode-remote',
      authority: 'ssh-remote+box',
      path: `/workspace/${fileName}`,
      fsPath: `/workspace/${fileName}`,
      toString: () => `vscode-remote://ssh-remote+box/workspace/${fileName}`,
    };
    const folderUri = {
      scheme: 'vscode-remote',
      authority: 'ssh-remote+box',
      path: '/workspace',
      fsPath: '/workspace',
      toString: () => 'vscode-remote://ssh-remote+box/workspace',
    };
    const { remoteVerifyActiveFileCommand } = loadWithVscodeMock(remoteVerificationModulePath, {
      FileType: { Unknown: 0, File: 1, Directory: 2 },
      Uri: { parse: () => folderUri },
      window: { activeTextEditor: { document: { uri } } },
      workspace: {
        workspaceFolders: [{ uri: folderUri }],
        getWorkspaceFolder: () => ({ uri: folderUri }),
      },
    });
    const context = {
      getSessionId: () => 'sess-1',
      getHostState: () => ({
        workspace: {
          isRemoteWorkspace: true,
          remoteName: 'ssh-remote',
          workspaceUri: 'vscode-remote://ssh-remote+box/workspace',
        },
        bootstrap: { workspaceTrainingState: {} },
      }),
      trustGuard: { ensureTrusted: async () => true },
      outputChannel: { appendLine: () => {} },
      workbench: { postMessage: async () => {} },
      sidecarManager: { getStatus: () => ({ lifecycle: 'ready', port: 8765 }) },
      sidecarClient: { postJson: async () => ({ ok: true }) },
      workspaceGateway: {
        location: () => ({ uri: folderUri }),
        capabilities: async () => ({ companionAvailable: true, verify: true, companionVersion: '1.6.7' }),
        stat: async (u) => ({ uri: u.toString(), type: 1, size: 12, mtime: 1 }),
        environment: async () => ({ os: 'linux', arch: 'x64', node_version: 'v22.0.0' }),
        hashArtifact: async () => 'a'.repeat(64),
        runVerification: async (spec, options) => {
          launchedSpecs.push({ fileName, spec });
          options.onStart?.({ session_id: `run-${fileName}` });
          return {
            state: 'completed',
            result: 'passed',
            exit_code: 0,
            execution_location: 'remote:ssh-remote',
            stdout: 'ok',
            stderr: '',
          };
        },
      },
    };
    const res = await remoteVerifyActiveFileCommand(context);
    assert.equal(res.ok, true, `${fileName}: ${res.message}`);
    await new Promise((r) => setTimeout(r, 20));
    const entry = launchedSpecs.find((x) => x.fileName === fileName);
    assert.ok(entry);
    assert.equal(entry.spec.executable, expectedExec);
    assert.equal(entry.spec.args[0], expectedFirstArg);
  }
});
