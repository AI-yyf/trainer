'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const { loadWithVscodeMock } = require('./helpers/loadWithVscodeMock');

const modulePath = path.resolve(
  __dirname,
  '..',
  'dist',
  'extension',
  'src',
  'commands',
  'editorSelectionCommands.js',
);

const LINES = ['import os', 'def load(path):', '    return open(path).read()', '', 'x = 1'];

class Range {
  constructor(startLine, startCharacter, endLine, endCharacter) {
    this.start = { line: startLine, character: startCharacter };
    this.end = { line: endLine, character: endCharacter };
  }

  intersection(other) {
    const start = Math.max(this.start.line, other.start.line);
    const end = Math.min(this.end.line, other.end.line);
    return start <= end ? new Range(start, 0, end, 0) : undefined;
  }
}

function createVscodeMock({ lines = LINES, selection, diagnostics = [] } = {}) {
  const document = {
    uri: { scheme: 'file', path: '/repo/src/app.py', toString: () => 'file:///repo/src/app.py' },
    languageId: 'python',
    lineCount: lines.length,
    lineAt: (index) => ({ text: lines[index], range: new Range(index, 0, index, lines[index].length) }),
    getText: (range) => lines.slice(range.start.line, range.end.line + 1).join('\n'),
  };
  return {
    Range,
    DiagnosticSeverity: { Error: 0, Warning: 1, Information: 2, Hint: 3 },
    window: {
      activeTextEditor: selection ? { document, selection } : undefined,
    },
    workspace: {
      asRelativePath: () => 'src/app.py',
    },
    languages: {
      getDiagnostics: () => diagnostics,
    },
  };
}

function createContext(language = 'zh-CN') {
  const posted = [];
  let shown = 0;
  return {
    getHostState: () => ({ bootstrap: { memory: { workspace: { responseLanguage: language } } } }),
    workbench: {
      async show() {
        shown += 1;
      },
      async syncState() {},
      async postMessage(message) {
        posted.push(message);
      },
    },
    __posted: posted,
    __shownCount: () => shown,
  };
}

test('explaining a selection sends it as the question, at once', async () => {
  const selection = new Range(1, 0, 2, 33);
  const vscodeMock = createVscodeMock({ selection });
  const { askCoachAboutEditorSelectionCommand } = loadWithVscodeMock(modulePath, vscodeMock);
  const context = createContext();

  const result = await askCoachAboutEditorSelectionCommand(context, 'explain');

  assert.equal(result.ok, true);
  assert.equal(context.__shownCount(), 1, 'the coach is brought forward first');
  const [message] = context.__posted;
  assert.equal(message.type, 'ui/coachPrompt');
  assert.equal(message.payload.submit, true);
  assert.match(message.payload.draft, /^请讲懂这段代码（`src\/app.py:2-3`）/);
  assert.match(message.payload.draft, /```python\ndef load\(path\):\n    return open\(path\)\.read\(\)\n```/);
});

test('diagnosing without a selection reads the line under the cursor and its diagnostics', async () => {
  const selection = new Range(2, 10, 2, 10);
  const diagnostics = [
    { severity: 0, message: 'FileNotFoundError: missing.txt\nTraceback omitted', range: new Range(2, 11, 2, 25) },
    { severity: 1, message: 'Unused import', range: new Range(0, 0, 0, 10) },
  ];
  const vscodeMock = createVscodeMock({ selection, diagnostics });
  const { askCoachAboutEditorSelectionCommand } = loadWithVscodeMock(modulePath, vscodeMock);
  const context = createContext();

  const result = await askCoachAboutEditorSelectionCommand(context, 'diagnose');

  assert.equal(result.ok, true);
  const draft = context.__posted[0].payload.draft;
  assert.match(draft, /^帮我诊断这里的问题（`src\/app.py:3`）/);
  // Only the problem on that line is quoted, as one line each.
  assert.match(draft, /- \[Error\] 第 3 行：FileNotFoundError: missing\.txt/);
  assert.doesNotMatch(draft, /Unused import/);
  assert.match(draft, /```python\n    return open\(path\)\.read\(\)\n```/);
});

test('a quiz asks closed book and withholds the answer', async () => {
  const vscodeMock = createVscodeMock({ selection: new Range(4, 0, 4, 5) });
  const { askCoachAboutEditorSelectionCommand } = loadWithVscodeMock(modulePath, vscodeMock);
  const context = createContext();

  const result = await askCoachAboutEditorSelectionCommand(context, 'quiz');

  assert.equal(result.ok, true);
  const draft = context.__posted[0].payload.draft;
  assert.match(draft, /基于这段代码考考我（`src\/app.py:5`，闭卷）：先不要给答案/);
  assert.match(draft, /```python\nx = 1\n```/);
});

