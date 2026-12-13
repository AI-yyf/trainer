'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL, fileURLToPath } = require('node:url');

const { loadWithVscodeMock } = require('./helpers/loadWithVscodeMock');

const modulePath = path.resolve(
  __dirname,
  '..',
  'dist',
  'extension',
  'src',
  'commands',
  'workspaceFileCommands.js',
);

// A real directory: the opener resolves real paths to follow links, so every
// file it may open has to exist on disk.
const ROOT = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'trainer-open-file-')));

/** The slice of the VS Code API the command touches, over an in-memory file tree. */
function createVscodeMock({ files = [], search = {}, symlinks = [], folders } = {}) {
  const editors = [];
  const decorationTypes = [];

  class Uri {
    constructor(scheme, authority, p) {
      this.scheme = scheme;
      this.authority = authority;
      this.path = p;
    }

    get fsPath() {
      if (this.scheme !== 'file') {
        return this.path;
      }
      const url = new URL('file:///');
      url.pathname = this.path.startsWith('/') ? this.path : `/${this.path}`;
      return fileURLToPath(url);
    }

    static file(p) {
      const parsed = pathToFileURL(String(p));
      return new Uri('file', '', decodeURIComponent(parsed.pathname));
    }

    static from({ scheme, authority, path: p }) {
      return new Uri(scheme, authority, p);
    }

    static parse(value, strict) {
      if (/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(value)) {
        const parsed = new URL(value);
        return new Uri(
          parsed.protocol.slice(0, -1),
          parsed.host,
          decodeURIComponent(parsed.pathname),
        );
      }
      if (strict) {
        // Real VS Code's Uri.parse(value, true) throws UriError when scheme is missing.
        throw new Error(`[UriError]: Scheme is missing: ${value}`);
      }
      return Uri.file(value);
    }

    static joinPath(base, ...parts) {
      // As the real one: `.` and `..` segments are resolved lexically.
      const joined = [
        base.path.replace(/\\/g, '/').replace(/\/$/, ''),
        ...parts.map((part) => String(part).replace(/\\/g, '/')),
      ]
        .join('/')
        .replace(/\/+/g, '/');
      const resolved = [];
      for (const segment of joined.split('/')) {
        if (segment === '' && resolved.length === 0) {
          resolved.push('');
          continue;
        }
        if (!segment || segment === '.') continue;
        if (segment === '..') {
          if (resolved.length > 1 || (resolved.length === 1 && resolved[0] !== '')) {
            resolved.pop();
          }
        } else {
          resolved.push(segment);
        }
      }
      return new Uri(base.scheme, base.authority, resolved.join('/') || '/');
    }
  }

  const workspaceFolders = folders ? folders(Uri) : [{ uri: Uri.file(ROOT) }];
  const isRemoteRoot = workspaceFolders.some((folder) => folder.uri.scheme !== 'file');
  const normalizeMockPath = (p) => (isRemoteRoot ? String(p).replace(/\\/g, '/') : Uri.file(p).path);
  const existing = new Set(files.map(normalizeMockPath));
  const links = new Set(symlinks.map(normalizeMockPath));

  class Range {
    constructor(startLine, startCharacter, endLine, endCharacter) {
      this.start = { line: startLine, character: startCharacter };
      this.end = { line: endLine, character: endCharacter };
    }
  }

  const mock = {
    Uri,
    Range,
    FileType: { File: 1, SymbolicLink: 64 },
    ViewColumn: { Beside: -2 },
    TextEditorRevealType: { InCenterIfOutsideViewport: 2 },
    OverviewRulerLane: { Full: 7 },
    ThemeColor: class ThemeColor {
      constructor(id) {
        this.id = id;
      }
    },
    RelativePattern: class RelativePattern {
      constructor(base, pattern) {
        this.base = base;
        this.pattern = pattern;
      }
    },
    workspace: {
      workspaceFolders,
      fs: {
        async stat(uri) {
          // A path is a folder when something registered lives below it; an
          // entry of `symlinks` may be either, and reports as a link either way.
          const directory = [...existing, ...links].some((p) => p.startsWith(`${uri.path}/`));
          if (!existing.has(uri.path) && !directory) {
            throw new Error('ENOENT');
          }
          return { type: (links.has(uri.path) ? 64 : 0) | (directory ? 2 : 1) };
        },
      },
      async openTextDocument(uri) {
        if (uri.path.endsWith('.png')) {
          throw new Error('File seems to be binary');
        }
        return {
          uri,
          lineCount: 100,
          lineAt: (index) => ({ text: `line ${index + 1}` }),
        };
      },
      async findFiles(pattern) {
        return (search[pattern.pattern] ?? []).map((p) => Uri.file(p));
      },
    },
    window: {
      visibleTextEditors: [],
      createTextEditorDecorationType(options) {
        const type = { options, dispose() {} };
        decorationTypes.push(type);
        return type;
      },
      async showTextDocument(document, options) {
        const editor = {
          document,
          options,
          selection: options.selection,
          decorations: [],
          revealed: undefined,
          setDecorations(type, ranges) {
            this.decorations.push({ type, ranges });
          },
          revealRange(range, type) {
            this.revealed = { range, type };
          },
        };
        editors.push(editor);
        // Every opened editor stays on screen, as it does in VS Code.
        mock.window.visibleTextEditors = [...editors];
        return editor;
      },
    },
    __editors: editors,
    __decorationTypes: decorationTypes,
  };
  return mock;
}

