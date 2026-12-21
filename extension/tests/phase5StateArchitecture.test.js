'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const Module = require('node:module');
const path = require('node:path');

const repoRoot = path.resolve(__dirname, '..', '..');
const webviewRoot = path.join(repoRoot, 'extension', 'webview');
const webviewSrcRoot = path.join(webviewRoot, 'src');
const webviewRequire = Module.createRequire(path.join(webviewRoot, 'package.json'));
const { build } = webviewRequire('esbuild');
const React = webviewRequire('react');
const { renderToStaticMarkup } = webviewRequire('react-dom/server');

async function bundleWithSpyVscode(entryPath, vscodeMock) {
  const filename = path.resolve(webviewSrcRoot, entryPath);
  const { outputFiles } = await build({
    entryPoints: [filename],
    bundle: true,
    platform: 'node',
    format: 'cjs',
    write: false,
    logLevel: 'silent',
    tsconfig: path.join(webviewRoot, 'tsconfig.json'),
    external: ['react', 'react-dom', 'react/jsx-runtime'],
    plugins: [
      {
        name: 'vscode-spy',
        setup(pluginBuild) {
          pluginBuild.onResolve({ filter: /lib\/vscode$/ }, () => ({
            path: 'vscode-spy',
            namespace: 'vscode-spy',
          }));
          pluginBuild.onLoad({ filter: /.*/, namespace: 'vscode-spy' }, () => ({
            loader: 'js',
            contents: 'module.exports = globalThis.__TRAINER_VSCODE_SPY__;',
          }));
        },
      },
    ],
  });
  const previousSpy = globalThis.__TRAINER_VSCODE_SPY__;
  globalThis.__TRAINER_VSCODE_SPY__ = vscodeMock;
  try {
    const mod = new Module(filename, module);
    mod.filename = filename;
    mod.paths = Module._nodeModulePaths(path.dirname(filename));
    mod._compile(outputFiles[0].text, filename);
    return mod.exports;
  } finally {
    if (previousSpy === undefined) delete globalThis.__TRAINER_VSCODE_SPY__;
    else globalThis.__TRAINER_VSCODE_SPY__ = previousSpy;
  }
}

function makeVscodeSpy() {
  const calls = { getPersisted: 0, setPersisted: 0, getInjected: 0, postMessage: 0, errors: [] };
  const api = {
    getInjectedBootstrapState: () => { calls.getInjected += 1; return undefined; },
    getPersistedState: () => { calls.getPersisted += 1; return undefined; },
    setPersistedState: () => { calls.setPersisted += 1; },
    inVsCodeWebview: () => true,
    adoptHostSyncScope: () => {},
    postMessage: () => { calls.postMessage += 1; },
    reportWebviewError: (payload) => { calls.errors.push(payload); },
  };
  return { api, calls };
}

test('importing all 5 domain stores performs zero persistence or localStorage side effects', async () => {
  const prevStorage = globalThis.localStorage;
  let storageReads = 0;
  let storageWrites = 0;
  globalThis.localStorage = {
    getItem() { storageReads += 1; return null; },
    setItem() { storageWrites += 1; },
    removeItem() {},
  };
  const { api, calls } = makeVscodeSpy();
  try {
    const stores = await bundleWithSpyVscode('stores/index.ts', api);
    assert.equal(calls.getPersisted, 0, 'must not read persisted state at import time');
    assert.equal(calls.setPersisted, 0, 'must not write persisted state at import time');
    assert.equal(calls.getInjected, 0, 'must not read injected bootstrap at import time');
    assert.equal(storageReads, 0, 'must not read localStorage at import time');
    assert.equal(storageWrites, 0, 'must not write localStorage at import time');

    stores.hydrateWorkbenchStores();
    assert.equal(calls.getPersisted, 1, 'explicit hydrateWorkbenchStores reads persisted layout once');
    assert.equal(calls.getInjected, 1, 'explicit hydrateWorkbenchStores reads injected bootstrap once');
  } finally {
    if (prevStorage === undefined) delete globalThis.localStorage;
    else globalThis.localStorage = prevStorage;
  }
});

test('streaming chunks on coachStore fire zero notifications on workspace, training, library, and settings stores', async () => {
  const { api } = makeVscodeSpy();
  const stores = await bundleWithSpyVscode('stores/index.ts', api);
  stores.resetAllWorkbenchStores();

  const counts = { workspace: 0, training: 0, library: 0, settings: 0, coach: 0 };
  const unsubs = [
    stores.useWorkspaceStore.subscribe(() => { counts.workspace += 1; }),
    stores.useTrainingStore.subscribe(() => { counts.training += 1; }),
    stores.useLibraryStore.subscribe(() => { counts.library += 1; }),
    stores.useSettingsStore.subscribe(() => { counts.settings += 1; }),
    stores.useCoachStore.subscribe(() => { counts.coach += 1; }),
  ];
  try {
    stores.useCoachStore.getState().startStream('m-iso');
    stores.useCoachStore.getState().appendChunk('hello ');
    stores.applyHostMessageToStores({
      type: 'stream/delta',
      payload: { messageId: 'm-iso', delta: 'world' },
    });
    assert.ok(counts.coach >= 2, 'coachStore must notify its subscribers during streaming');
    assert.equal(counts.workspace, 0, 'workspaceStore must stay silent during stream chunks');
    assert.equal(counts.training, 0, 'trainingStore must stay silent during stream chunks');
    assert.equal(counts.library, 0, 'libraryStore must stay silent during stream chunks');
    assert.equal(counts.settings, 0, 'settingsStore must stay silent during stream chunks');
  } finally {
    for (const unsub of unsubs) unsub();
  }
});

