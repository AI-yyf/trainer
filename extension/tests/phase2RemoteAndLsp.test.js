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

test('Phase 2: languageFeatures wraps VS Code diagnostics, symbols, references, and definitions', async () => {
  const fileUri = makeUri('file:///tmp/demo.py');
  const vscodeMock = {
    Uri: { parse: makeUri, file: (p) => makeUri(pathToFileURL(p).href) },
    Position: class {
      constructor(line, character) {
        this.line = line;
        this.character = character;
      }
    },
    DiagnosticSeverity: { Error: 0, Warning: 1, Information: 2, Hint: 3 },
    SymbolKind: { Function: 11, Class: 4, 11: 'Function', 4: 'Class' },
    languages: {
      getDiagnostics: () => [
        {
          message: 'Undefined symbol foo',
          severity: 0,
          source: 'pyright',
          code: 'reportUndefinedVariable',
          range: { start: { line: 4, character: 2 }, end: { line: 4, character: 5 } },
        },
      ],
    },
    commands: {
      executeCommand: async (cmd) => {
        if (cmd === 'vscode.executeDocumentSymbolProvider') {
          return [
            {
              name: 'Queue',
              kind: 4,
              range: { start: { line: 0, character: 0 }, end: { line: 10, character: 0 } },
              children: [
                {
                  name: 'push',
                  kind: 11,
                  range: { start: { line: 2, character: 4 }, end: { line: 5, character: 0 } },
                  children: [],
                },
              ],
            },
          ];
        }
        if (cmd === 'vscode.executeReferenceProvider') {
          return [{ uri: fileUri, range: { start: { line: 9, character: 4 }, end: { line: 9, character: 8 } } }];
        }
        if (cmd === 'vscode.executeDefinitionProvider') {
          return [{ targetUri: fileUri, targetRange: { start: { line: 2, character: 4 }, end: { line: 2, character: 8 } } }];
        }
        return [];
      },
    },
  };

  const { hostLanguageFeatures } = loadWebviewModule('extension/src/host/languageFeatures.ts', { vscodeMock });
  const diags = hostLanguageFeatures.getDiagnostics(fileUri);
  assert.equal(diags.length, 1);
  assert.equal(diags[0].line, 5);
  assert.equal(diags[0].severity, 'error');

  const symbols = await hostLanguageFeatures.getDocumentSymbols(fileUri);
  assert.equal(symbols.length, 2);
  assert.equal(symbols[0].name, 'Queue');
  assert.equal(symbols[1].name, 'push');
  assert.equal(symbols[1].kind, 'Function');

  const refs = await hostLanguageFeatures.getReferences(fileUri, new vscodeMock.Position(2, 4));
  assert.equal(refs.length, 1);
  assert.equal(refs[0].line, 10);

  const defs = await hostLanguageFeatures.getDefinitions(fileUri, new vscodeMock.Position(9, 4));
  assert.equal(defs.length, 1);
  assert.equal(defs[0].line, 3);
});

test('Phase 2: remote companion encodes #/% in snapshot URIs and matches nested multi-root by longest path', async (t) => {
  const outer = fs.mkdtempSync(path.join(os.tmpdir(), 'trainer-p2-outer-'));
  const inner = path.join(outer, 'packages', 'sub');
  fs.mkdirSync(inner, { recursive: true });
  const specialFile = path.join(inner, 'note#1%20.md');
  fs.writeFileSync(specialFile, '# Special URI\n', 'utf8');
  t.after(() => fs.rmSync(outer, { recursive: true, force: true }));

  const outerUri = makeUri(pathToFileURL(outer).href);
  const innerUri = makeUri(pathToFileURL(inner).href);
  const specialUri = makeUri(pathToFileURL(specialFile).href);

  const handlers = new Map();
  const companion = loadWebviewModule('remote-extension/src/extension.ts', {
    vscodeMock: {
      Uri: { parse: makeUri, file: (p) => makeUri(pathToFileURL(p).href) },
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
        // Deliberately put outer BEFORE inner to verify descending path-length sort
        workspaceFolders: [{ uri: outerUri }, { uri: innerUri }],
        fs: {
          readFile: (u) => fs.promises.readFile(u.fsPath),
          stat: async (u) => {
            const st = await fs.promises.stat(u.fsPath);
            return { type: st.isDirectory() ? 2 : 1, size: st.size, mtime: st.mtimeMs };
          },
        },
        findFiles: async () => [specialUri],
      },
    },
  });
  companion.activate({ subscriptions: [] });
  t.after(() => companion.deactivate());

  const req = (payload) => handlers.get('trainer.remote.request')({ protocol_version: 2, ...payload });
  const envRes = await req({ operation: 'environment', uri: specialUri.toString() });
  assert.equal(envRes.ok, true, envRes.error?.detail);
  assert.equal(envRes.environment.workspace_uri, innerUri.toString());

  const snapRes = await req({ operation: 'snapshot', snapshot_options: { active_uri: specialUri.toString() } });
  assert.equal(snapRes.ok, true, snapRes.error?.detail);
  assert.equal(snapRes.snapshot.files[0].uri.includes('%231%2520'), true);
});
