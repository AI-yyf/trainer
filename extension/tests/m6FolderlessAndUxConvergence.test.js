'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const Module = require('node:module');
const { build, buildSync } = require('../webview/node_modules/esbuild');

const repoRoot = path.resolve(__dirname, '../..');
const webviewRoot = path.resolve(__dirname, '../webview/src');
const runtime = Module.createRequire(path.join(webviewRoot, '../package.json'));
const React = runtime('react');
const { renderToStaticMarkup } = runtime('react-dom/server');

async function loadTs(relativePath) {
  const filename = path.join(repoRoot, relativePath);
  const { outputFiles } = await build({
    entryPoints: [filename],
    bundle: true,
    platform: 'node',
    format: 'cjs',
    write: false,
    external: ['vscode', 'react', 'react-dom', 'react/jsx-runtime'],
    plugins: [
      {
        name: 'stub-svg-url',
        setup(pluginBuild) {
          pluginBuild.onResolve({ filter: /\.svg(\?url)?$/ }, (args) => ({
            path: args.path,
            namespace: 'svg-url-stub',
          }));
          pluginBuild.onLoad({ filter: /.*/, namespace: 'svg-url-stub' }, (args) => ({
            contents: `export default ${JSON.stringify(args.path)};`,
            loader: 'js',
          }));
        },
      },
    ],
  });
  const mod = new Module(filename, module);
  mod.filename = filename;
  mod.paths = Module._nodeModulePaths(path.dirname(filename));
  const originalRequire = mod.require.bind(mod);
  mod.require = (request) => (request === 'vscode' ? {} : originalRequire(request));
  mod._compile(outputFiles[0].text, filename);
  return mod.exports;
}

function withFakeWindow(fn) {
  const prevWindow = globalThis.window;
  const hadWindow = Object.prototype.hasOwnProperty.call(globalThis, 'window');
  globalThis.window = {
    location: { href: 'http://localhost/', search: '', hash: '', origin: 'http://localhost' },
    localStorage: { getItem() { return null; }, setItem() {} },
    addEventListener() {},
    removeEventListener() {},
  };
  try {
    return fn();
  } finally {
    if (!hadWindow) {
      delete globalThis.window;
    } else {
      globalThis.window = prevWindow;
    }
  }
}

test('folderless study:// workspace identities fingerprint cleanly without a filesystem directory', async () => {
  const service = await loadTs('extension/src/core/trainerWorkspaceService.ts');
  assert.equal(service.isStudyWorkspaceIdentity('study://english-reading'), true);
  assert.equal(service.isStudyWorkspaceIdentity('vscode-remote://ssh-remote+box/app'), false);
  assert.equal(service.isStudyWorkspaceIdentity('/tmp/project'), false);
  assert.equal(
    service.normalizeStudyWorkspaceIdentity('  study:///English-Reading/  '),
    'study://english-reading',
  );
  assert.throws(() => service.normalizeStudyWorkspaceIdentity('study://../escape'), /invalid/i);

  const fpA = service.fingerprintTrainerProjectPath('study://english-reading');
  const fpB = service.fingerprintTrainerProjectPath('study://transformer-math');
  assert.equal(fpA.length, 64);
  assert.equal(fpB.length, 64);
  assert.notEqual(fpA, fpB);
});

test('FocusedPractice omits visible 1/5..5/5 stage counters while keeping data-training-phase', async () => {
  const { FocusedPractice } = await loadTs('extension/webview/src/templates/FocusedPractice.tsx');
  for (const phase of ['learn', 'try', 'verify', 'reflect', 'return']) {
    const html = renderToStaticMarkup(
      React.createElement(FocusedPractice, {
        parent: 'Learning',
        title: 'Trace state transition',
        phase,
        phaseLabel: 'Practice',
        children: React.createElement('p', null, 'body'),
      }),
    );
    assert.ok(html.includes(`data-training-phase="${phase}"`));
    assert.ok(!html.includes('/5'));
  }
});

test('LearningDrawer renders concept-level portfolio rows with honest labels', async () => {
  const { LearningDrawer } = await loadTs('extension/webview/src/components/learning/LearningDrawer.tsx');
  const html = withFakeWindow(() =>
    renderToStaticMarkup(
      React.createElement(LearningDrawer, {
        language: 'zh-CN',
        section: 'progress',
        progress: {
          rows: [
            { label: '理解', state: '已辅助', stateKey: 'assisted', level: 1, evidenceCount: 1 },
          ],
          concepts: [
            { concept: 'Attention Scaling', status: 'independent_verified' },
            { concept: 'Loss Function', status: 'guided' },
            { concept: 'LayerNorm', status: 'learning' },
          ],
          evidenceCount: 1,
        },
      }),
    ),
  );
  assert.ok(html.includes('data-learning-drawer-concepts="true"'));
  assert.ok(html.includes('Attention Scaling'));
  assert.ok(html.includes('独立验证'));
  assert.ok(html.includes('引导完成'));
  assert.ok(html.includes('学习中'));
});

