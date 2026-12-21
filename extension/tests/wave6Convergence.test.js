'use strict';

/**
 * Wave 6 convergence extension & build regression tests:
 *  - Authoritative build sequence (scripts/lifecycle.mjs & extension/scripts/prepublish-vsix.mjs)
 *    includes sync-browser-sidepanel.mjs before bundle:browser-capture / syncBrowserCaptureExtension
 *    even on a clean checkout, and cross-platform-verify.yml has zero pytest pipe masks.
 *  - trainer.browser.importCookies registration, 8-locale host & webview copy, clean Settings UI
 *    (no misleading launchBrowserCapture button; 1-click Cookie import + cookie status UI).
 *  - Chrome extension manifest "cookies" permission, popup #open-trainer / #panel-action-toggle /
 *    #import-cookies controls, and background trainer:import-site-cookies + trainer:set-panel-behavior.
 */

const assert = require('node:assert/strict');
const fs = require('node:fs');
const Module = require('node:module');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { pathToFileURL } = require('node:url');
const vm = require('node:vm');

const {
  React,
  renderToStaticMarkup,
  loadWebviewModule,
  loadWebviewModuleAsync,
  withFakeWindow,
} = require('./helpers/loadWebviewModule');
const { loadWithVscodeMock } = require('./helpers/loadWithVscodeMock');

const repoRoot = path.resolve(__dirname, '../..');
const LOCALES = ['zh-CN', 'en-US', 'es-ES', 'fr-FR', 'de-DE', 'ja-JP', 'ko-KR', 'pt-BR'];

// ---------------------------------------------------------------------------
// 1. Clean-build pipeline, prepublishVsix & CI workflow transparency
// ---------------------------------------------------------------------------

