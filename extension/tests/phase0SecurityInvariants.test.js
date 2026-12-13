'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { loadWithVscodeMock } = require('./helpers/loadWithVscodeMock');

const repoRoot = path.resolve(__dirname, '..', '..');

test('resolveWebviewCommand strips filePaths and marks __fromWebview on resource/upload', () => {
  const { resolveWebviewCommand } = require(
    path.join(repoRoot, 'extension', 'dist', 'extension', 'src', 'core', 'webviewCommandRouting.js'),
  );
  const direct = resolveWebviewCommand({
    type: 'resource/upload',
    payload: { mode: 'files', filePaths: ['/etc/passwd'], targetFolder: 'notes' },
  });
  assert.equal(direct.commandId, 'trainer.resource.upload');
  assert.equal(direct.payload.__fromWebview, true);
  assert.equal('filePaths' in direct.payload, false);
  assert.equal(direct.payload.targetFolder, 'notes');

  const viaExecute = resolveWebviewCommand({
    type: 'command/execute',
    payload: {
      commandId: 'trainer.resource.upload',
      payload: { mode: 'files', filePaths: ['/etc/shadow'] },
    },
  });
  assert.equal(viaExecute.commandId, 'trainer.resource.upload');
  assert.equal(viaExecute.payload.__fromWebview, true);
  assert.equal('filePaths' in viaExecute.payload, false);
});

test('revealSandboxPathCommand rejects paths outside allowed sandbox/workspace roots', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'trainer-p0-reveal-'));
  const sandboxDir = path.join(tmpDir, 'sandbox');
  const outsideDir = path.join(tmpDir, 'outside');
  fs.mkdirSync(sandboxDir, { recursive: true });
  fs.mkdirSync(outsideDir, { recursive: true });
  const outsideFile = path.join(outsideDir, 'secret.txt');
  fs.writeFileSync(outsideFile, 'secret', 'utf8');

  let revealedUri = null;
  const resourceCommandsPath = path.resolve(
    repoRoot,
    'extension',
    'dist',
    'extension',
    'src',
    'commands',
    'resourceCommands.js',
  );
  const workbenchDataPath = path.resolve(
    repoRoot,
    'extension',
    'dist',
    'extension',
    'src',
    'core',
    'workbenchData.js',
  );
  const { createDefaultBootstrapData } = require(workbenchDataPath);
  const { revealSandboxPathCommand } = loadWithVscodeMock(resourceCommandsPath, {
    commands: {
      executeCommand: async (command, uri) => {
        if (command === 'revealFileInOS') {
          revealedUri = uri;
        }
      },
    },
  });

  const bootstrap = createDefaultBootstrapData({
    trusted: true,
    workspaceFolder: sandboxDir,
    recentFiles: [],
    recentEditedFiles: [],
  });
  bootstrap.memory.sandboxState = {
    sandboxRootPath: sandboxDir,
    rootPath: sandboxDir,
  };
  const context = {
    trustGuard: { ensureTrusted: async () => true },
    getHostState: () => ({
      workspace: { trusted: true, workspaceFolder: sandboxDir },
      bootstrap,
    }),
  };

  try {
    const blocked = await revealSandboxPathCommand(context, { path: outsideFile });
    assert.equal(blocked.ok, false);
    assert.equal(revealedUri, null);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('mermaidDiagram forbids SVG image/feimage/use tags and style/href attributes before scrub', () => {
  const mermaidSource = fs.readFileSync(
    path.join(repoRoot, 'extension', 'webview', 'src', 'lib', 'mermaidDiagram.ts'),
    'utf8',
  );
  for (const tag of ['"image"', '"feimage"', '"use"']) {
    assert.ok(mermaidSource.includes(tag), `Missing forbidden Mermaid tag: ${tag}`);
  }
  for (const attr of ['"style"', '"href"']) {
    assert.ok(mermaidSource.includes(attr), `Missing forbidden Mermaid attr: ${attr}`);
  }
});