test('the English voice is used when the learner works in English', async () => {
  const vscodeMock = createVscodeMock({ selection: new Range(4, 0, 4, 5) });
  const { askCoachAboutEditorSelectionCommand } = loadWithVscodeMock(modulePath, vscodeMock);

  const result = await askCoachAboutEditorSelectionCommand(createContext('en-US'), 'explain');

  assert.equal(result.message, 'Asked the coach about the selected code.');
});

test('a very long selection is cut and the coach is told so', async () => {
  const lines = Array.from({ length: 400 }, (_, index) => `line ${index} ${'x'.repeat(20)}`);
  const vscodeMock = createVscodeMock({ lines, selection: new Range(0, 0, 399, 0) });
  const { askCoachAboutEditorSelectionCommand } = loadWithVscodeMock(modulePath, vscodeMock);
  const context = createContext();

  await askCoachAboutEditorSelectionCommand(context, 'explain');

  const draft = context.__posted[0].payload.draft;
  assert.match(draft, /只附上了前 4000 个字符/);
  const code = /```python\n([\s\S]*?)\n```/.exec(draft)[1];
  assert.ok(code.length > 3900 && code.length <= 4000, `cut to ${code.length} characters`);
});

test('with no file open nothing is sent', async () => {
  const vscodeMock = createVscodeMock();
  const { askCoachAboutEditorSelectionCommand } = loadWithVscodeMock(modulePath, vscodeMock);
  const context = createContext();

  const result = await askCoachAboutEditorSelectionCommand(context, 'explain');

  assert.equal(result.ok, false);
  assert.equal(result.message, '请先在编辑器里打开一个文件。');
  assert.equal(context.__posted.length, 0);
});

test('the palette keeps a handful of commands and the editor menu carries the three questions', () => {
  const manifest = JSON.parse(fs.readFileSync(path.resolve(__dirname, '..', 'package.json'), 'utf8'));
  const palette = manifest.contributes.menus.commandPalette;
  const hidden = palette.filter((entry) => entry.when === 'false').map((entry) => entry.command);
  // A command with no palette rule is shown by default: that is the kept set.
  const ruled = new Set(palette.map((entry) => entry.command));
  const visible = manifest.contributes.commands
    .map((entry) => entry.command)
    .filter((command) => !hidden.includes(command))
    .sort();
  const editorMenu = manifest.contributes.menus['editor/context'].map((entry) => entry.command);

  assert.deepEqual(
    [...visible].sort(),
    [
      'trainer.browserCapture.pairingCode',
      'trainer.editor.diagnoseSelection',
      'trainer.editor.explainSelection',
      'trainer.editor.quizSelection',
      'trainer.evaluate.currentFile',
      'trainer.openWorkbench',
      'trainer.provider.configure',
      'trainer.remote.installCompanion',
      'trainer.reviewQueue.open',
      'trainer.sidecar.restart',
      'trainer.workspace.chooseProject',
      'trainer.workspace.createStudyProject',
    ],
  );
  // Every other command stays declared and invokable, just not in the palette;
  // the three editor questions carry a contextual rule instead of "false".
  assert.equal(hidden.length, manifest.contributes.commands.length - visible.length);
  assert.equal(ruled.size, hidden.length + editorMenu.length);
  for (const command of editorMenu) {
    assert.notEqual(palette.find((item) => item.command === command).when, 'false');
  }
  assert.deepEqual(editorMenu, [
    'trainer.editor.explainSelection',
    'trainer.editor.diagnoseSelection',
    'trainer.editor.quizSelection',
  ]);
  // The questions also work on the line under the cursor, so every entry
  // point asks for editor focus, not a selection; and a Mac uses Cmd.
  for (const command of editorMenu) {
    assert.equal(
      manifest.contributes.menus['editor/context'].find((entry) => entry.command === command).when,
      'editorTextFocus',
    );
    assert.equal(palette.find((entry) => entry.command === command).when, 'editorTextFocus');
  }
  assert.deepEqual(
    manifest.contributes.keybindings.map((entry) => `${entry.key} (${entry.mac}) → ${entry.command} [${entry.when}]`),
    [
      'ctrl+alt+t e (cmd+alt+t e) → trainer.editor.explainSelection [editorTextFocus]',
      'ctrl+alt+t d (cmd+alt+t d) → trainer.editor.diagnoseSelection [editorTextFocus]',
      'ctrl+alt+t q (cmd+alt+t q) → trainer.editor.quizSelection [editorTextFocus]',
    ],
  );
  // A command the status bar runs is a declared command, findable by name.
  assert.deepEqual(
    manifest.contributes.commands.find((entry) => entry.command === 'trainer.reviewQueue.open'),
    { command: 'trainer.reviewQueue.open', title: 'Trainer: Open Due Reviews' },
  );
});
