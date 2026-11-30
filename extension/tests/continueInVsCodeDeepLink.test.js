'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');

const { loadWithVscodeMock } = require('./helpers/loadWithVscodeMock');

const deepLinkModulePath = path.resolve(
  __dirname,
  '..',
  'dist',
  'extension',
  'src',
  'browserCapture',
  'deepLink.js',
);

/**
 * "Continue in VS Code" from the browser side panel lands on the practice that
 * was blocked — the training surface on that card — and, when the step names
 * the file it touches, on that file opened read-only beside it.
 */

function loadDeepLink() {
  return loadWithVscodeMock(deepLinkModulePath, { window: {}, workspace: {}, commands: {} });
}

function createDeps({ openFile } = {}) {
  const posted = [];
  const opened = [];
  const deps = {
    workbench: {
      async show() {},
      async postMessage(message) {
        posted.push(message);
      },
      isVisible: () => true,
    },
    outputChannel: { appendLine() {} },
    async openFile(target) {
      opened.push(target);
      if (openFile) {
        await openFile(target);
      }
    },
  };
  return { deps, posted, opened };
}

test('a training deep link names the card and, when given, the file and line', () => {
  const { parseTrainerDeepLink } = loadDeepLink();

  assert.deepEqual(parseTrainerDeepLink({ path: '/training', query: 'cardId=card-42' }), {
    kind: 'workbench',
    activeView: 'training',
    trainingCardId: 'card-42',
  });
  assert.deepEqual(
    parseTrainerDeepLink({
      path: '/training',
      query: 'cardId=card-42&file=src%2Fpayments.py&line=42',
    }),
    {
      kind: 'workbench',
      activeView: 'training',
      trainingCardId: 'card-42',
      file: 'src/payments.py',
      line: 42,
    },
  );
  // A card is a practice wherever the link's route points.
  assert.equal(parseTrainerDeepLink({ path: '/coach', query: 'cardId=card-42' }).activeView, 'training');
  // A line without a file names nothing.
  assert.deepEqual(parseTrainerDeepLink({ path: '/coach', query: 'line=7' }), {
    kind: 'workbench',
    activeView: 'coach',
  });
});

test('a deep link never opens a file outside the project', () => {
  const { parseTrainerDeepLink } = loadDeepLink();
  for (const file of [
    '/etc/passwd',
    '../secrets.env',
    'src/../../etc/hosts',
    'C:\\Windows\\win.ini',
    'file:///etc/passwd',
    'https://example.com/x',
    '',
  ]) {
    const parsed = parseTrainerDeepLink({ path: '/coach', query: `file=${encodeURIComponent(file)}` });
    assert.equal(parsed.file, undefined, file);
    assert.equal(parsed.line, undefined, file);
  }
  // A malformed card id is dropped, not passed on — and moves nothing.
  const malformed = parseTrainerDeepLink({ path: '/training', query: 'cardId=../x' });
  assert.equal(malformed.trainingCardId, undefined);
  assert.equal(malformed.activeView, 'training');
  assert.equal(parseTrainerDeepLink({ path: '/coach', query: 'cardId=../x' }).activeView, 'coach');
});

test('handling the link restores the training surface on that card, then opens the file', async () => {
  const { handleTrainerDeepLink } = loadDeepLink();
  const { deps, posted, opened } = createDeps();

  const result = await handleTrainerDeepLink(deps, {
    path: '/training',
    query: 'cardId=card-42&file=src%2Fpayments.py&line=42',
    toString: () => 'vscode://local.trainer-extension/training?cardId=card-42',
  });

  assert.equal(result.handled, true);
  assert.deepEqual(posted, [
    {
      type: 'ui/restoreView',
      payload: { activeView: 'training', trainingCardId: 'card-42' },
    },
  ]);
  // Read-only, on the line the practice is about.
  assert.deepEqual(opened, [{ path: 'src/payments.py', line: 42 }]);
});

test('a link that names no card restores the surface exactly as before', async () => {
  const { handleTrainerDeepLink } = loadDeepLink();
  const { deps, posted, opened } = createDeps();

  await handleTrainerDeepLink(deps, {
    path: '/coach',
    toString: () => 'vscode://local.trainer-extension/coach',
  });

  assert.deepEqual(posted, [{ type: 'ui/restoreView', payload: { activeView: 'coach' } }]);
  assert.deepEqual(opened, []);
});

test('a file the editor cannot open does not undo the surface switch', async () => {
  const { handleTrainerDeepLink } = loadDeepLink();
  const lines = [];
  const { deps, posted } = createDeps({
    openFile: async () => {
      throw new Error('no such file in this project');
    },
  });
  deps.outputChannel = { appendLine: (line) => lines.push(line) };

  const result = await handleTrainerDeepLink(deps, {
    path: '/training',
    query: 'cardId=card-42&file=missing.py',
    toString: () => 'vscode://local.trainer-extension/training?cardId=card-42&file=missing.py',
  });

  // The link is still handled: the practice is on screen; the file is a log note.
  assert.equal(result.handled, true);
  assert.equal(posted[0].payload.trainingCardId, 'card-42');
  assert.equal(lines.length, 1);
  assert.match(lines[0], /could not open missing\.py: no such file/);
});
