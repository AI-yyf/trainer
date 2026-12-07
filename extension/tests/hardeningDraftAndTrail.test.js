'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const Module = require('node:module');
const path = require('node:path');
const typescript = require('typescript');

const stateSourcePath = path.resolve(
  __dirname,
  '..',
  'webview',
  'src',
  'app',
  'useWorkbenchState.ts',
);
const bubbleSourcePath = path.resolve(
  __dirname,
  '..',
  'webview',
  'src',
  'components',
  'coach',
  'CoachMessageBubble.tsx',
);
const neutralBootstrapSourcePath = path.resolve(
  __dirname,
  '..',
  'webview',
  'src',
  'lib',
  'neutralBootstrap.ts',
);

function compileTypeScript(sourcePath) {
  return typescript.transpileModule(fs.readFileSync(sourcePath, 'utf8'), {
    compilerOptions: {
      module: typescript.ModuleKind.CommonJS,
      target: typescript.ScriptTarget.ES2022,
      esModuleInterop: true,
    },
    fileName: sourcePath,
  }).outputText;
}

function createZustandShim() {
  return {
    create(initializer) {
      let state;
      const store = () => state;
      store.getState = () => state;
      const set = (nextState) => {
        const patch = typeof nextState === 'function' ? nextState(state) : nextState;
        state = { ...state, ...patch };
      };
      state = initializer(set, () => state, {
        getState: () => state,
        setState: set,
      });
      return store;
    },
  };
}

function createProtocolShim() {
  const emptyStreamingState = () => ({
    isStreaming: false,
    streamedContent: '',
    streamMessageId: undefined,
    streamError: undefined,
    agentActivity: [],
  });
  return {
    createEmptyTrainerStreamingState: emptyStreamingState,
    normalizeTrainerStreamingState(value) {
      return { ...emptyStreamingState(), ...(value ?? {}) };
    },
    deriveTrainerStreamingOperationMessage() {
      return undefined;
    },
    upsertTrainerToolActivity(items) {
      return [...(items ?? [])];
    },
  };
}

function loadWorkbenchState() {
  const originalLoad = Module._load;
  const previousTsLoader = Module._extensions['.ts'];
  const target = new Module(stateSourcePath, module);
  target.filename = stateSourcePath;
  target.paths = Module._nodeModulePaths(path.dirname(stateSourcePath));

  delete require.cache[neutralBootstrapSourcePath];
  Module._extensions['.ts'] = (loadedModule, filename) => {
    loadedModule._compile(compileTypeScript(filename), filename);
  };

  Module._load = function loadWithStateMocks(request, parent, isMain) {
    if (parent?.filename === stateSourcePath) {
      if (request === 'zustand') return createZustandShim();
      if (request === '../../../../shared/src/protocol') return createProtocolShim();
      if (request === '../lib/vscode') {
        return {
          getInjectedBootstrapState: () => undefined,
          getPersistedState: () => undefined,
          inVsCodeWebview: () => true,
          setPersistedState() {},
          adoptHostSyncScope() {},
          postMessage() {},
        };
      }
      if (request === '../lib/types') {
        return {
          normalizeLearningSection: (view) =>
            view === 'plan' ? 'goal' : view === 'training' || view === 'practice' ? 'practice' : view === 'progress' ? 'progress' : null,
          normalizeSidebarView: (view) =>
            view === 'resources' || view === 'settings' ? view : 'coach',
          normalizeTeachingStyle: (style) => style ?? 'auto',
        };
      }
    }
    return originalLoad.call(this, request, parent, isMain);
  };

  try {
    target._compile(compileTypeScript(stateSourcePath), stateSourcePath);
    return target.exports.useWorkbenchState;
  } finally {
    Module._load = originalLoad;
    if (previousTsLoader === undefined) {
      delete Module._extensions['.ts'];
    } else {
      Module._extensions['.ts'] = previousTsLoader;
    }
    delete require.cache[neutralBootstrapSourcePath];
  }
}

test('editor-submitted ui/coachPrompt preserves an existing unsent composer draft', () => {
  const store = loadWorkbenchState();
  const state = store.getState();
  const sessionKey = `${state.data.workspaceName}\u0000${state.data.sessionLabel}`;
  state.selectComposerDraftScope(sessionKey);
  state.setComposerDraft('my unfinished question about async locks');
  state.setActiveView('resources');

  state.applyHostMessage({
    type: 'ui/coachPrompt',
    payload: {
      draft: '请讲懂这段代码（`src/app.py:2-3`）',
      source: 'commandPalette',
      submit: true,
    },
  });

  const next = store.getState();
  assert.equal(next.layout.activeView, 'coach');
  assert.equal(next.layout.learningDrawerOpen, false);
  assert.equal(
    next.layout.composerDraft,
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