function createContext({ workspaceFolder = ROOT, language = 'en-US' } = {}) {
  return {
    getHostState() {
      return {
        workspace: { workspaceFolder },
        bootstrap: {
          memory: { workspace: { responseLanguage: language } },
        },
      };
    },
  };
}

const CONTENT = ['payments.py', 'src/app.py', 'notes.txt', 'image.png'].map((name) => `${ROOT}/${name}`);
fs.mkdirSync(path.join(ROOT, 'src'), { recursive: true });
for (const name of ['payments.py', 'src/app.py', 'notes.txt', 'image.png']) {
  fs.writeFileSync(path.join(ROOT, name), 'print(1)\n');
}

test('a named file opens in preview at its line, revealed and briefly highlighted', async () => {
  const vscodeMock = createVscodeMock({ files: CONTENT });
  const { openWorkspaceFileCommand } = loadWithVscodeMock(modulePath, vscodeMock);

  const result = await openWorkspaceFileCommand(createContext(), { path: 'payments.py', line: 42 });

  assert.equal(result.ok, true);
  const editor = vscodeMock.__editors[0];
  assert.equal(editor.document.uri.fsPath, path.join(ROOT, 'payments.py'));
  assert.equal(editor.document.uri.path, vscodeMock.Uri.file(path.join(ROOT, 'payments.py')).path);
  // Read-only by construction: a preview tab, never a pinned or dirty editor.
  assert.equal(editor.options.preview, true);
  // Line 42 is 0-based 41 in the editor.
  assert.deepEqual(editor.selection, new vscodeMock.Range(41, 0, 41, 'line 42'.length));
  assert.deepEqual(editor.revealed.range, editor.selection);
  // Any earlier mark is cleared, then this range is the one marked.
  assert.deepEqual(editor.decorations.at(-1).ranges, [editor.selection]);
  assert.equal(vscodeMock.__decorationTypes[0].options.isWholeLine, true);
});

test('a line range selects every line in it', async () => {
  const vscodeMock = createVscodeMock({ files: CONTENT });
  const { openWorkspaceFileCommand } = loadWithVscodeMock(modulePath, vscodeMock);

  const result = await openWorkspaceFileCommand(createContext(), { path: 'src/app.py', line: 10, endLine: 12 });

  assert.equal(result.ok, true);
  const selection = vscodeMock.__editors[0].selection;
  assert.equal(selection.start.line, 9);
  assert.equal(selection.end.line, 11);
});

test('a file without a line opens at the top without a highlight', async () => {
  const vscodeMock = createVscodeMock({ files: CONTENT });
  const { openWorkspaceFileCommand } = loadWithVscodeMock(modulePath, vscodeMock);

  const result = await openWorkspaceFileCommand(createContext(), { path: 'notes.txt' });

  assert.equal(result.ok, true);
  const editor = vscodeMock.__editors[0];
  assert.equal(editor.selection.start.line, 0);
  assert.equal(editor.decorations.length, 0, "a file opened whole is not marked");
});

test('a line past the end of the file lands on its last line', async () => {
  const vscodeMock = createVscodeMock({ files: CONTENT });
  const { openWorkspaceFileCommand } = loadWithVscodeMock(modulePath, vscodeMock);

  const result = await openWorkspaceFileCommand(createContext(), { path: 'payments.py', line: 5000 });

  assert.equal(result.ok, true);
  assert.equal(vscodeMock.__editors[0].selection.start.line, 99);
});

test('a file the coach named by the tail of its path is found by a workspace search', async () => {
  for (const name of ['src/trainer/payments.py', 'tests/fixtures/payments.py']) {
    fs.mkdirSync(path.dirname(path.join(ROOT, name)), { recursive: true });
    fs.writeFileSync(path.join(ROOT, name), 'print(1)\n');
  }
  const vscodeMock = createVscodeMock({
    files: [`${ROOT}/src/trainer/payments.py`],
    search: { '**/payments.py': [`${ROOT}/src/trainer/payments.py`, `${ROOT}/tests/fixtures/payments.py`] },
  });
  const { openWorkspaceFileCommand } = loadWithVscodeMock(modulePath, vscodeMock);

  const result = await openWorkspaceFileCommand(createContext(), { path: 'trainer/payments.py', line: 3 });

  assert.equal(result.ok, true);
  assert.equal(
    vscodeMock.__editors[0].document.uri.fsPath,
    path.join(ROOT, 'src', 'trainer', 'payments.py'),
  );
});