test('AdvancedSettingsSection collapses Internal identifiers by default and coachFirst copy matches locales', async () => {
  const { AdvancedSettingsSection } = await loadTs(
    'extension/webview/src/components/settings/sections/AdvancedSettingsSection.tsx',
  );
  const zhText = await loadTs('extension/webview/src/lib/i18n/locales/zh-CN.ts');
  const enText = await loadTs('extension/webview/src/lib/i18n/locales/en-US.ts');
  const inlineText = fs.readFileSync(
    path.join(webviewRoot, 'lib/i18n/segments/settingsInlineText.ts'),
    'utf8',
  );
  assert.equal(zhText.zhCN.coachFirst, '引导');
  assert.equal(enText.enUS.coachFirst, 'Guided');
  assert.ok(!inlineText.includes('教练优先'));
  assert.ok(!inlineText.includes('Coach-first'));

  const html = withFakeWindow(() => {
    const filename = path.join(webviewRoot, 'advanced-settings-test.tsx');
    const { outputFiles } = buildSync({
      stdin: {
        resolveDir: webviewRoot,
        contents:
          'export { AdvancedSettingsSection } from "./components/settings/sections/AdvancedSettingsSection";',
        loader: 'tsx',
      },
      bundle: true,
      platform: 'node',
      format: 'cjs',
      write: false,
      external: ['react', 'react-dom', 'react/jsx-runtime'],
    });
    const mod = new Module(filename, module);
    mod.filename = filename;
    mod.paths = Module._nodeModulePaths(webviewRoot);
    mod._compile(outputFiles[0].text, filename);
    const Section = mod.exports.AdvancedSettingsSection || AdvancedSettingsSection;
    return renderToStaticMarkup(
      React.createElement(Section, {
        controller: {
          workspaceId: 'context-1234',
          provider: { profileId: 'prof-99' },
          language: 'en-US',
          followCurrentFile: true,
          contextDetail: 'balanced',
          onFollowCurrentFileChange() {},
          onContextDetailChange() {},
          copy: {
            followCurrentFile: 'Follow active file',
            contextDetail: 'Context detail',
            focused: 'Focused',
            balancedContext: 'Standard',
            fullContext: 'Expanded',
          },
          settingsGlobalCopy: {
            settingsAdvancedContext: 'Advanced',
          },
          advancedContextPinned: false,
          setAdvancedContextPinned() {},
          usageInsightsPinned: false,
          usageInsights: null,
          usageInsightsError: '',
          usageInsightsLoading: false,
          usageWindowDays: 7,
          loadUsageInsights() {},
          handleUsageInsightsToggle() {},
          handleUsageWindowChange() {},
          answerStyle: null,
          tuneAdvancedContextKnob() {},
          contextRows: [],
          attachedContextSummaryText: '',
          contextBehaviorSummary: '',
        },
      }),
    );
  });
  assert.ok(html.includes('Internal identifiers'));
  assert.ok(html.includes('aria-expanded="false"'));
});

test('studyProjectAdmission builds deterministic study:// URIs and calls /workspace/study/adopt', async () => {
  const mod = await loadTs('extension/src/commands/studyProjectAdmission.ts');
  assert.equal(mod.buildStudyProjectUri('Transformer Math'), 'study://transformer-math');
  assert.equal(mod.buildStudyProjectUri('  study:///English-Reading/ '), 'study://english-reading');
  const zhUri = mod.buildStudyProjectUri('微积分推导');
  assert.match(zhUri, /^study:\/\/topic-[0-9a-f]{12}$/);
  assert.equal(mod.buildStudyProjectUri('微积分推导'), zhUri);

  const calls = [];
  const fakeContext = {
    getHostState: () => ({ workspace: { displayLanguage: 'en-US' } }),
  };
  const identity = await mod.provisionStudyProject(
    fakeContext,
    'study://transformer-math',
    { rootId: 'root-1', canonicalRootPath: '/tmp/trainer-root' },
    async (requestPath, body) => {
      calls.push({ requestPath, body });
      return {
        project_identity: {
          projectId: 'proj-study-1',
          contextId: 'ctx-study-1',
          canonicalProjectPath: 'study://transformer-math',
        },
        project_provisioning: { agent_session_id: 'session-study-1' },
      };
    },
    { projectName: 'Transformer Math', subjectFamily: 'math_theory', responseLanguage: 'en-US' },
  );

  assert.equal(calls.length, 1);
  assert.equal(calls[0].requestPath, '/workspace/study/adopt');
  assert.equal(calls[0].body.project_path, 'study://transformer-math');
  assert.equal(calls[0].body.project_name, 'Transformer Math');
  assert.equal(calls[0].body.subject_family, 'math_theory');
  assert.equal(calls[0].body.root_id, 'root-1');
  assert.equal(identity.contextId, 'ctx-study-1');
  assert.equal(identity.agentSessionId, 'session-study-1');
});