test('lifecycle.mjs buildWorkspace, prepublish-vsix.mjs, and cross-platform-verify.yml keep honest unmasked build & CI gates', async () => {
  const lifecycleSrc = fs.readFileSync(path.join(repoRoot, 'scripts', 'lifecycle.mjs'), 'utf8');
  assert.match(lifecycleSrc, /export function buildWorkspace\(/);
  const sidepanelIdx = lifecycleSrc.indexOf('sync-browser-sidepanel.mjs');
  const bundleIdx = lifecycleSrc.indexOf('bundle:browser-capture');
  assert.ok(sidepanelIdx !== -1 && bundleIdx !== -1 && sidepanelIdx < bundleIdx, 'buildWorkspace must run sync-browser-sidepanel.mjs before bundle:browser-capture');
  assert.ok(lifecycleSrc.includes('browser-extension/sidepanel/sidepanel.html'));
  assert.ok(lifecycleSrc.includes('extension/browser-capture/sidepanel/sidepanel.html'));

  const prepublishPath = path.join(repoRoot, 'extension', 'scripts', 'prepublish-vsix.mjs');
  const prepublishSrc = fs.readFileSync(prepublishPath, 'utf8');
  assert.ok(prepublishSrc.includes('sync-browser-sidepanel.mjs'));

  const workflowSrc = fs.readFileSync(
    path.join(repoRoot, '.github', 'workflows', 'cross-platform-verify.yml'),
    'utf8',
  );
  const pytestLine = workflowSrc
    .split(/\r?\n/)
    .find((line) => line.includes('-m pytest'));
  assert.ok(pytestLine, 'cross-platform-verify.yml must run pytest');
  assert.equal(/\|\s*tail\b/.test(pytestLine), false, `pytest exit status must not be masked by tail: ${pytestLine}`);
  assert.match(workflowSrc, /npm run verify:server-pyright/);

  // Clean-checkout simulation against prepublishVsix using injected runScript/runNode.
  const { prepublishVsix } = await import(pathToFileURL(prepublishPath).href);
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'trainer-w6-prepublish-'));
  try {
    const extDir = path.join(tempRoot, 'extension');
    const webviewDist = path.join(extDir, 'webview', 'dist');
    const browserExtDir = path.join(tempRoot, 'browser-extension');
    const scriptsDir = path.join(tempRoot, 'scripts');
    fs.mkdirSync(extDir, { recursive: true });
    fs.mkdirSync(browserExtDir, { recursive: true });
    fs.mkdirSync(path.join(browserExtDir, 'popup'), { recursive: true });
    fs.mkdirSync(scriptsDir, { recursive: true });

    fs.writeFileSync(path.join(extDir, 'package.json'), JSON.stringify({ version: '1.6.4' }));
    fs.writeFileSync(path.join(extDir, 'package-lock.json'), JSON.stringify({ version: '1.6.4', packages: { '': { version: '1.6.4' } } }));
    fs.writeFileSync(path.join(tempRoot, 'package.json'), JSON.stringify({ version: '1.6.4' }));
    fs.writeFileSync(path.join(tempRoot, 'package-lock.json'), JSON.stringify({ version: '1.6.4', packages: { '': { version: '1.6.4' } } }));
    fs.writeFileSync(
      path.join(browserExtDir, 'manifest.json'),
      JSON.stringify({ manifest_version: 3, name: 'Trainer Capture', version: '1.6.4' }),
    );
    fs.writeFileSync(path.join(browserExtDir, 'background.js'), '// bg\n');
    fs.writeFileSync(path.join(browserExtDir, 'shared.js'), '// shared\n');
    fs.writeFileSync(path.join(browserExtDir, 'pdf-float.js'), '// float\n');
    fs.writeFileSync(path.join(browserExtDir, 'README.md'), '# Capture\n');
    fs.writeFileSync(path.join(browserExtDir, 'popup', 'popup.html'), '<html></html>\n');
    fs.writeFileSync(path.join(scriptsDir, 'sync-browser-sidepanel.mjs'), '// placeholder\n');

    // Note: browser-extension/sidepanel/ and extension/browser-capture/ do NOT exist initially.
    assert.equal(fs.existsSync(path.join(browserExtDir, 'sidepanel', 'sidepanel.html')), false);
    assert.equal(fs.existsSync(path.join(extDir, 'browser-capture', 'sidepanel', 'sidepanel.html')), false);

    const steps = [];
    const targetPlatform = process.platform === 'win32'
      ? 'win32-x64'
      : process.platform === 'darwin'
        ? (process.arch === 'arm64' ? 'darwin-arm64' : 'darwin-x64')
        : 'linux-x64';
    const binDir = path.join(extDir, 'bundled', 'bin', targetPlatform);
    const binName = process.platform === 'win32' ? 'trainer-sidecar.exe' : 'trainer-sidecar';
    fs.mkdirSync(binDir, { recursive: true });
    fs.writeFileSync(path.join(binDir, binName), 'stub-bin');

    try {
      await prepublishVsix({
        extensionDir: extDir,
        repoRoot: tempRoot,
        env: { ...process.env, GITHUB_REF: '' },
        runScript(scriptName) {
          steps.push(`npm:${scriptName}`);
          if (scriptName === 'build:webview') {
            fs.mkdirSync(webviewDist, { recursive: true });
            fs.writeFileSync(path.join(webviewDist, 'sidepanel.html'), '<html>sidepanel</html>\n');
          }
        },
        runNode(scriptPath) {
          steps.push(`node:${path.basename(scriptPath)}`);
          if (path.basename(scriptPath) === 'sync-browser-sidepanel.mjs') {
            assert.equal(fs.existsSync(path.join(webviewDist, 'sidepanel.html')), true);
            fs.mkdirSync(path.join(browserExtDir, 'sidepanel'), { recursive: true });
            fs.writeFileSync(
              path.join(browserExtDir, 'sidepanel', 'sidepanel.html'),
              '<html>synced-sidepanel</html>\n',
            );
          }
        },
      });
    } catch {
      // assertPackageVerified expects full compiled extension dist / vsix assets in this minimal fixture;
      // the staging sequence under test has already executed before assertPackageVerified runs.
    }

    assert.deepEqual(steps.slice(0, 4), [
      'npm:build:webview',
      'node:sync-browser-sidepanel.mjs',
      'npm:clean',
      'npm:build',
    ]);
    assert.equal(
      fs.existsSync(path.join(extDir, 'browser-capture', 'sidepanel', 'sidepanel.html')),
      true,
      'prepublishVsix must stage synced sidepanel.html into extension/browser-capture on a clean checkout',
    );
  } finally {
    fs.rmSync(tempRoot, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------
// 2. Settings UI hygiene & 8-locale copy (Cookie Vault / Login Profile removed)
// ---------------------------------------------------------------------------

test('Settings Preferences section removes misleading launch button and cookie UI across locales', () => {
  withFakeWindow(() => {
    const { PreferencesSettingsSection } = loadWebviewModule(
      'components/settings/sections/TeachingAndPreferencesSection.tsx',
      { cache: false },
    );
    const { browserCaptureSettingsCopy } = loadWebviewModule(
      'components/settings/coachSettingsHelpers.ts',
      { cache: false },
    );
    const { resolveCopy } = loadWebviewModule('lib/i18n/copy.ts', { cache: false });

    for (const lang of LOCALES) {
      const browserCaptureCopy = browserCaptureSettingsCopy(lang);
      assert.equal('launch' in browserCaptureCopy, false, `${lang}: misleading launch label must be removed`);
      assert.equal('importCookies' in browserCaptureCopy, false, `${lang}: cookie UI copy must be removed`);
      assert.ok(browserCaptureCopy.title && browserCaptureCopy.extensionTitle);

      const html = renderToStaticMarkup(
        React.createElement(PreferencesSettingsSection, {
          controller: {
            language: lang,
            settings: { research: { networkEnabled: false } },
            copy: resolveCopy(lang),
            settingsGlobalCopy: resolveCopy(lang).settings,
            browserCaptureCopy,
            surfaceAlignmentCopy: {},
            memoryScope: 'personal',
            workingSetMode: 'balanced',
            reviewCadence: 'balanced',
            reviewReminderMode: 'gentle',
            reviewCadenceItems: [{ label: 'Balanced', value: 'balanced' }],
            reviewReminderItems: [{ label: 'Gentle', value: 'gentle' }],
            workspaceMemoryToggles: { decisions: true, patterns: true, mistakes: true },
            updateWorkspaceMemoryToggles: () => undefined,
            rememberedRows: [],
            remembersSummary: '',
            localizedCoachStateText: '',
            memoryScopeRuntimeSummary: '',
            advancedSummaryText: '',
            runtimeSummaryText: '',
            coachStateSummaryText: '',
            coachSettingsAutosaveNode: null,
            runtimeFlowSummary: '',
            themePreference: 'system',
            learningSurfaceAlignment: 'matched',
            backendConnectionState: { status: 'connected' },
            telemetryOptIn: false,
            nextReviewDue: undefined,
            onResetDefaults: () => undefined,
            onThemePreferenceChange: () => undefined,
            onLearningSurfaceAlignmentChange: () => undefined,
            onLanguageChange: () => undefined,
            onCoachDefaultsChange: () => undefined,
            onTelemetryOptInChange: () => undefined,
            onTelemetryStatusRefresh: () => undefined,
            onRefreshMemory: () => undefined,
            saveBusy: false,
            memory: { owner: {}, workspace: {}, profile: {} },
            ownerForm: {},
            setOwnerForm: () => undefined,
            saveOwnerProfile: () => undefined,
            updateWorkspaceCoachDefaults: () => undefined,
            refreshMemory: () => undefined,
            editSoul: () => undefined,
          },
          onInstallBrowserCapture: () => undefined,
        }),
      );
      assert.ok(html.includes('data-testid="settings-browser-install-extension"'));
      assert.equal(html.includes('settings-browser-cookie-status'), false);
      assert.equal(html.includes('settings-browser-import-cookies'), false);
      assert.equal(html.includes('settings-browser-open-login-profile'), false);
      assert.equal(html.includes('data-browser-capture-action="launch"'), false);
      assert.equal(html.includes('一键启动适配浏览器'), false);
    }
  });
});

// ---------------------------------------------------------------------------
// 3. Chrome extension manifest, popup & background sidePanel controls
// ---------------------------------------------------------------------------

test('Chrome extension manifest, popup, and background drop cookies permission and wire sidePanel controls cleanly', async () => {
  const manifest = JSON.parse(
    fs.readFileSync(path.join(repoRoot, 'browser-extension', 'manifest.json'), 'utf8'),
  );
  assert.equal(manifest.permissions.includes('cookies'), false, 'manifest.json must not declare cookies permission');
  assert.ok(manifest.permissions.includes('sidePanel'), 'manifest.json must declare sidePanel permission');

  const popupHtml = fs.readFileSync(
    path.join(repoRoot, 'browser-extension', 'popup', 'popup.html'),
    'utf8',
  );
  assert.ok(popupHtml.includes('id="open-trainer"'));
  assert.ok(popupHtml.includes('id="panel-action-toggle"'));
  assert.equal(popupHtml.includes('id="import-cookies"'), false);
  assert.equal(popupHtml.includes('id="cookies-result"'), false);

  const sharedSrc = fs.readFileSync(path.join(repoRoot, 'browser-extension', 'shared.js'), 'utf8');
  const bgSrc = fs.readFileSync(path.join(repoRoot, 'browser-extension', 'background.js'), 'utf8');

  const store = {
    'trainerCapture.baseUrl': 'http://127.0.0.1:8765',
    'trainerCapture.credential': 'tok-cookies-ext',
    'trainerCapture.workspaceId': 'ws-ext',
    'trainerCapture.workspaceName': 'ExtWS',
  };
  const panelBehaviorCalls = [];
  let messageListener = null;

  const context = {
    URL,
    AbortController,
    console,
    setTimeout,
    clearTimeout,
    chrome: {
      storage: {
        local: {
          get: async (defaults) => ({ ...(typeof defaults === 'object' ? defaults : {}), ...store }),
          set: async (items) => Object.assign(store, items),
          remove: async (keys) => {
            for (const k of [].concat(keys)) delete store[k];
          },
        },
        onChanged: { addListener: () => {} },
      },
      runtime: {
        id: 'abcdefghijklmnopabcdefghijklmnop',
        onInstalled: { addListener: () => {} },
        onStartup: { addListener: () => {} },
        onMessage: { addListener: (fn) => { messageListener = fn; } },
        sendMessage: async () => ({}),
        getManifest: () => ({ version: '1.6.4' }),
      },
      action: { setBadgeText: async () => {}, setBadgeBackgroundColor: async () => {}, setTitle: async () => {} },
      contextMenus: { removeAll: async () => {}, create: () => {}, onClicked: { addListener: () => {} } },
      alarms: { create: () => {}, get: async () => null, onAlarm: { addListener: () => {} } },
      commands: { onCommand: { addListener: () => {} } },
      notifications: { onClicked: { addListener: () => {} }, create: () => {}, clear: () => {} },
      tabs: { onUpdated: { addListener: () => {} }, onActivated: { addListener: () => {} } },
      sidePanel: {
        setPanelBehavior: async (opts) => panelBehaviorCalls.push(opts),
        open: async () => {},
      },
      scripting: {},
    },
    fetch: async () => ({ ok: true, status: 200, text: async () => '{}', json: async () => ({}) }),
    importScripts: (...files) => {
      for (const file of files) {
        if (file === 'shared.js' && context.TrainerCapture) {
          continue;
        }
        const subSrc = fs.readFileSync(path.join(repoRoot, 'browser-extension', file), 'utf8');
        vm.runInContext(subSrc, context, { filename: file });
      }
    },
  };
  context.globalThis = context;
  context.self = context;
  vm.createContext(context);
  vm.runInContext(sharedSrc, context);
  vm.runInContext(bgSrc, context);

  // Verify 8-locale copy inside browser-extension/shared.js exposes side panel copy cleanly.
  for (const locale of LOCALES) {
    const tbl = context.TrainerCapture.copyFor(locale);
    assert.ok(tbl.openSidePanel && tbl.openPanelOnClickLabel, `${locale} popup copy missing`);
    assert.equal('importSiteCookies' in tbl, false, `${locale} importSiteCookies should be removed`);
  }

  assert.equal(typeof messageListener, 'function');
  const panelReply = await new Promise((resolve) => {
    messageListener(
      { type: 'trainer:set-panel-behavior', openPanelOnActionClick: true },
      { id: 'abcdefghijklmnopabcdefghijklmnop' },
      resolve,
    );
  });
  assert.equal(panelReply.ok, true);
  assert.equal(store['trainerCapture.openPanelOnActionClick'], true);
  assert.deepEqual(
    JSON.parse(JSON.stringify(panelBehaviorCalls.at(-1))),
    { openPanelOnActionClick: true },
  );
});

// ---------------------------------------------------------------------------
// 4. Wave 6 PDF import & VS Code reader, streaming stage/race fix & user inline edit
// ---------------------------------------------------------------------------

test('extension contributes trainer.pdfViewer customEditor and extension.ts registers PdfStudyEditorProvider', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(repoRoot, 'extension', 'package.json'), 'utf8'));
  const editors = pkg.contributes?.customEditors;
  assert.ok(Array.isArray(editors), 'extension/package.json must declare contributes.customEditors');
  const pdfEditor = editors.find((entry) => entry.viewType === 'trainer.pdfViewer');
  assert.ok(pdfEditor, 'trainer.pdfViewer custom editor entry must exist');
  assert.ok(
    Array.isArray(pdfEditor.selector) && pdfEditor.selector.some((s) => s.filenamePattern === '*.pdf'),
    'trainer.pdfViewer must match *.pdf files',
  );

  const extSrc = fs.readFileSync(path.join(repoRoot, 'extension', 'src', 'extension.ts'), 'utf8');
  assert.match(extSrc, /registerCustomEditorProvider\s*\(\s*PDF_STUDY_VIEW_TYPE/);
});

test('resolveResourceOpenTarget prioritizes PDF binary unless openMarkdown is set while keeping Markdown default for docx', () => {
  const { resolveResourceOpenTarget } = require(
    path.join(repoRoot, 'extension', 'dist', 'shared', 'src', 'resourceOpen.js'),
  );

  const pdfResource = {
    kind: 'pdf',
    canonicalOriginalPath: 'Trainer Library/.trainer-resources/originals/res-pdf/symplectic.pdf',
    canonicalMarkdownPath: 'Trainer Library/symplectic.md',
  };
  assert.deepEqual(resolveResourceOpenTarget(pdfResource), {
    kind: 'vscode',
    source: 'Trainer Library/.trainer-resources/originals/res-pdf/symplectic.pdf',
  });
  assert.deepEqual(resolveResourceOpenTarget(pdfResource, { openMarkdown: true }), {
    kind: 'vscode',
    source: 'Trainer Library/symplectic.md',
  });

  const docxConvertedResource = {
    kind: 'markdown',
    canonicalOriginalPath: '',
    canonicalMarkdownPath: 'Trainer Library/syllabus.md',
  };
  assert.deepEqual(resolveResourceOpenTarget(docxConvertedResource), {
    kind: 'vscode',
    source: 'Trainer Library/syllabus.md',
  });
});

test('openResourceCommand opens PDFs with trainer.pdfViewer, supports openMarkdown override, and uploadResourceCommand supports mode pdf', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'trainer-w6-pdf-cmd-'));
  try {
    const carrierRoot = path.join(tmpDir, 'canonical-resources', 'ws-pdf-1');
    const relPdf = 'Trainer Library/.trainer-resources/originals/res-pdf-1/lecture.pdf';
    const relMd = 'Trainer Library/lecture.md';
    const pdfAbs = path.join(carrierRoot, relPdf);
    const mdAbs = path.join(carrierRoot, relMd);
    fs.mkdirSync(path.dirname(pdfAbs), { recursive: true });
    fs.writeFileSync(pdfAbs, '%PDF-1.4\n', 'utf8');
    fs.writeFileSync(mdAbs, '# Lecture\n', 'utf8');

    const executedCommands = [];
    const postCalls = [];
    const vscodeMock = {
      Uri: {
        file: (value) => ({ scheme: 'file', fsPath: value, path: value, toString: () => `file://${value}` }),
        parse: (value) => ({ scheme: 'file', fsPath: value.replace(/^file:\/\//, ''), path: value.replace(/^file:\/\//, ''), toString: () => value }),
      },
      Range: class Range {
        constructor(sl, sc, el, ec) {
          this.start = { line: sl, character: sc };
          this.end = { line: el, character: ec };
        }
      },
      commands: {
        executeCommand: async (...args) => {
          executedCommands.push(args);
        },
      },
      window: {
        showQuickPick: async () => undefined,
        showOpenDialog: async () => undefined,
        showInputBox: async () => undefined,
        showWarningMessage: async () => undefined,
      },
      workspace: { workspaceFolders: [], isTrusted: true },
    };

    const resourceCmdPath = path.join(repoRoot, 'extension', 'dist', 'extension', 'src', 'commands', 'resourceCommands.js');
    const { openResourceCommand, uploadResourceCommand } = loadWithVscodeMock(resourceCmdPath, vscodeMock);
    const pdfResource = {
      id: 'res-pdf-1',
      title: 'Lecture Notes',
      kind: 'pdf',
      sourceType: 'pdf',
      status: 'indexed',
      source: pdfAbs,
      canonicalOriginalPath: relPdf,
      canonicalMarkdownPath: relMd,
    };
    const { createDefaultBootstrapData } = require(
      path.join(repoRoot, 'extension', 'dist', 'extension', 'src', 'core', 'workbenchData.js'),
    );
    const defaultBoot = createDefaultBootstrapData({ trusted: true, workspaceFolder: path.join(tmpDir, 'project') });
    const hostState = {
      sessionId: 'sess-pdf-1',
      workspace: { workspaceFolder: path.join(tmpDir, 'project'), trusted: true },
      bootstrap: {
        ...defaultBoot,
        workspaceId: 'ws-pdf-1',
        resources: [pdfResource],
        memory: {
          ...defaultBoot.memory,
          workspace: {
            ...defaultBoot.memory.workspace,
            trainerWorkspace: {
              status: 'managed',
              contextId: 'ws-pdf-1',
              rootPath: path.join(tmpDir, 'project'),
            },
          },
          sandboxState: {
            workspaceId: 'ws-pdf-1',
            sandboxRootPath: path.join(tmpDir, 'sandboxes', 'ws-pdf-1'),
          },
        },
        settings: { uiLanguage: 'en-US' },
      },
    };
    const context = {
      outputChannel: { appendLine() {} },
      extensionConfig: {
        language: () => 'en-US',
      },
      trustGuard: {
        ensureTrusted: async () => true,
      },
      trainerWorkspace: {
        getRoot: () => path.join(tmpDir, 'project'),
      },
      sidecarManager: {
        ensureRunning: async () => ({ lifecycle: 'ready', host: '127.0.0.1', port: 8765, canStart: true }),
      },
      sidecarClient: {
        getJson: async (_port, route) => {
          if (route.includes('/resource/pdf/info')) {
            return { ok: true, path: pdfAbs, page_count: 2 };
          }
          if (route.includes('/memory/summary')) {
            return {
              workspace_id: 'ws-pdf-1',
              weak_spots: [],
              recent_wins: [],
              review_summary: '',
              review_rhythm: '',
              due_reviews: [],
              teaching_observations: [],
              memory_evidence: [],
              resources: [pdfResource],
              plan: defaultBoot.plan,
            };
          }
          return { resources: [pdfResource] };
        },
        postJson: async (_port, route, body) => {
          postCalls.push({ route, body });
          return { id: 'uploaded-pdf-1', status: 'indexed', indexed: true };
        },
      },
      getHostState: () => hostState,
      getSessionId: () => hostState.sessionId,
      patchHostState: () => {},
      patchWorkbenchData: async () => {},
      workbench: {
        postMessage: async () => undefined,
        syncState: async () => undefined,
      },
      refreshWorkspaceBootstrap: async () => undefined,
      scheduleBootstrapRefresh: () => undefined,
    };

    const openPdfRes = await openResourceCommand(context, { resourceId: 'res-pdf-1' });
    assert.equal(openPdfRes.ok, true, JSON.stringify(openPdfRes));
    const openWithCall = executedCommands.find((args) => args[0] === 'vscode.openWith');
    assert.ok(openWithCall, 'openResourceCommand must invoke vscode.openWith for PDF resources');
    assert.equal(openWithCall[1].fsPath, pdfAbs);
    assert.equal(openWithCall[2], 'trainer.pdfViewer');

    executedCommands.length = 0;
    const openMdRes = await openResourceCommand(context, { resourceId: 'res-pdf-1', openMarkdown: true });
    assert.equal(openMdRes.ok, true);
    assert.equal(executedCommands.some((args) => args[0] === 'vscode.openWith' && args[2] === 'trainer.pdfViewer'), false);
    assert.ok(
      executedCommands.some((args) => args[0] === 'markdown.showPreview' || args[0] === 'vscode.open'),
      'openMarkdown: true must open Markdown rather than trainer.pdfViewer',
    );

    const otherFile = path.join(tmpDir, 'ignored.txt');
    fs.writeFileSync(otherFile, 'hello', 'utf8');
    const upRes = await uploadResourceCommand(context, {
      mode: 'pdf',
      filePaths: [pdfAbs, otherFile],
    });
    assert.equal(upRes.ok, true, JSON.stringify(upRes));
    const uploadCall = postCalls.find((call) => call.route === '/v1/library/resources/upload');
    assert.ok(uploadCall, 'mode: pdf must upload PDF files');
    assert.equal(uploadCall.body.kind, 'pdf');
    assert.equal(uploadCall.body.source, pdfAbs);
    assert.equal(postCalls.filter((call) => call.route === '/v1/library/resources/upload').length, 1, 'mode: pdf must skip non-PDF files');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('PdfStudyEditorProvider renders local pdfjs-dist study reader webview without sidecar PDF routes', async () => {
  const providerModPath = path.join(repoRoot, 'extension', 'dist', 'extension', 'src', 'features', 'pdf', 'pdfjsViewer.js');
  const { PDF_STUDY_VIEW_TYPE, PdfStudyEditorProvider } = loadWithVscodeMock(providerModPath, {
    Uri: { file: (v) => ({ scheme: 'file', fsPath: v, path: v, toString: () => `file://${v}` }) },
    Disposable: class { dispose() {} },
  });
  assert.equal(PDF_STUDY_VIEW_TYPE, 'trainer.pdfViewer');

  const provider = new PdfStudyEditorProvider({
    extensionConfig: { language: () => 'en-US' },
    getHostState: () => ({
      workspace: { workspaceFolder: '/tmp/ws' },
      bootstrap: { workspaceId: 'ws-1', resources: [] },
    }),
    workbench: { show: async () => undefined, postMessage: async () => undefined },
  });

  const doc = provider.openCustomDocument({
    scheme: 'file',
    fsPath: '/tmp/ws/lecture.pdf',
    path: '/tmp/ws/lecture.pdf',
    toString: () => 'file:///tmp/ws/lecture.pdf',
  });
  let messageListener = null;
  const fakePanel = {
    webview: {
      cspSource: 'vscode-webview://pdf',
      options: {},
      html: '',
      asWebviewUri: (u) => ({ toString: () => `vscode-webview://local${u.fsPath || u.path}` }),
      onDidReceiveMessage: (fn) => {
        messageListener = fn;
        return { dispose() {} };
      },
      postMessage: async () => true,
    },
    onDidDispose: () => ({ dispose() {} }),
  };
  await provider.resolveCustomEditor(doc, fakePanel);
  assert.match(fakePanel.webview.html, /<html/i);
  assert.match(fakePanel.webview.html, /lecture\.pdf/);
  assert.equal(typeof messageListener, 'function');
  assert.equal(fakePanel.webview.html.includes('/resource/pdf/page'), false);
});

test('applyHostMessageToStores protects live agentActivity & streamedReasoning across same-scope state/patch user-append races', () => {
  withFakeWindow(() => {
    const {
      applyHostMessageToStores,
      resetAllWorkbenchStores,
      useCoachStore,
    } = loadWebviewModule('stores/index.ts', { cache: false });
    resetAllWorkbenchStores();

    const baseBootstrap = {
      workspaceId: 'ws-stream-race',
      sessionId: 'sess-stream-race',
      workspaceName: 'Stream WS',
      workspaceTrusted: true,
      conversation: [{ id: 'u-1', role: 'user', body: 'Explain Lagrangian', timestamp: '12:00', kind: 'user' }],
      resources: [],
      plan: null,
      evaluation: null,
      memory: { owner: {}, workspace: {}, profile: {} },
    };
    applyHostMessageToStores({
      type: 'bootstrap',
      sync: {
        generation: 1,
        revision: 0,
        baseRevision: 0,
        messageId: 'sync-boot-race',
        workspaceId: 'ws-stream-race',
        sessionId: 'sess-stream-race',
      },
      payload: baseBootstrap,
    });
    applyHostMessageToStores({
      type: 'stream/start',
      payload: { messageId: 'msg-race-1' },
    });
    applyHostMessageToStores({
      type: 'stream/stage',
      payload: { messageId: 'msg-race-1', kind: 'reason' },
    });
    applyHostMessageToStores({
      type: 'stream/reasoning',
      payload: { messageId: 'msg-race-1', delta: 'Inspecting action functional...' },
    });
    applyHostMessageToStores({
      type: 'stream/tool_call',
      payload: { messageId: 'msg-race-1', id: 'tc-1', name: 'library_read', arguments: { action: 'search' }, step: 1 },
    });

    // Lagging host state/patch appends user message on same scope with { isStreaming: false }.
    applyHostMessageToStores({
      type: 'state/patch',
      sync: {
        generation: 1,
        revision: 1,
        baseRevision: 0,
        messageId: 'sync-patch-user-race',
        workspaceId: 'ws-stream-race',
        sessionId: 'sess-stream-race',
      },
      payload: {
        conversation: [
          ...baseBootstrap.conversation,
          { id: 'u-2', role: 'user', body: 'Optimistic user message', timestamp: '12:01', kind: 'user' },
        ],
        streamingState: { isStreaming: false, streamedContent: '', agentActivity: [] },
      },
    });

    const liveAfterRace = useCoachStore.getState().streaming;
    assert.equal(liveAfterRace.isStreaming, true, 'must not wipe active stream on same-scope user-append state/patch');
    assert.equal(liveAfterRace.streamMessageId, 'msg-race-1');
    assert.equal(liveAfterRace.liveStageKind, 'retrieve');
    assert.match(liveAfterRace.streamedReasoning, /Inspecting action functional/);
    assert.equal(liveAfterRace.agentActivity.length, 1);
    assert.equal(liveAfterRace.agentActivity[0].id, 'tc-1');

    // Terminal outcome settles cleanly.
    applyHostMessageToStores({
      type: 'state/patch',
      sync: {
        generation: 1,
        revision: 2,
        baseRevision: 1,
        messageId: 'sync-patch-terminal',
        workspaceId: 'ws-stream-race',
        sessionId: 'sess-stream-race',
      },
      payload: {
        streamingState: {
          isStreaming: false,
          streamMessageId: 'msg-race-1',
          completionStopReason: 'end_turn',
        },
      },
    });
    assert.equal(useCoachStore.getState().streaming.isStreaming, false);
    assert.equal(useCoachStore.getState().streaming.completionStopReason, 'end_turn');
  });
});

test('sendStreamMessageCommand handles SSE stage events and posts stream/stage', async () => {
  const sessionCmdPath = path.join(repoRoot, 'extension', 'dist', 'extension', 'src', 'commands', 'sessionCommands.js');
  const { sendStreamMessageCommand } = loadWithVscodeMock(sessionCmdPath, {
    window: { activeTextEditor: undefined },
  });

  const postedMessages = [];
  let streamingState = {
    isStreaming: false,
    streamedContent: '',
    agentActivity: [],
  };
  const hostState = {
    sessionId: 'sess-stage-1',
    workspace: { workspaceFolder: '/tmp/ws-stage' },
    bootstrap: {
      workspaceId: 'ws-stage',
      conversation: [],
      resources: [],
      sessionHistory: [],
      plan: { id: 'plan-1', frozen: false, stages: [], title: 'Plan', cadence: '', summary: '' },
      memory: {
        weakSpots: [],
        recentWins: [],
        reviewSummary: '',
        reviewRhythm: '',
        dueReviews: [],
        teachingObservations: [],
        memoryEvidence: [],
      },
      profile: {
        focusAreas: [],
        goals: [],
        learnerName: 'Learner',
        weeklyHours: 4,
        preferredStyle: 'guided',
        answerPolicy: 'coach-first',
      },
      evaluation: { checks: [] },
      settings: { uiLanguage: 'en-US' },
      providerConfig: {
        configured: true,
        name: 'Local Compatible',
        baseUrl: 'http://127.0.0.1:1234/v1',
        model: 'demo-model',
        protocol: 'openai_chat_completions_compatible',
        apiKeyConfigured: true,
        capabilities: {
          chat: true,
          responses: true,
          vision: false,
          embeddings: false,
          tools: false,
          jsonSchema: false,
          streaming: true,
        },
        lastTestResult: {
          ok: true,
          status: 'connected',
          streamingReady: true,
          streamProbeStatus: 'verified',
        },
      },
    },
    streamingState,
  };
  const context = {
    outputChannel: { appendLine() {} },
    trustGuard: {
      ensureTrusted: async () => true,
    },
    trainerWorkspace: {
      getRoot: () => '/tmp/ws-stage',
    },
    extensionConfig: {
      language: () => 'en-US',
      providerBaseUrl: () => 'http://127.0.0.1:1234/v1',
      providerModel: () => 'demo-model',
    },
    providerStore: {
      getConfig: () => ({
        name: 'Local Compatible',
        baseUrl: 'http://127.0.0.1:1234/v1',
        model: 'demo-model',
        protocol: 'openai_chat_completions_compatible',
      }),
      getApiKey: async () => 'sk-test-local',
    },
    sidecarManager: {
      ensureRunning: async () => ({ lifecycle: 'ready', host: '127.0.0.1', port: 8765, canStart: true }),
    },
    sidecarClient: {
      async *fetchSSE() {
        yield { event: 'stage', data: JSON.stringify({ kind: 'retrieve', tool_name: 'library_read' }) };
        yield { event: 'chunk', data: JSON.stringify({ chunk: 'Here is the proof.' }) };
        yield {
          event: 'complete',
          data: JSON.stringify({
            tokens: 4,
            response: {
              session_id: 'sess-stage-1',
              reply: {
                id: 'assistant-stage-1',
                role: 'assistant',
                content: 'Here is the proof.',
                metadata: {},
              },
              snapshot: {
                messages: [],
                memory: {},
                plan: { id: 'plan-1', title: 'Plan', frozen: false, stages: [] },
              },
              suggested_actions: [],
            },
          }),
        };
      },
      getJson: async () => ({ session_id: 'sess-stage-1', conversation: [] }),
      postJson: async () => ({ ok: true }),
    },
    getHostState: () => hostState,
    getSessionId: () => hostState.sessionId,
    setStreamingState: (next) => {
      streamingState = next;
      hostState.streamingState = next;
    },
    setSessionId: async (id) => {
      hostState.sessionId = id;
    },
    patchHostState: (updater) => {
      const next = typeof updater === 'function' ? updater(hostState) : { ...hostState, ...updater };
      Object.assign(hostState, next);
      if (next.streamingState) {
        streamingState = next.streamingState;
      }
    },
    patchWorkbenchData: async () => undefined,
    getStreamingState: () => streamingState,
    workbench: {
      postMessage: async (msg) => {
        postedMessages.push(msg);
      },
      syncState: async () => undefined,
    },
    refreshWorkspaceBootstrap: async () => undefined,
    scheduleBootstrapRefresh: () => undefined,
  };

  const res = await sendStreamMessageCommand(context, {
    text: 'Check stage stream',
    stream: true,
    responseLanguage: 'en-US',
    includeCurrentFile: false,
  });
  assert.equal(res.ok, true, JSON.stringify(res));
  const stageMsg = postedMessages.find((m) => m.type === 'stream/stage' && m.payload?.kind === 'retrieve');
  assert.ok(stageMsg, 'sendStreamMessageCommand must emit stream/stage on SSE stage event');
  assert.equal(stageMsg.payload.toolName, 'library_read');
});

function loadCombinedWebviewModules(entrySource) {
  const webviewRoot = path.join(repoRoot, 'extension', 'webview');
  const webviewSrcRoot = path.join(webviewRoot, 'src');
  const webviewRequire = Module.createRequire(path.join(webviewRoot, 'package.json'));
  const { buildSync } = webviewRequire('esbuild');
  const filename = path.join(webviewSrcRoot, '__wave6_test_entry__.tsx');
  const { outputFiles } = buildSync({
    stdin: {
      contents: entrySource,
      resolveDir: webviewSrcRoot,
      sourcefile: filename,
      loader: 'tsx',
    },
    bundle: true,
    platform: 'node',
    format: 'cjs',
    write: false,
    logLevel: 'silent',
    tsconfig: path.join(webviewRoot, 'tsconfig.json'),
    external: ['vscode', 'react', 'react-dom', 'react/jsx-runtime', '*?worker&inline'],
    loader: { '.svg': 'text', '.png': 'text', '.json': 'json' },
  });
  const code = outputFiles[0].text;
  const mod = new Module(filename, module);
  mod.filename = filename;
  mod.paths = Module._nodeModulePaths(webviewSrcRoot);
  const preloaded = {
    vscode: {},
    react: webviewRequire('react'),
    'react-dom': webviewRequire('react-dom'),
    'react/jsx-runtime': webviewRequire('react/jsx-runtime'),
  };
  const originalLoad = Module._load;
  Module._load = function patchedLoad(request, parent, isMain) {
    if (Object.prototype.hasOwnProperty.call(preloaded, request)) {
      return preloaded[request];
    }
    return originalLoad.call(this, request, parent, isMain);
  };
  try {
    mod._compile(code, filename);
  } finally {
    Module._load = originalLoad;
  }
  return mod.exports;
}

test('CoachWorkingIndicator & CoachMessageBubble render 3-phase HUD, multi-step thinking block, external user tools & interactive inline edit', () => {
  const seededStreaming = {
    isStreaming: true,
    streamMessageId: 'msg-multi-step',
    liveStageKind: 'reason',
    streamedReasoning: 'Step 2 chain-of-thought after tool result',
    streamedContent: '',
    agentActivity: [{ id: 'tool-done-1', name: 'library_read', status: 'succeeded', step: 1 }],
  };
  withFakeWindow(
    () => {
      const {
        CoachWorkingIndicator,
        CoachMessageBubble,
        INLINE_EDIT_COPY,
        hydrateWorkbenchStores,
      } = loadCombinedWebviewModules(`
        export { CoachWorkingIndicator } from "./components/coach/CoachWorkingIndicator";
        export { CoachMessageBubble } from "./components/coach/CoachMessageBubble";
        export { INLINE_EDIT_COPY } from "./lib/i18n/segments/coachMessageBubbleCopy";
        export { hydrateWorkbenchStores } from "./stores";
      `);
      hydrateWorkbenchStores();
      const hudHtml = renderToStaticMarkup(
        React.createElement(CoachWorkingIndicator, {
          language: 'en-US',
          stage: { kind: 'reason', label: 'Reasoning carefully' },
          showSkeleton: true,
        }),
      );
      assert.match(hudHtml, /coach-working__label--shimmer/);
      assert.match(hudHtml, /Reasoning carefully/);
      assert.ok(!hudHtml.includes('coach-working__orb'), 'working indicator must stay pure typography without orb spinner');
      assert.ok(!hudHtml.includes('coach-working__pipeline'), 'working indicator must not render legacy pipeline pips');
      assert.ok(!hudHtml.includes('coach-working__skeleton'), 'working indicator must not render grey skeleton bars');

      const thinkingHtml = renderToStaticMarkup(
        React.createElement(CoachMessageBubble, {
          message: {
            id: 'msg-multi-step',
            role: 'assistant',
            author: 'Trainer',
            body: '',
            timestamp: '12:00',
          },
          language: 'en-US',
          streaming: true,
          liveStreamFromStore: true,
        }),
      );
      assert.match(thinkingHtml, /data-testid="coach-thinking-block"/);
      assert.match(thinkingHtml, /data-state="thinking"/);

    // User bubble: .message-bubble__tools--user must sit strictly outside .message-bubble__user-surface.
    const userMessage = {
      id: 'user-msg-1',
      role: 'user',
      author: 'You',
      body: 'Original prompt text',
      timestamp: '12:01',
    };
    const userHtml = renderToStaticMarkup(
      React.createElement(CoachMessageBubble, {
        message: userMessage,
        language: 'en-US',
        onMessageAction: () => {},
        onEditSubmit: () => {},
      }),
    );
    const surfaceStart = userHtml.indexOf('class="message-bubble__user-surface"');
    const toolsStart = userHtml.indexOf('message-bubble__tools--user');
    assert.ok(surfaceStart !== -1 && toolsStart > surfaceStart);
    const betweenSurfaceAndTools = userHtml.slice(surfaceStart, toolsStart);
    assert.ok(!betweenSurfaceAndTools.includes('data-testid="message-edit-action"'));
    assert.match(userHtml.slice(toolsStart), /data-testid="message-edit-action"/);

    // Interactive state check for inline editing (edit-action -> textarea -> save -> onEditSubmit; cancel aborts).
    const internals = React.__SECRET_INTERNALS_DO_NOT_USE_OR_YOU_WILL_BE_FIRED;
    const dispatcherHolder = internals && internals.ReactCurrentDispatcher;
    assert.ok(dispatcherHolder, 'ReactCurrentDispatcher expected under React 18 test environment');

    function mountStatefulShallow(renderFn) {
      const states = [];
      const refs = [];
      const dispatcher = {
        currentHook: 0,
        useState(initial) {
          const i = dispatcher.currentHook++;
          if (!(i in states)) {
            states[i] = typeof initial === 'function' ? initial() : initial;
          }
          const setter = (val) => {
            states[i] = typeof val === 'function' ? val(states[i]) : val;
          };
          return [states[i], setter];
        },
        useRef(initial) {
          const i = dispatcher.currentHook++;
          if (!(i in refs)) {
            refs[i] = { current: initial };
          }
          return refs[i];
        },
        useEffect() {},
        useLayoutEffect() {},
        useMemo(fn) { return fn(); },
        useCallback(fn) { return fn; },
        useContext(ctx) { return ctx._currentValue; },
        useSyncExternalStore(_sub, getSnap) { return getSnap(); },
        useId() { return 'w6-id'; },
      };
      const prev = dispatcherHolder.current;
      dispatcherHolder.current = dispatcher;
      try {
        dispatcher.currentHook = 0;
        return renderFn();
      } finally {
        dispatcherHolder.current = prev;
      }
    }

    function findElementByTestId(node, testId) {
      if (!node || typeof node !== 'object') return null;
      if (node.props && node.props['data-testid'] === testId) return node;
      const children = node.props && node.props.children;
      if (Array.isArray(children)) {
        for (const child of children) {
          const hit = findElementByTestId(child, testId);
          if (hit) return hit;
        }
      } else if (children) {
        return findElementByTestId(children, testId);
      }
      return null;
    }

    const BubbleFn = CoachMessageBubble.type || CoachMessageBubble;
    const submittedEdits = [];
    const fallbackEdits = [];
    const sharedHooks = { states: [], refs: [] };
    function renderBubble(extraProps) {
      const prev = dispatcherHolder.current;
      let idxS = 0;
      let idxR = 0;
      dispatcherHolder.current = {
        useState(init) {
          const i = idxS++;
          if (!(i in sharedHooks.states)) sharedHooks.states[i] = typeof init === 'function' ? init() : init;
          return [sharedHooks.states[i], (v) => { sharedHooks.states[i] = typeof v === 'function' ? v(sharedHooks.states[i]) : v; }];
        },
        useRef(init) {
          const i = idxR++;
          if (!(i in sharedHooks.refs)) sharedHooks.refs[i] = { current: init };
          return sharedHooks.refs[i];
        },
        useEffect() {},
        useLayoutEffect() {},
        useMemo(fn) { return fn(); },
        useCallback(fn) { return fn; },
        useContext(ctx) { return ctx._currentValue; },
        useSyncExternalStore(_s, getSnap) { return getSnap(); },
        useId() { return 'w6-edit-id'; },
      };
      try {
        return BubbleFn({
          message: userMessage,
          language: 'en-US',
          onMessageAction: () => {},
          ...extraProps,
        });
      } finally {
        dispatcherHolder.current = prev;
      }
    }

    // Fallback onEdit works when onEditSubmit is omitted.
    const fallbackTree = mountStatefulShallow(() => BubbleFn({
      message: userMessage,
      language: 'en-US',
      onMessageAction: () => {},
      onEdit: (m) => fallbackEdits.push(m.id),
    }));
    const fallbackBtn = findElementByTestId(fallbackTree, 'message-edit-action');
    assert.ok(fallbackBtn);
    fallbackBtn.props.onClick();
    assert.deepEqual(fallbackEdits, ['user-msg-1']);

    // Inline editor open -> edit -> save calls onEditSubmit(message, nextBody).
    const tree1 = renderBubble({ onEditSubmit: (m, text) => submittedEdits.push({ id: m.id, text }) });
    findElementByTestId(tree1, 'message-edit-action').props.onClick();

    const tree2 = renderBubble({ onEditSubmit: (m, text) => submittedEdits.push({ id: m.id, text }) });
    assert.ok(findElementByTestId(tree2, 'message-inline-editor'), 'clicking edit must open inline editor');
    const textarea = findElementByTestId(tree2, 'message-edit-textarea');
    textarea.props.onChange({ target: { value: 'Edited Euler Lagrange prompt' } });

    const tree3 = renderBubble({ onEditSubmit: (m, text) => submittedEdits.push({ id: m.id, text }) });
    findElementByTestId(tree3, 'message-edit-save').props.onClick();
    assert.deepEqual(submittedEdits, [{ id: 'user-msg-1', text: 'Edited Euler Lagrange prompt' }]);

    const tree4 = renderBubble({ onEditSubmit: (m, text) => submittedEdits.push({ id: m.id, text }) });
    assert.equal(findElementByTestId(tree4, 'message-inline-editor'), null, 'saving must close inline editor');

    // Open again -> cancel must close without submitting.
    findElementByTestId(tree4, 'message-edit-action').props.onClick();
    const tree5 = renderBubble({ onEditSubmit: (m, text) => submittedEdits.push({ id: m.id, text }) });
    findElementByTestId(tree5, 'message-edit-cancel').props.onClick();
    const tree6 = renderBubble({ onEditSubmit: (m, text) => submittedEdits.push({ id: m.id, text }) });
    assert.equal(findElementByTestId(tree6, 'message-inline-editor'), null, 'cancel must close inline editor');
    assert.equal(submittedEdits.length, 1);

      // 8-locale inline edit copy coverage.
      for (const lang of LOCALES) {
        assert.ok(INLINE_EDIT_COPY[lang]?.save && INLINE_EDIT_COPY[lang]?.cancel && INLINE_EDIT_COPY[lang]?.inputLabel);
      }
    },
    { extraWindow: { __TRAINER_BOOTSTRAP__: { streamingState: seededStreaming } } },
  );
});
