'use strict';

// Contract: a command the manifest declares has to exist in the host.
//
// VS Code renders `contributes.commands` in the palette and in menus, and
// invoking an id nobody registered fails with "command '<id>' not found" — a
// dead entry the learner cannot tell apart from a bug in Trainer.
//
// `trainer.reviewQueue.open` was declared this way while the status bar
// actually ran `trainer.review.openQueue`, so its palette entry never worked.
// The check loads the compiled host and compares the manifest with what
// activation really registers, so it stays honest when the sources move.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const { loadWithVscodeMock } = require('./helpers/loadWithVscodeMock');

const manifestPath = path.resolve(__dirname, '..', 'package.json');
const commandIndexModulePath = path.resolve(
  __dirname,
  '..',
  'dist',
  'extension',
  'src',
  'commands',
  'index.js',
);

function readManifest() {
  return JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
}

/** Every id `registerCommands` hands to `vscode.commands.registerCommand`. */
function registeredCommandIds() {
  const registered = [];
  const vscodeMock = {
    Uri: { joinPath: (base, ...parts) => ({ fsPath: path.join(base.fsPath, ...parts) }) },
    commands: {
      registerCommand: (commandId) => {
        registered.push(commandId);
        return { dispose() {} };
      },
      executeCommand: async () => undefined,
    },
    window: {
      createOutputChannel: () => ({ appendLine() {} }),
      showQuickPick: async () => undefined,
      showInformationMessage: async () => undefined,
      showWarningMessage: async () => undefined,
      showErrorMessage: async () => undefined,
      showOpenDialog: async () => undefined,
      showInputBox: async () => undefined,
    },
    env: { clipboard: { readText: async () => '', writeText: async () => undefined } },
    workspace: { isTrusted: true },
  };
  const { registerCommands } = loadWithVscodeMock(commandIndexModulePath, vscodeMock);
  registerCommands(
    { subscriptions: [], extensionUri: { fsPath: path.resolve(__dirname, '..') } },
    {
      outputChannel: { appendLine() {} },
      sidecarClient: {},
      getHostState: () => ({ workspace: {}, bootstrap: { memory: { workspace: {} } } }),
      workbench: {
        show: async () => undefined,
        syncState: async () => undefined,
        postMessage: async () => undefined,
        setRefreshHandler: () => undefined,
      },
    },
  );
  return registered;
}

test('every command the manifest declares is registered by the host at activation', () => {
  const declared = readManifest().contributes.commands.map((entry) => entry.command);
  const registered = new Set(registeredCommandIds());

  const unregistered = declared.filter((commandId) => !registered.has(commandId));
  assert.deepEqual(
    unregistered,
    [],
    'a declared command with no registration answers "command not found" when a learner picks it',
  );
});

test('every command a menu or keybinding points at is declared in the manifest', () => {
  const contributes = readManifest().contributes;
  const declared = new Set(contributes.commands.map((entry) => entry.command));
  const referenced = [
    ...Object.values(contributes.menus ?? {}).flat(),
    ...(contributes.keybindings ?? []),
  ]
    .map((entry) => entry.command)
    .filter((commandId) => typeof commandId === 'string');

  const undeclared = [...new Set(referenced)].filter((commandId) => !declared.has(commandId));
  assert.deepEqual(
    undeclared,
    [],
    'a menu or keybinding entry without a declaration has no title and is dropped silently',
  );
});