test('a file that is not in the project is reported and nothing opens', async () => {
  const vscodeMock = createVscodeMock({ files: CONTENT });
  const { openWorkspaceFileCommand } = loadWithVscodeMock(modulePath, vscodeMock);

  const result = await openWorkspaceFileCommand(createContext(), { path: 'missing.py' });
  const zhResult = await openWorkspaceFileCommand(createContext({ language: 'zh-CN' }), { path: 'missing.py' });

  assert.equal(result.ok, false);
  assert.match(result.message, /could not find "missing.py"/i);
  assert.match(zhResult.message, /没有找到「missing.py」/);
  assert.equal(vscodeMock.__editors.length, 0);
});

test('a file that cannot be read as text and a blank path are refused', async () => {
  const vscodeMock = createVscodeMock({ files: CONTENT });
  const { openWorkspaceFileCommand } = loadWithVscodeMock(modulePath, vscodeMock);

  const binary = await openWorkspaceFileCommand(createContext(), { path: 'image.png' });
  const blank = await openWorkspaceFileCommand(createContext(), { path: '   ' });

  assert.equal(binary.ok, false);
  assert.equal(binary.data.reason, 'File seems to be binary');
  assert.equal(blank.ok, false);
  assert.equal(vscodeMock.__editors.length, 0);
});

test('the next jump moves the highlight instead of stacking a second one', async () => {
  const vscodeMock = createVscodeMock({ files: CONTENT });
  const { openWorkspaceFileCommand } = loadWithVscodeMock(modulePath, vscodeMock);
  const context = createContext();

  await openWorkspaceFileCommand(context, { path: 'payments.py', line: 42 });
  const first = vscodeMock.__editors[0];
  await openWorkspaceFileCommand(context, { path: 'src/app.py', line: 5 });

  // The first editor was cleared when the second jump arrived.
  assert.deepEqual(first.decorations.at(-1).ranges, []);
  assert.equal(vscodeMock.__editors[1].decorations.at(-1).ranges.length, 1);
});

// -------------------------------------------------------------- containment

const OUTSIDE = path.join(ROOT, '..', `trainer-open-outside-${process.pid}.txt`);
fs.writeFileSync(OUTSIDE, 'a secret outside the project\n');

test('a file named by its full path opens when it is inside the project', async () => {
  const vscodeMock = createVscodeMock({ files: CONTENT });
  const { openWorkspaceFileCommand } = loadWithVscodeMock(modulePath, vscodeMock);

  const result = await openWorkspaceFileCommand(createContext(), { path: `${ROOT}/src/app.py`, line: 2 });

  assert.equal(result.ok, true);
  assert.equal(vscodeMock.__editors[0].document.uri.fsPath, path.join(ROOT, 'src', 'app.py'));
});

test('an absolute path outside the project is refused, however it is reached', async () => {
  const outsideReal = fs.realpathSync(OUTSIDE);
  const vscodeMock = createVscodeMock({ files: [...CONTENT, outsideReal, '/etc/hosts'] });
  const { openWorkspaceFileCommand } = loadWithVscodeMock(modulePath, vscodeMock);

  const outside = await openWorkspaceFileCommand(createContext(), { path: outsideReal, line: 1 });
  const hosts = await openWorkspaceFileCommand(createContext(), { path: '/etc/hosts' });
  const home = await openWorkspaceFileCommand(createContext(), { path: '~/.ssh/config' });

  assert.equal(outside.ok, false);
  assert.match(outside.message, /outside the current project/);
  assert.equal(hosts.ok, false);
  assert.equal(home.ok, false);
  // Nothing opened at all.
  assert.equal(vscodeMock.__editors.length, 0);
});

test('a path that climbs out of the project with .. is refused; one that lands back inside opens', async () => {
  const climbing = path.relative(ROOT, OUTSIDE).replace(/\\/g, '/');
  const vscodeMock = createVscodeMock({ files: [...CONTENT, fs.realpathSync(OUTSIDE)] });
  const { openWorkspaceFileCommand } = loadWithVscodeMock(modulePath, vscodeMock);
  const context = createContext();

  const escaped = await openWorkspaceFileCommand(context, { path: climbing });
  const parent = await openWorkspaceFileCommand(context, { path: '../../etc/hosts' });
  // The Trainer root can be the parent of the open folder: a `..` that stays
  // inside a root names a project file all the same.
  const backInside = await openWorkspaceFileCommand(context, { path: 'src/../payments.py', line: 1 });

  assert.equal(escaped.ok, false);
  assert.equal(parent.ok, false);
  assert.equal(backInside.ok, true);
  assert.equal(vscodeMock.__editors.length, 1);
  assert.equal(vscodeMock.__editors[0].document.uri.fsPath, path.join(ROOT, 'payments.py'));
});