test('rememberSurfaceScrollPosition notifies zero stores while persisting scroll offset', async () => {
  const { api, calls } = makeVscodeSpy();
  const stores = await bundleWithSpyVscode('stores/index.ts', api);
  stores.resetAllWorkbenchStores();

  let notifications = 0;
  const unsubs = [
    stores.useWorkspaceStore.subscribe(() => { notifications += 1; }),
    stores.useCoachStore.subscribe(() => { notifications += 1; }),
    stores.useTrainingStore.subscribe(() => { notifications += 1; }),
    stores.useLibraryStore.subscribe(() => { notifications += 1; }),
    stores.useSettingsStore.subscribe(() => { notifications += 1; }),
  ];
  try {
    stores.rememberSurfaceScrollPosition('coach:session-1', 250);
    assert.equal(notifications, 0, 'scroll persistence must not notify any store');
    assert.equal(stores.getPersistedSurfaceScrollPositions()['coach:session-1'], 250);
    assert.equal(calls.setPersisted, 1, 'scroll persistence writes via host persistence API');
  } finally {
    for (const unsub of unsubs) unsub();
  }
});

test('ErrorBoundary catches render errors, reports telemetry, renders localized fallback, and resets on retry', async () => {
  const { api, calls } = makeVscodeSpy();
  const { ErrorBoundary, ErrorBoundaryInner } = await bundleWithSpyVscode('components/common/ErrorBoundary.tsx', api);
  const { ERROR_BOUNDARY_COPY } = await bundleWithSpyVscode('lib/i18n/segments/errorBoundaryCopy.ts', api);

  const htmlNormal = renderToStaticMarkup(
    React.createElement(ErrorBoundary, { surfaceName: 'coach' }, React.createElement('span', null, 'ok')),
  );
  assert.equal(htmlNormal, '<span>ok</span>');

  const copy = ERROR_BOUNDARY_COPY['en-US'];
  const instance = new ErrorBoundaryInner({
    surfaceName: 'resources',
    heading: copy.heading,
    message: copy.message,
    retryLabel: copy.retry,
    children: React.createElement('span', null, 'recovered'),
  });
  const boom = new Error('boom-surface');
  instance.state = ErrorBoundaryInner.getDerivedStateFromError(boom);
  instance.componentDidCatch(boom);

  assert.equal(calls.errors.length, 1);
  assert.equal(calls.errors[0].source, 'surface-boundary:resources');
  assert.equal(calls.errors[0].message, 'boom-surface');

  const fallbackHtml = renderToStaticMarkup(instance.render());
  assert.match(fallbackHtml, /role="alert"/);
  assert.match(fallbackHtml, /data-error-boundary="resources"/);
  assert.ok(fallbackHtml.includes(ERROR_BOUNDARY_COPY['en-US'].retry));

  // Verify retry clears error state cleanly and renders children again.
  let nextState;
  instance.setState = (patch) => { nextState = patch; };
  const retryButton = instance.render().props.children[2];
  retryButton.props.onClick();
  assert.deepEqual(nextState, { error: undefined });
  instance.state = nextState;
  assert.equal(renderToStaticMarkup(instance.render()), '<span>recovered</span>');
});

test('webview app has zero Object.assign(ctx,) pipelines and zero legacy store references', () => {
  const walk = (dir, out = []) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full, out);
      else if (/\.(ts|tsx)$/.test(entry.name)) out.push(full);
    }
    return out;
  };
  for (const file of walk(path.join(webviewSrcRoot, 'app'))) {
    const codeOnly = fs
      .readFileSync(file, 'utf8')
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .replace(/^\s*\/\/.*$/gm, '');
    assert.equal(/Object\.assign\(\s*ctx\s*,/.test(codeOnly), false, `Found Object.assign(ctx,) in ${file}`);
  }
  for (const file of walk(webviewSrcRoot)) {
    const src = fs.readFileSync(file, 'utf8');
    assert.equal(/\b(useWorkbenchState|useCoachUiStore|useAppRuntimeHooks|WorkbenchCtxAfter)\b/.test(src), false,
      `Found legacy symbol reference in ${file}`);
  }
});
