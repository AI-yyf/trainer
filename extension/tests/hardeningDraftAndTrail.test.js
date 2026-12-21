'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const Module = require('node:module');
const path = require('node:path');
const { loadWebviewModule } = require('./helpers/loadWebviewModule');

const webviewRoot = path.resolve(__dirname, '..', 'webview');
const webviewRequire = Module.createRequire(path.join(webviewRoot, 'package.json'));
const { build } = webviewRequire('esbuild');
const storesEntry = path.join(webviewRoot, 'src', 'stores', 'index.ts');

async function loadDomainStores() {
  const { outputFiles } = await build({
    entryPoints: [storesEntry],
    bundle: true,
    platform: 'node',
    format: 'cjs',
    write: false,
    logLevel: 'silent',
    tsconfig: path.join(webviewRoot, 'tsconfig.json'),
    plugins: [
      {
        name: 'vscode-stub',
        setup(pluginBuild) {
          pluginBuild.onResolve({ filter: /lib\/vscode$/ }, () => ({
            path: 'vscode-stub',
            namespace: 'vscode-stub',
          }));
          pluginBuild.onLoad({ filter: /.*/, namespace: 'vscode-stub' }, () => ({
            loader: 'js',
            contents: `
              module.exports = {
                getInjectedBootstrapState: () => undefined,
                getPersistedState: () => undefined,
                inVsCodeWebview: () => true,
                setPersistedState() {},
                adoptHostSyncScope() {},
                postMessage() {},
              };
            `,
          }));
        },
      },
    ],
  });
  const mod = new Module(storesEntry, module);
  mod.filename = storesEntry;
  mod.paths = Module._nodeModulePaths(path.dirname(storesEntry));
  mod._compile(outputFiles[0].text, storesEntry);
  return mod.exports;
}

test('editor-submitted ui/coachPrompt preserves an existing unsent composer draft', async () => {
  const stores = await loadDomainStores();
  stores.hydrateWorkbenchStores();
  const data = stores.composeBootstrapData();
  const sessionKey = `${data.workspaceName}\u0000${data.sessionLabel}`;
  stores.useCoachStore.getState().selectComposerDraftScope(sessionKey);
  stores.useCoachStore.getState().setComposerDraft('my unfinished question about async locks');
  stores.navigateWorkbenchView('resources');

  stores.applyHostMessageToStores({
    type: 'ui/coachPrompt',
    payload: {
      draft: '请讲懂这段代码（`src/app.py:2-3`）',
      source: 'commandPalette',
      submit: true,
    },
  });

  const next = stores.composePersistedLayout();
  assert.equal(next.activeView, 'coach');
  assert.equal(next.learningDrawerOpen, false);
  assert.equal(
    next.composerDraft,
    'my unfinished question about async locks',
    'unsent draft must survive editor selection commands',
  );
});

test('TurnProcessTimeline only treats project_read (not library_read) as a project file jump', () => {
  const timelineSourcePath = path.resolve(
    __dirname,
    '../webview/src/components/coach/TurnProcessTimeline.tsx',
  );
  const source = fs.readFileSync(timelineSourcePath, 'utf8');
  const match = /const FILE_READ_TOOLS = new Set\(\[([^\]]+)\]\);/.exec(source);
  assert.ok(match, 'FILE_READ_TOOLS declaration must exist');
  assert.match(match[1], /"project_read"/);
  assert.doesNotMatch(match[1], /"library_read"/);
});

test('stores/index.ts loads cleanly via loadWebviewModule helper', () => {
  const stores = loadWebviewModule('stores/index.ts', { cache: false });
  assert.equal(typeof stores.hydrateWorkbenchStores, 'function');
  assert.equal(typeof stores.applyHostMessageToStores, 'function');
});