test('a link inside the project that leads out of it is refused; one that stays in opens', async () => {
  const outLink = path.join(ROOT, 'looks-harmless.txt');
  const inLink = path.join(ROOT, 'alias.py');
  fs.symlinkSync(OUTSIDE, outLink);
  fs.symlinkSync(path.join(ROOT, 'payments.py'), inLink);
  const vscodeMock = createVscodeMock({ files: [...CONTENT, outLink, inLink] });
  const { openWorkspaceFileCommand } = loadWithVscodeMock(modulePath, vscodeMock);

  const refused = await openWorkspaceFileCommand(createContext(), { path: 'looks-harmless.txt' });
  const allowed = await openWorkspaceFileCommand(createContext(), { path: 'alias.py', line: 1 });

  assert.equal(refused.ok, false, 'the link resolves to a file outside the project');
  assert.equal(allowed.ok, true);
  assert.equal(vscodeMock.__editors.length, 1);
  assert.equal(vscodeMock.__editors[0].document.uri.fsPath, inLink);
});

test('on a remote file system a link that cannot be resolved is not trusted', async () => {
  const remote = '/home/me/repo';
  const vscodeMock = createVscodeMock({
    files: [`${remote}/app.py`, `${remote}/alias.py`],
    symlinks: [`${remote}/alias.py`],
    folders: (Uri) => [{ uri: new Uri('vscode-remote', 'ssh-remote%2Bhost', remote) }],
  });
  const { openWorkspaceFileCommand } = loadWithVscodeMock(modulePath, vscodeMock);

  const plain = await openWorkspaceFileCommand(createContext(), { path: 'app.py' });
  const link = await openWorkspaceFileCommand(createContext(), { path: 'alias.py' });
  const outside = await openWorkspaceFileCommand(createContext(), { path: '/home/me/.ssh/config' });

  assert.equal(plain.ok, true);
  assert.equal(vscodeMock.__editors[0].document.uri.scheme, 'vscode-remote');
  assert.equal(link.ok, false);
  assert.equal(outside.ok, false);
  assert.equal(vscodeMock.__editors.length, 1);
});

test('on a remote file system a linked folder on the way to a file is not trusted either', async () => {
  // `docs` is a link to a folder outside the project (an untrusted clone can
  // ship one); the file under it looks like an ordinary file to `stat`.
  const remote = '/home/me/repo';
  const vscodeMock = createVscodeMock({
    files: [`${remote}/app.py`, `${remote}/docs/notes.md`, `${remote}/src/pkg/mod.py`],
    symlinks: [`${remote}/docs`],
    folders: (Uri) => [{ uri: new Uri('vscode-remote', 'ssh-remote%2Bhost', remote) }],
  });
  const { openWorkspaceFileCommand } = loadWithVscodeMock(modulePath, vscodeMock);

  const plain = await openWorkspaceFileCommand(createContext(), { path: 'app.py' });
  const deep = await openWorkspaceFileCommand(createContext(), { path: 'src/pkg/mod.py' });
  const throughLink = await openWorkspaceFileCommand(createContext(), { path: 'docs/notes.md' });

  assert.equal(plain.ok, true);
  assert.equal(deep.ok, true, 'every folder of an ordinary path checks out');
  assert.equal(throughLink.ok, false, 'a folder of the path leads out of the project');
  assert.equal(vscodeMock.__editors.length, 2);
});

test('POSIX canonicalProjectPath does not crash strict Uri.parse and fr-FR copy uses valid spelling', async () => {
  const vscodeMock = createVscodeMock({ files: CONTENT });
  const { openWorkspaceFileCommand, WORKSPACE_FILE_COPY } = loadWithVscodeMock(modulePath, vscodeMock);
  const context = {
    getHostState() {
      return {
        workspace: { workspaceFolder: ROOT },
        bootstrap: {
          memory: {
            workspace: {
              responseLanguage: 'fr-FR',
              trainerWorkspace: { canonicalProjectPath: ROOT },
            },
          },
        },
      };
    },
  };

  const opened = await openWorkspaceFileCommand(context, { path: 'payments.py', line: 2 });
  assert.equal(opened.ok, true);
  assert.equal(vscodeMock.__editors.length, 1);
  assert.match(WORKSPACE_FILE_COPY['fr-FR'].cannotOpen, /comme texte/);
});