test('createStudyProject command is registered and adopts a folderless study:// workspace', async () => {
  const pkg = JSON.parse(
    fs.readFileSync(path.join(repoRoot, 'extension', 'package.json'), 'utf8'),
  );
  assert.ok(
    pkg.contributes.commands.some((c) => c.command === 'trainer.workspace.createStudyProject'),
    'package.json must contribute trainer.workspace.createStudyProject',
  );
  const { COMMAND_IDS } = await loadTs('extension/src/core/constants.ts');
  assert.equal(COMMAND_IDS.createStudyProject, 'trainer.workspace.createStudyProject');

  const os = require('node:os');
  const commandsMod = await loadTs('extension/src/commands/workspaceAdmissionCommands.ts');
  const wsServiceMod = await loadTs('extension/src/core/trainerWorkspaceService.ts');
  const { createDefaultBootstrapData } = await loadTs('extension/src/core/workbenchData.ts');
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'trainer-study-cmd-test-'));
  const stateMap = new Map();
  const fakeExtCtx = {
    globalState: {
      get: (key) => stateMap.get(key),
      update: async (key, val) => {
        if (val === undefined) stateMap.delete(key);
        else stateMap.set(key, val);
      },
    },
    globalStorageUri: { fsPath: path.join(tempRoot, 'globalStorage') },
  };
  const realTrainerWorkspace = new wsServiceMod.TrainerWorkspaceService(fakeExtCtx);
  await realTrainerWorkspace.selectRoot(tempRoot);
  await realTrainerWorkspace.setRootIdentity('root-study', tempRoot);

  try {
    const posted = [];
    let sessionId;
    let bootstrap = createDefaultBootstrapData(
      { trusted: true, displayLanguage: 'zh-CN', remoteName: '' },
      undefined,
      { lifecycle: 'ready', host: '127.0.0.1', port: 8765, canStart: true },
    );
    const fakeContext = {
      trustGuard: {
        ensureTrusted: async () => true,
        setPreferredWorkspaceProject() {},
      },
      outputChannel: { appendLine() {} },
      extensionContext: fakeExtCtx,
      workbench: {
        syncState: async () => {},
      },
      sidecarManager: {
        ensureRunning: async () => ({ lifecycle: 'ready', host: '127.0.0.1', port: 8765, canStart: true }),
        getStatus: () => ({ lifecycle: 'ready', host: '127.0.0.1', port: 8765, canStart: true }),
        getLastError: () => undefined,
        hasPendingManagedDataScopeRestart: () => false,
        getManagedDataFolderSnapshot: () => ({
          configuredPath: path.join(tempRoot, '.trainer', 'runtime'),
          effectivePath: path.join(tempRoot, '.trainer', 'runtime'),
          defaultPath: path.join(tempRoot, 'default-data'),
          source: 'custom',
          status: 'ready',
        }),
        stop: async () => {},
        restart: async () => ({ lifecycle: 'ready', host: '127.0.0.1', port: 8765, canStart: true }),
      },
      sidecarClient: {
        setTrainerAdmissionMode() {},
        postJson: async (_port, requestPath, body) => {
          posted.push({ requestPath, body });
          if (requestPath === '/workspace/classify') {
            return { root_identity: { rootId: 'root-study', rootPath: tempRoot } };
          }
          if (requestPath === '/workspace/study/adopt') {
            return {
              project_identity: {
                rootId: 'root-study',
                projectId: 'proj-study-2',
                contextId: 'ctx-study-2',
                canonicalRootPath: tempRoot,
                canonicalProjectPath: body.project_path,
              },
              project_provisioning: { agent_session_id: 'session-study-2' },
            };
          }
          return {};
        },
        getJson: async () => ({}),
      },
      trainerWorkspace: realTrainerWorkspace,
      providerStore: {
        getConfig: () => undefined,
        getActiveConfig: () => undefined,
        getLastTestResult: () => undefined,
        setActiveWorkspaceId() {},
      },
      getApiKey: async () => undefined,
      getHostState: () => ({
        workspace: { trusted: true, displayLanguage: 'zh-CN', remoteName: '' },
        bootstrap,
      }),
      getSessionId: () => sessionId,
      setSessionId: async (nextSessionId) => {
        sessionId = nextSessionId;
      },
      setRuntimeSessionId: async () => {},
      patchWorkbenchData: async (patch) => {
        bootstrap = { ...bootstrap, ...patch };
      },
      syncWorkbench: async () => bootstrap,
      recordBootstrap: () => {},
      getHostBootstrap: () => bootstrap,
      updateStatus: () => {},
    };

    const res = await commandsMod.createStudyProjectCommand(fakeContext, {
      topic: 'Linear Algebra',
      subjectFamily: 'math_theory',
      responseLanguage: 'en-US',
    });
    assert.equal(res.ok, true);
    assert.ok(
      posted.some(
        (call) =>
          call.requestPath === '/workspace/study/adopt' &&
          call.body.project_path === 'study://linear-algebra' &&
          call.body.subject_family === 'math_theory',
      ),
    );
    const persisted = await realTrainerWorkspace.getProjectState('study://linear-algebra');
    assert.equal(persisted?.adoptionMode, 'managed');
    assert.equal(persisted?.contextId, 'ctx-study-2');
  } finally {
    fs.rmSync(tempRoot, { recursive: true, force: true });
  }
});
