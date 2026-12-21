'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');

const { loadWithVscodeMock } = require('./helpers/loadWithVscodeMock');

const bridgeModulePath = path.resolve(__dirname, '..', 'dist', 'extension', 'src', 'host', 'webviewHostController.js');
const commandRegistryModulePath = path.resolve(
  __dirname,
  '..',
  'dist',
  'extension',
  'src',
  'core',
  'commandRegistry.js',
);
const resourceCommandsModulePath = path.resolve(
  __dirname,
  '..',
  'dist',
  'extension',
  'src',
  'commands',
  'resourceCommands.js',
);
const workbenchDataModulePath = path.resolve(
  __dirname,
  '..',
  'dist',
  'extension',
  'src',
  'core',
  'workbenchData.js',
);
const fixtureHtmlPath = path.resolve(__dirname, 'fixtures', 'webview-index.html');
const { patchHostState } = require(workbenchDataModulePath);

function createStreamingState(overrides = {}) {
  return {
    isStreaming: false,
    streamedContent: '',
    streamError: undefined,
    streamMessageId: undefined,
    agentActivity: [],
    agentStep: undefined,
    completionSummary: undefined,
    completionNextStep: undefined,
    completionStopReason: undefined,
    toolCount: undefined,
    agentic: undefined,
    ...overrides,
  };
}

function createBootstrapState(overrides = {}) {
  const streamingState = createStreamingState(overrides.streamingState);
  const baseState = {
    provider: {
      name: 'OpenAI',
      baseUrl: 'https://api.openai.com/v1',
      apiKeyRef: 'secret:openai',
      model: 'gpt-4.1-mini',
      capabilities: {
        chat: true,
        responses: true,
        vision: true,
        embeddings: true,
        tools: false,
        jsonSchema: false,
        streaming: true,
      },
    },
    sidecar: {
      lifecycle: 'ready',
      host: '127.0.0.1',
      port: 8765,
      canStart: true,
    },
    workspace: {
      trusted: true,
      workspaceFolder: 'F:\\trainer',
      activeFile: 'extension/src/core/webviewBridge.ts',
      activeLanguageId: 'typescript',
      diagnosticErrors: 0,
      diagnosticWarnings: 1,
      documentVersion: 3,
    },
    sessionId: 'session-1',
    streamingState,
    bootstrap: {
      workspaceName: 'trainer',
      sessionLabel: 'Session 1',
      connection: {
        state: 'connected',
        provider: {
          name: 'OpenAI',
          model: 'gpt-4.1-mini',
          capabilities: {
            chat: true,
            responses: true,
            vision: true,
            embeddings: true,
            tools: false,
            jsonSchema: false,
            streaming: true,
          },
        },
      },
      liveContext: {
        activeFile: 'extension/src/core/webviewBridge.ts',
        activeLanguageId: 'typescript',
        diagnosticsSummary: '0 errors, 1 warnings',
        documentVersion: 3,
      },
      profile: {
        learnerName: 'You',
        goals: ['Ship reliable bridge tests'],
        weeklyHours: 4,
        preferredStyle: 'Coach first',
        answerPolicy: 'coach-first',
        focusAreas: ['extension-host'],
      },
      plan: {
        id: 'plan-1',
        title: 'Bridge hardening',
        frozen: false,
        cadence: '4 hours / week',
        summary: 'Add bridge verification.',
        stages: [],
      },
      task: {
        id: 'task-1',
        title: 'Verify workbench messaging',
        description: 'Cover host/webview contracts.',
        constraints: ['Keep it lightweight'],
        acceptanceCriteria: ['Bootstrap and patch messages stay stable'],
        nextActionLabel: 'Evaluate current file',
      },
      evaluation: {
        headline: 'No evaluation run yet',
        summary: 'Pending',
        passRate: 0,
        updatedAt: 'Now',
        checks: [],
        nextStep: 'Run tests',
      },
      memory: {
        currentFocus: 'Bridge reliability',
        weakSpots: [],
        recentWins: [],
        reviewSummary: 'Ready',
      },
      resources: [],
      commands: [],
      conversation: [
        {
          id: 'assistant-1',
          role: 'assistant',
          author: 'Trainer',
          body: 'Bridge online',
          timestamp: '09:00',
        },
      ],
      streamingState,
    },
  };

  return {
    ...baseState,
    ...overrides,
    streamingState,
    bootstrap: {
      ...baseState.bootstrap,
      ...(overrides.bootstrap || {}),
      streamingState:
        overrides.bootstrap && Object.prototype.hasOwnProperty.call(overrides.bootstrap, 'streamingState')
          ? overrides.bootstrap.streamingState
          : streamingState,
    },
  };
}

async function createExtensionFixtureDir() {
  const tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'trainer-webview-test-'));
  const distDir = path.join(tempRoot, 'webview', 'dist');
  await fs.mkdir(path.join(distDir, 'assets'), { recursive: true });
  await fs.copyFile(fixtureHtmlPath, path.join(distDir, 'index.html'));
  await fs.writeFile(path.join(distDir, 'assets', 'index.js'), 'console.log("fixture");\n', 'utf8');
  await fs.writeFile(path.join(distDir, 'assets', 'index.css'), 'body { color: white; }\n', 'utf8');
  return tempRoot;
}

function createViewHarness({ autoAck = true } = {}) {
  const postedMessages = [];
  let messageHandler = () => {};
  let disposeHandler = () => {};
  let visibilityHandler = () => {};

  const view = {
    visible: true,
    webview: {
      html: '',
      options: undefined,
      cspSource: 'vscode-webview://view',
      postMessage: async (message) => {
        postedMessages.push(message);
        if (autoAck && message.sync) queueMicrotask(() => messageHandler({ type: 'state/ack', payload: {
          ...message.sync, status: 'applied', appliedRevision: message.sync.revision,
        } }));
        return true;
      },
      onDidReceiveMessage(handler) {
        messageHandler = handler;
        return { dispose() {} };
      },
      asWebviewUri(uri) {
        return {
          toString() {
            return `webview-resource:${uri.fsPath.replace(/\\/g, '/')}`;
          },
        };
      },
    },
    onDidDispose(handler) {
      disposeHandler = handler;
      return { dispose() {} };
    },
    onDidChangeVisibility(handler) {
      visibilityHandler = handler;
      return { dispose() {} };
    },
    dispose() {
      disposeHandler();
    },
  };

  return {
    view,
    postedMessages,
    async dispatchMessage(message) {
      await messageHandler(message);
    },
    triggerVisibility(visible) {
      view.visible = visible;
      visibilityHandler();
    },
  };
}

async function sleep(ms) {
  await new Promise((resolve) => setTimeout(resolve, ms));
}

async function flushAsyncBridgeWork() {
  await new Promise((resolve) => setImmediate(resolve));
}

function createVscodeMock(overrides = {}) {
  const executedCommands = [];

  const base = {
    Uri: {
      file(filePath) {
        return {
          fsPath: filePath,
          toString() {
            return `file://${filePath.replace(/\\/g, '/')}`;
          },
        };
      },
    },
    commands: {
      async executeCommand(commandId) {
        executedCommands.push(commandId);
        return undefined;
      },
    },
  };

  return {
    ...base,
    ...overrides,
    Uri: {
      ...base.Uri,
      ...(overrides.Uri || {}),
    },
    commands: {
      ...base.commands,
      ...(overrides.commands || {}),
    },
    __executedCommands: executedCommands,
  };
}

test('resolveWebviewView wires HTML and posts bootstrap state', async () => {
  const extensionPath = await createExtensionFixtureDir();
  const harness = createViewHarness();
  const executed = [];
  const commandRegistry = {
    async execute() {
      executed.push('executed');
      return { ok: true, message: 'noop' };
    },
  };
  const outputLines = [];
  const vscodeMock = createVscodeMock();
  const { WorkbenchSidebarController } = loadWithVscodeMock(bridgeModulePath, vscodeMock);

  const controller = new WorkbenchSidebarController(
    { extensionPath, extensionUri: { fsPath: extensionPath } },
    commandRegistry,
    () => createBootstrapState(),
    { appendLine(line) { outputLines.push(line); } },
  );

  await controller.resolveWebviewView(harness.view);

  assert.match(harness.view.webview.html, /window\.__TRAINER_BOOTSTRAP__/);
  assert.equal(harness.postedMessages[0].type, 'bootstrap');
  assert.equal(executed.length, 0);
  assert.deepEqual(outputLines, [
    '[webview] resolve start',
    '[webview] html refreshed (resolve)',
    '[webview] html ready',
    '[webview] bootstrap posted',
  ]);
});

test('show reveals the trainer sidebar container and focus command when available', async () => {
  const extensionPath = await createExtensionFixtureDir();
  const vscodeMock = createVscodeMock();
  const { WorkbenchSidebarController } = loadWithVscodeMock(bridgeModulePath, vscodeMock);

  const controller = new WorkbenchSidebarController(
    { extensionPath, extensionUri: { fsPath: extensionPath } },
    { async execute() { return { ok: true, message: 'noop' }; } },
    () => createBootstrapState(),
    { appendLine() {} },
  );

  await controller.show();

  assert.deepEqual(vscodeMock.__executedCommands, [
    'workbench.view.extension.trainer',
    'trainer.sidebar.focus',
  ]);
});

test('request/bootstrap posts a full state patch without executing host commands', async () => {
  const extensionPath = await createExtensionFixtureDir();
  const harness = createViewHarness();
  const executedCommands = [];
  let refreshCalls = 0;
  const commandRegistry = {
    async execute(commandId) {
      executedCommands.push(commandId);
      return { ok: true, message: 'noop' };
    },
  };
  const vscodeMock = createVscodeMock();
  const { WorkbenchSidebarController } = loadWithVscodeMock(bridgeModulePath, vscodeMock);

  const controller = new WorkbenchSidebarController(
    { extensionPath, extensionUri: { fsPath: extensionPath } },
    commandRegistry,
    () => createBootstrapState(),
    { appendLine() {} },
  );
  controller.setRefreshHandler(async () => {
    refreshCalls += 1;
  });

  await controller.resolveWebviewView(harness.view);
  harness.postedMessages.length = 0;

  await harness.dispatchMessage({ type: 'request/bootstrap' });
  await flushAsyncBridgeWork();

  assert.equal(executedCommands.length, 0);
  assert.equal(refreshCalls, 1);
  // An explicit repair request replaces state with one full ACK-governed snapshot.
  assert.equal(harness.postedMessages.length, 1);
  assert.equal(harness.postedMessages[0].type, 'bootstrap');
  assert.equal(harness.postedMessages[0].sync.baseRevision, 0);
});

test('settings auto-prime executes quietly without posting operation status', async () => {
  const extensionPath = await createExtensionFixtureDir();
  const harness = createViewHarness();
  const commandCalls = [];
  const vscodeMock = createVscodeMock();
  const { WorkbenchSidebarController } = loadWithVscodeMock(bridgeModulePath, vscodeMock);

  const controller = new WorkbenchSidebarController(
    { extensionPath, extensionUri: { fsPath: extensionPath } },
    {
      async execute(commandId, payload) {
        commandCalls.push({ commandId, payload });
        return { ok: true, message: 'Primed quietly.' };
      },
    },
    () => createBootstrapState(),
    { appendLine() {} },
  );

  await controller.resolveWebviewView(harness.view);
  harness.postedMessages.length = 0;

  await harness.dispatchMessage({
    type: 'settings/primeProviderModels',
  });
  await flushAsyncBridgeWork();

  assert.deepEqual(commandCalls, [
    {
      commandId: 'trainer.provider.primeModels',
      payload: undefined,
    },
  ]);
  assert.equal(
    harness.postedMessages.some((message) => message.type === 'operation/status'),
    false,
  );
  assert.equal(harness.postedMessages.length, 0, 'an unchanged catalog produces no redundant state payload');
});

test('visibility recovery rehydrates empty html and syncs state again', async () => {
  const extensionPath = await createExtensionFixtureDir();
  const harness = createViewHarness();
  const outputLines = [];
  let refreshCalls = 0;
  const vscodeMock = createVscodeMock();
  const { WorkbenchSidebarController } = loadWithVscodeMock(bridgeModulePath, vscodeMock);

  const controller = new WorkbenchSidebarController(
    { extensionPath, extensionUri: { fsPath: extensionPath } },
    { async execute() { return { ok: true, message: 'noop' }; } },
    () => createBootstrapState(),
    { appendLine(line) { outputLines.push(line); } },
  );
  controller.setRefreshHandler(async () => {
    refreshCalls += 1;
  });

  await controller.resolveWebviewView(harness.view);
  harness.postedMessages.length = 0;
  harness.view.webview.html = '';

  harness.triggerVisibility(true);
  await sleep(320);
  await flushAsyncBridgeWork();

  assert.match(harness.view.webview.html, /window\.__TRAINER_BOOTSTRAP__/);
  assert.ok(refreshCalls >= 1);
  // A rebuilt webview requires a replacing snapshot with a fresh generation.
  assert.ok(harness.postedMessages.some((message) => message.type === 'bootstrap'));
  assert.ok(harness.postedMessages.every(message => message.sync?.baseRevision === 0));
  assert.ok(outputLines.some((line) => /\[webview\] visible -> rehydrating state/.test(line)));
});

test('runtime database changes send a replacing bootstrap while ordinary updates stay incremental', async () => {
  const extensionPath = await createExtensionFixtureDir();
  const harness = createViewHarness();
  const { WorkbenchSidebarController } = loadWithVscodeMock(bridgeModulePath, createVscodeMock());
  let state = createBootstrapState();
  state.bootstrap.runtimeDataGeneration = 'newer-database';
  const controller = new WorkbenchSidebarController(
    { extensionPath, extensionUri: { fsPath: extensionPath } },
    { async execute() { return { ok: true, message: 'noop' }; } },
    () => state,
    { appendLine() {} },
  );
  await controller.resolveWebviewView(harness.view);
  await controller.syncState();
  harness.postedMessages.length = 0;
  state = patchHostState(state, { runtimeDataGeneration: 'older-backup', conversation: [] });
  await controller.syncState();
  assert.equal(harness.postedMessages.length, 1);
  assert.equal(harness.postedMessages[0].type, 'bootstrap');
  assert.equal(harness.postedMessages[0].payload.runtimeDataGeneration, 'older-backup');
  harness.postedMessages.length = 0;
  state = patchHostState(state, { sessionLabel: 'Restored session' });
  await controller.syncState();
  assert.equal(harness.postedMessages[0].type, 'state/patch');
});

test('visibility rehydration keeps rendered html when the lifecycle is already healthy', async () => {
  const extensionPath = await createExtensionFixtureDir();
  const harness = createViewHarness();
  let refreshCalls = 0;
  const vscodeMock = createVscodeMock();
  const { WorkbenchSidebarController } = loadWithVscodeMock(bridgeModulePath, vscodeMock);

  const controller = new WorkbenchSidebarController(
    { extensionPath, extensionUri: { fsPath: extensionPath } },
    { async execute() { return { ok: true, message: 'noop' }; } },
    () => createBootstrapState(),
    { appendLine() {} },
  );
  controller.setRefreshHandler(async () => {
    refreshCalls += 1;
  });

  await controller.resolveWebviewView(harness.view);
  await harness.dispatchMessage({ type: 'webview/ready' });
  await flushAsyncBridgeWork();

  const initialHtml = harness.view.webview.html;
  harness.postedMessages.length = 0;

  harness.triggerVisibility(true);
  await sleep(320);
  await flushAsyncBridgeWork();

  assert.equal(harness.view.webview.html, initialHtml);
  assert.ok(refreshCalls >= 1);
  // Incremental contract: with no state change since the last delivery,
  // visibility ships nothing at all.
  assert.equal(harness.postedMessages.length, 0);
});

test('visibility rehydration posts the latest in-progress streaming truth', async () => {
  const extensionPath = await createExtensionFixtureDir();
  const harness = createViewHarness();
  let currentState = createBootstrapState();
  const vscodeMock = createVscodeMock();
  const { WorkbenchSidebarController } = loadWithVscodeMock(bridgeModulePath, vscodeMock);

  const controller = new WorkbenchSidebarController(
    { extensionPath, extensionUri: { fsPath: extensionPath } },
    { async execute() { return { ok: true, message: 'noop' }; } },
    () => currentState,
    { appendLine() {} },
  );

  await controller.resolveWebviewView(harness.view);
  await harness.dispatchMessage({ type: 'webview/ready' });
  await flushAsyncBridgeWork();

  const initialHtml = harness.view.webview.html;
  currentState = createBootstrapState({
    streamingState: {
      isStreaming: true,
      streamMessageId: 'msg-running-visibility',
      streamedContent: 'Checking the workspace context...',
      agentStep: 1,
      agentActivity: [
        {
          id: 'inspect-plan',
          name: 'inspect_plan',
          status: 'succeeded',
          result: { summary: 'Plan anchor found.' },
          step: 1,
        },
        {
          id: 'recall-memory',
          name: 'recall_memory',
          status: 'running',
          step: 1,
        },
      ],
    },
  });
  harness.postedMessages.length = 0;

  harness.triggerVisibility(true);
  await sleep(320);
  await flushAsyncBridgeWork();

  const patch = harness.postedMessages.find((message) => message.type === 'state/patch');
  assert.equal(harness.view.webview.html, initialHtml);
  assert.ok(patch, 'expected an incremental state patch');
  assert.ok(!harness.postedMessages.some((message) => message.type === 'bootstrap'));
  assert.equal(patch.payload.streamingState.isStreaming, true);
  assert.equal(patch.payload.streamingState.streamMessageId, 'msg-running-visibility');
  assert.equal(patch.payload.streamingState.streamedContent, 'Checking the workspace context...');
  assert.equal(patch.payload.streamingState.agentStep, 1);
  assert.equal(patch.payload.streamingState.agentActivity[0].name, 'inspect_plan');
  assert.equal(
    patch.payload.streamingState.agentActivity[0].result.summary,
    'Plan anchor found.',
  );
  assert.equal(patch.payload.streamingState.agentActivity[1].name, 'recall_memory');
  assert.equal(patch.payload.streamingState.agentActivity[1].status, 'running');
});

test('visibility recovery with empty html rehydrates the latest completed streaming snapshot', async () => {
  const extensionPath = await createExtensionFixtureDir();
  const harness = createViewHarness();
  let currentState = createBootstrapState();
  let refreshCalls = 0;
  const outputLines = [];
  const vscodeMock = createVscodeMock();
  const { WorkbenchSidebarController } = loadWithVscodeMock(bridgeModulePath, vscodeMock);

  const controller = new WorkbenchSidebarController(
    { extensionPath, extensionUri: { fsPath: extensionPath } },
    { async execute() { return { ok: true, message: 'noop' }; } },
    () => currentState,
    { appendLine(line) { outputLines.push(line); } },
  );
  controller.setRefreshHandler(async () => {
    refreshCalls += 1;
  });

  await controller.resolveWebviewView(harness.view);
  harness.postedMessages.length = 0;
  currentState = createBootstrapState({
    streamingState: {
      isStreaming: false,
      streamMessageId: 'msg-complete-visibility',
      streamedContent: 'Apply the smallest verified patch.',
      completionSummary: 'Checked the workspace context first.',
      completionNextStep: 'Apply the smallest verified patch.',
      toolCount: 2,
      agentic: true,
      agentActivity: [
        {
          id: 'inspect-plan',
          name: 'inspect_plan',
          status: 'succeeded',
          result: { summary: 'Plan anchor found.' },
          step: 0,
        },
      ],
    },
  });
  harness.view.webview.html = '';

  harness.triggerVisibility(true);
  await sleep(320);
  await flushAsyncBridgeWork();

  const patch = harness.postedMessages.find((message) => message.type === 'bootstrap');
  assert.match(harness.view.webview.html, /window\.__TRAINER_BOOTSTRAP__/);
  assert.ok(refreshCalls >= 1);
  assert.ok(outputLines.some((line) => /\[webview\] visible -> rehydrating state/.test(line)));
  assert.equal(patch?.sync.baseRevision, 0);
  assert.ok(patch, 'expected a full snapshot after html rebuild');
  assert.equal(patch.payload.streamingState.isStreaming, false);
  assert.equal(patch.payload.streamingState.streamMessageId, 'msg-complete-visibility');
  assert.equal(
    patch.payload.streamingState.completionSummary,
    'Checked the workspace context first.',
  );
  assert.equal(
    patch.payload.streamingState.completionNextStep,
    'Apply the smallest verified patch.',
  );
  assert.equal(patch.payload.streamingState.toolCount, 2);
  assert.equal(patch.payload.streamingState.agentic, true);
  assert.equal(patch.payload.streamingState.agentActivity[0].result.summary, 'Plan anchor found.');
});

test('operation identity deduplicates execution and prevents a late result restoring an old session', async () => {
  const extensionPath = await createExtensionFixtureDir();
  const harness = createViewHarness();
  let hostState = createBootstrapState();
  let calls = 0;
  let finish;
  const result = new Promise(resolve => { finish = resolve; });
  const { WorkbenchSidebarController } = loadWithVscodeMock(bridgeModulePath, createVscodeMock());
  const controller = new WorkbenchSidebarController(
    { extensionPath, extensionUri: { fsPath: extensionPath } },
    { async execute() { calls += 1; return result; } },
    () => hostState,
    { appendLine() {} },
  );
  await controller.resolveWebviewView(harness.view);
  await flushAsyncBridgeWork();
  const sync = harness.postedMessages.find(message => message.sync).sync;
  const message = { type: 'plan/freeze', payload: { frozen: true }, operation: {
    requestId: 'request-deduplicated', generation: sync.generation, revision: sync.revision,
    workspaceId: sync.workspaceId, sessionId: sync.sessionId,
  } };
  harness.postedMessages.length = 0;
  const executing = harness.dispatchMessage(message);
  await flushAsyncBridgeWork();
  await harness.dispatchMessage(message);
  assert.equal(calls, 1);
  assert.deepEqual(harness.postedMessages.filter(item => item.type === 'operation/lifecycle')
    .map(item => item.payload.phase), ['pending', 'running']);
  hostState = { ...hostState, sessionId: 'new-session' };
  await controller.syncState();
  await flushAsyncBridgeWork();
  harness.postedMessages.length = 0;
  finish({ ok: true, message: 'Old session completed.', ui: { focusProviderApiKey: true } });
  await executing;
  assert.equal(harness.postedMessages.some(item => item.type === 'operation/status'), false);
  assert.equal(harness.postedMessages.some(item => item.type === 'ui/restoreView'), false);
  await harness.dispatchMessage({ ...message, operation: { ...message.operation, requestId: 'another-old-request' } });
  await flushAsyncBridgeWork();
  assert.equal(calls, 1, 'stale origin scope cannot execute a new command');
  const rejection = harness.postedMessages.find(item => item.type === 'operation/status');
  assert.equal(rejection.payload.code, 'operation_scope_changed');
  assert.equal(rejection.payload.message, '');
  assert.equal(rejection.payload.tone, 'error');
  assert.equal(rejection.operation.requestId, 'another-old-request');
  assert.equal(rejection.operation.sessionId, message.operation.sessionId);
  assert.equal(rejection.scope.sessionId, message.operation.sessionId,
    'a stale rejection must only settle the UI that originated that request');
  assert.equal(harness.postedMessages.find(item => item.type === 'operation/lifecycle' &&
    item.payload.identity.requestId === 'another-old-request').payload.phase, 'interrupted');
  assert.equal(harness.postedMessages.some(item => item.type === 'bootstrap' && item.sync.sessionId === 'new-session'), true,
    'a rejected stale command must force recovery to the real current host scope');
  controller.dispose();
});

test('plan freeze messages route through the registry and emit patch then status', async () => {
  const extensionPath = await createExtensionFixtureDir();
  const harness = createViewHarness();
  const commandCalls = [];
  let hostState = createBootstrapState();
  const commandRegistry = {
    async execute(commandId, payload) {
      commandCalls.push({ commandId, payload });
      hostState = { ...hostState, bootstrap: { ...hostState.bootstrap, plan: { ...hostState.bootstrap.plan, frozen: payload.frozen } } };
      return { ok: true, message: 'Plan frozen.' };
    },
  };
  const vscodeMock = createVscodeMock();
  const { WorkbenchSidebarController } = loadWithVscodeMock(bridgeModulePath, vscodeMock);

  const controller = new WorkbenchSidebarController(
    { extensionPath, extensionUri: { fsPath: extensionPath } },
    commandRegistry,
    () => hostState,
    { appendLine() {} },
  );

  await controller.resolveWebviewView(harness.view);
  harness.postedMessages.length = 0;

  await harness.dispatchMessage({
    type: 'plan/freeze',
    payload: { frozen: true },
  });
  await flushAsyncBridgeWork();

  assert.deepEqual(commandCalls, [
    {
      commandId: 'trainer.plan.update',
      payload: { frozen: true },
    },
  ]);
  assert.equal(harness.postedMessages[0].type, 'state/patch');
  assert.equal(harness.postedMessages[1].type, 'operation/status');
  assert.equal(harness.postedMessages[1].payload.message, 'Plan frozen.');
});

test('webview template setup syncs state before restoring Settings focus to the API key', async () => {
  const extensionPath = await createExtensionFixtureDir();
  const harness = createViewHarness();
  let hostState = createBootstrapState();
  const commandRegistry = {
    async execute(commandId, payload) {
      assert.equal(commandId, 'trainer.provider.useTemplate');
      hostState = { ...hostState, bootstrap: { ...hostState.bootstrap, connection: { ...hostState.bootstrap.connection, provider: { ...hostState.bootstrap.connection.provider, name: 'MiniMax' } } } };
      assert.deepEqual(payload, { templateLabel: 'MiniMax', skipPicker: true });
      return {
        ok: true,
        message: 'Provider template applied.',
        ui: { focusProviderApiKey: true },
      };
    },
  };
  const vscodeMock = createVscodeMock();
  const { WorkbenchSidebarController } = loadWithVscodeMock(bridgeModulePath, vscodeMock);
  const controller = new WorkbenchSidebarController(
    { extensionPath, extensionUri: { fsPath: extensionPath } },
    commandRegistry,
    () => hostState,
    { appendLine() {} },
  );

  await controller.resolveWebviewView(harness.view);
  harness.postedMessages.length = 0;

  await harness.dispatchMessage({
    type: 'command/execute',
    payload: {
      commandId: 'trainer.provider.useTemplate',
      payload: { templateLabel: 'MiniMax', skipPicker: true },
    },
  });
  await flushAsyncBridgeWork();

  assert.deepEqual(harness.postedMessages.map((message) => message.type), [
    'state/patch',
    'ui/restoreView',
    'operation/status',
  ]);
  assert.deepEqual(harness.postedMessages[1], {
    type: 'ui/restoreView',
    payload: { activeView: 'settings', focusProviderApiKey: true },
  });
});

test('cancelled resource commands only resync the view without showing an error', async () => {
  const extensionPath = await createExtensionFixtureDir();
  const harness = createViewHarness();
  const commandRegistry = {
    async execute() {
      return { ok: false, cancelled: true };
    },
  };
  const vscodeMock = createVscodeMock();
  const { WorkbenchSidebarController } = loadWithVscodeMock(bridgeModulePath, vscodeMock);
  const controller = new WorkbenchSidebarController(
    { extensionPath, extensionUri: { fsPath: extensionPath } },
    commandRegistry,
    () => createBootstrapState(),
    { appendLine() {} },
  );

  await controller.resolveWebviewView(harness.view);
  harness.postedMessages.length = 0;

  await harness.dispatchMessage({
    type: 'resource/upload',
    payload: { mode: 'files' },
  });
  await flushAsyncBridgeWork();

  assert.deepEqual(harness.postedMessages.map((message) => message.type), []);
});

test('resource mutations echo their operation id in success and failure status messages', async () => {
  const extensionPath = await createExtensionFixtureDir();
  const harness = createViewHarness();
  const commandCalls = [];
  const commandRegistry = {
    async execute(commandId, payload) {
      commandCalls.push({ commandId, payload });
      return { ok: false, message: 'Could not delete the selected resource.' };
    },
  };
  const vscodeMock = createVscodeMock();
  const { WorkbenchSidebarController } = loadWithVscodeMock(bridgeModulePath, vscodeMock);

  const controller = new WorkbenchSidebarController(
    { extensionPath, extensionUri: { fsPath: extensionPath } },
    commandRegistry,
    () => createBootstrapState(),
    { appendLine() {} },
  );

  await controller.resolveWebviewView(harness.view);
  harness.postedMessages.length = 0;

  await harness.dispatchMessage({
    type: 'command/execute',
    payload: {
      commandId: 'trainer.resource.delete',
      payload: {
        resourceIds: ['resource-1'],
        __trainerResourceOperationId: 'resource-operation-test-1',
      },
    },
  });
  await flushAsyncBridgeWork();

  assert.deepEqual(commandCalls, [
    {
      commandId: 'trainer.resource.delete',
      payload: {
        resourceIds: ['resource-1'],
        __trainerResourceOperationId: 'resource-operation-test-1',
      },
    },
  ]);
  assert.deepEqual(harness.postedMessages[0], {
    type: 'operation/status',
    payload: {
      tone: 'error',
      message: 'Could not delete the selected resource.',
      resourceOperation: {
        kind: 'delete',
        requestId: 'resource-operation-test-1',
      },
    },
  });
  assert.equal(harness.postedMessages.length, 1, 'unchanged state does not need another payload');
});

test('resource indexing echoes its operation id so the webview can release its busy state', async () => {
  const extensionPath = await createExtensionFixtureDir();
  const harness = createViewHarness();
  const vscodeMock = createVscodeMock();
  const { WorkbenchSidebarController } = loadWithVscodeMock(bridgeModulePath, vscodeMock);
  const controller = new WorkbenchSidebarController(
    { extensionPath, extensionUri: { fsPath: extensionPath } },
    {
      async execute() {
        return { ok: true, message: 'Resource index refreshed.' };
      },
    },
    () => createBootstrapState(),
    { appendLine() {} },
  );

  await controller.resolveWebviewView(harness.view);
  harness.postedMessages.length = 0;

  await harness.dispatchMessage({
    type: 'command/execute',
    payload: {
      commandId: 'trainer.resource.index',
      payload: { __trainerResourceOperationId: 'resource-index-bridge-1' },
    },
  });
  await flushAsyncBridgeWork();

  assert.deepEqual(harness.postedMessages[0], {
    type: 'operation/status',
    payload: {
      tone: 'success',
      message: 'Resource index refreshed.',
      resourceOperation: {
        kind: 'index',
        requestId: 'resource-index-bridge-1',
      },
    },
  });
  assert.equal(harness.postedMessages.length, 1, 'unchanged state does not need another payload');
});

test('resource search statuses echo their request id', async () => {
  const extensionPath = await createExtensionFixtureDir();
  const harness = createViewHarness();
  const vscodeMock = createVscodeMock();
  const { WorkbenchSidebarController } = loadWithVscodeMock(bridgeModulePath, vscodeMock);
  const controller = new WorkbenchSidebarController(
    { extensionPath, extensionUri: { fsPath: extensionPath } },
    {
      async execute() {
        return { ok: true, message: 'Found 1 ranked resource.' };
      },
    },
    () => createBootstrapState(),
    { appendLine() {} },
  );

  await controller.resolveWebviewView(harness.view);
  harness.postedMessages.length = 0;

  await harness.dispatchMessage({
    type: 'command/execute',
    payload: {
      commandId: 'trainer.resource.search',
      payload: {
        query: 'notes',
        requestId: 'resource-search-bridge-1',
      },
    },
  });
  await flushAsyncBridgeWork();

  assert.deepEqual(harness.postedMessages[0], {
    type: 'operation/status',
    payload: {
      tone: 'success',
      message: 'Found 1 ranked resource.',
      resourceOperation: {
        kind: 'search',
        requestId: 'resource-search-bridge-1',
      },
    },
  });
  assert.equal(harness.postedMessages.length, 1, 'unchanged state does not need another payload');
});

test('resource search failures echo their request id', async () => {
  const extensionPath = await createExtensionFixtureDir();
  const harness = createViewHarness();
  const vscodeMock = createVscodeMock();
  const { WorkbenchSidebarController } = loadWithVscodeMock(bridgeModulePath, vscodeMock);
  const controller = new WorkbenchSidebarController(
    { extensionPath, extensionUri: { fsPath: extensionPath } },
    {
      async execute() {
        return { ok: false, message: 'Workspace trust is required to search resources.' };
      },
    },
    () => createBootstrapState(),
    { appendLine() {} },
  );

  await controller.resolveWebviewView(harness.view);
  harness.postedMessages.length = 0;

  await harness.dispatchMessage({
    type: 'command/execute',
    payload: {
      commandId: 'trainer.resource.search',
      payload: {
        query: 'notes',
        requestId: 'resource-search-failure-1',
      },
    },
  });
  await flushAsyncBridgeWork();

  assert.deepEqual(harness.postedMessages[0], {
    type: 'operation/status',
    payload: {
      tone: 'error',
      message: 'Workspace trust is required to search resources.',
      resourceOperation: {
        kind: 'search',
        requestId: 'resource-search-failure-1',
      },
    },
  });
});

test('training persistence acknowledgement follows the reconciled state snapshot', async () => {
  const extensionPath = await createExtensionFixtureDir();
  const harness = createViewHarness();
  const vscodeMock = createVscodeMock();
  const { WorkbenchSidebarController } = loadWithVscodeMock(bridgeModulePath, vscodeMock);
  let revision = 0;
  const controller = new WorkbenchSidebarController(
    { extensionPath, extensionUri: { fsPath: extensionPath } },
    {
      async execute(commandId, payload) {
        assert.equal(commandId, 'trainer.training.flashcardAnswer');
        assert.equal(payload.cardId, 'card-1');
        assert.equal(payload.learnerAnswer, 'The route validates input first.');
        revision += 1;
        return { ok: true, message: 'Flashcard answer recorded.' };
      },
    },
    () => {
      const state = createBootstrapState();
      state.bootstrap.memory.currentFocus = `revision-${revision}`;
      return state;
    },
    { appendLine() {} },
  );

  await controller.resolveWebviewView(harness.view);
  harness.postedMessages.length = 0;

  await harness.dispatchMessage({
    type: 'command/execute',
    payload: {
      commandId: 'trainer.training.flashcardAnswer',
      payload: {
        cardId: 'card-1',
        learnerAnswer: 'The route validates input first.',
        __trainerTrainingPersistenceId: 'training-persistence-bridge-1',
      },
    },
  });
  await flushAsyncBridgeWork();

  assert.equal(harness.postedMessages[0].type, 'state/patch');
  assert.equal(harness.postedMessages[0].payload.memory.currentFocus, 'revision-1');
  assert.deepEqual(harness.postedMessages[1], {
    type: 'training/persistenceAck',
    payload: {
      requestId: 'training-persistence-bridge-1',
      commandId: 'trainer.training.flashcardAnswer',
      ok: true,
    },
  });
  assert.deepEqual(harness.postedMessages[2], {
    type: 'operation/status',
    payload: {
      tone: 'success',
      message: 'Flashcard answer recorded.',
    },
  });
});

test('failed training persistence acknowledgement stays failed after state reconciliation', async () => {
  const extensionPath = await createExtensionFixtureDir();
  const harness = createViewHarness();
  const vscodeMock = createVscodeMock();
  const { WorkbenchSidebarController } = loadWithVscodeMock(bridgeModulePath, vscodeMock);
  const controller = new WorkbenchSidebarController(
    { extensionPath, extensionUri: { fsPath: extensionPath } },
    {
      async execute() {
        return { ok: false, message: 'The training handoff is not ready to return.' };
      },
    },
    () => createBootstrapState(),
    { appendLine() {} },
  );

  await controller.resolveWebviewView(harness.view);
  harness.postedMessages.length = 0;

  await harness.dispatchMessage({
    type: 'command/execute',
    payload: {
      commandId: 'trainer.training.return',
      payload: {
        cardId: 'card-1',
        handoffId: 'handoff-1',
        __trainerTrainingPersistenceId: 'training-persistence-bridge-failure-1',
      },
    },
  });
  await flushAsyncBridgeWork();

  assert.equal(controller.getDebugSnapshot().stateSync.status, 'current');
  assert.deepEqual(harness.postedMessages[0], {
    type: 'training/persistenceAck',
    payload: {
      requestId: 'training-persistence-bridge-failure-1',
      commandId: 'trainer.training.return',
      ok: false,
      message: 'The training handoff is not ready to return.',
    },
  });
  assert.deepEqual(harness.postedMessages[1], {
    type: 'operation/status',
    payload: {
      tone: 'error',
      message: 'The training handoff is not ready to return.',
    },
  });
});

test('resource command exceptions return a correlated safe failure status', async () => {
  const extensionPath = await createExtensionFixtureDir();
  const harness = createViewHarness();
  const vscodeMock = createVscodeMock();
  const { WorkbenchSidebarController } = loadWithVscodeMock(bridgeModulePath, vscodeMock);
  const controller = new WorkbenchSidebarController(
    { extensionPath, extensionUri: { fsPath: extensionPath } },
    {
      async execute() {
        throw new Error('F:\\private\\outside-resource.md');
      },
    },
    () => createBootstrapState(),
    { appendLine() {} },
  );

  await controller.resolveWebviewView(harness.view);
  harness.postedMessages.length = 0;

  await harness.dispatchMessage({
    type: 'command/execute',
    payload: {
      commandId: 'trainer.resource.delete',
      payload: {
        resourceIds: ['resource-1'],
        __trainerResourceOperationId: 'resource-operation-exception-1',
      },
    },
  });
  await flushAsyncBridgeWork();

  assert.deepEqual(harness.postedMessages[0], {
    type: 'operation/status',
    payload: {
      tone: 'error',
      message: 'Trainer could not complete this action. Try again.',
      resourceOperation: {
        kind: 'delete',
        requestId: 'resource-operation-exception-1',
      },
    },
  });
  assert.equal(harness.postedMessages.length, 1, 'unchanged state does not need another payload');
  assert.doesNotMatch(JSON.stringify(harness.postedMessages[0]), /private|outside-resource/);
});

test('resource delete and restore messages reach the sidecar and return reconciled snapshots', async () => {
  const extensionPath = await createExtensionFixtureDir();
  const harness = createViewHarness();
  const sidecarCalls = [];
  const workspaceId = 'F:\\trainer\\workspace-a';
  const resource = {
    id: 'resource-1',
    title: 'Notes',
    kind: 'markdown',
    status: 'ready',
    summary: 'Coach notes',
    source: 'F:\\trainer\\notes.md',
    sandboxPath: 'F:\\trainer\\sandboxes\\workspace-a\\notes.md',
  };
  let deleted = false;
  let hostState = createBootstrapState();
  hostState.workspace = { ...hostState.workspace, workspaceFolder: workspaceId };
  hostState.bootstrap.resources = [resource];
  hostState.bootstrap.deletedResources = [];
  hostState.bootstrap.memory = {
    ...hostState.bootstrap.memory,
    selectedResourceDetail: resource,
  };

  const vscodeMock = createVscodeMock({
    commands: {
      registerCommand() {
        return { dispose() {} };
      },
    },
  });
  const { CommandRegistry } = loadWithVscodeMock(commandRegistryModulePath, vscodeMock);
  const { deleteResourceCommand, restoreResourceCommand } = loadWithVscodeMock(
    resourceCommandsModulePath,
    vscodeMock,
  );
  let controller;
  const resourceContext = {
    workbench: {
      async syncState() {
        await controller.syncState();
      },
      resolveWebviewUriForPath() {
        return undefined;
      },
    },
    trainerWorkspace: {
      getRoot() {
        return workspaceId;
      },
    },
    trustGuard: {
      async ensureTrusted() {
        return true;
      },
    },
    sidecarManager: {
      async ensureRunning() {
        return { lifecycle: 'ready', port: 8765 };
      },
    },
    sidecarClient: {
      async postJson(port, requestPath, body) {
        sidecarCalls.push({ method: 'POST', port, requestPath, body });
        if (requestPath === '/v1/library/resources/delete') {
          deleted = true;
          return { removed: true, detail: 'Resource moved to Trash.' };
        }
        if (requestPath === '/v1/library/resources/restore') {
          deleted = false;
          return {
            restored: true,
            resource: {
              id: body.resource_id,
              kind: 'markdown',
              name: 'Notes',
              source: resource.source,
              parse_status: 'ready',
              index_status: 'ready',
              sandbox_path: resource.sandboxPath,
            },
            sandbox_state: {
              root_path: workspaceId,
              sandbox_root_path: 'F:\\trainer\\workspace-a\\.trainer\\resources\\workspace-a',
              ready: true,
              nodes: [],
            },
          };
        }
        throw new Error(`Unexpected resource mutation route: ${requestPath}`);
      },
      async getJson(port, requestPath) {
        sidecarCalls.push({ method: 'GET', port, requestPath });
        if (requestPath.startsWith('/memory/summary?')) {
          return { memory: { resources: deleted ? [] : [resource] } };
        }
        if (requestPath.startsWith('/v1/library/trash?')) {
          return {
            workspace_id: workspaceId,
            items: deleted
              ? [{ resource_id: resource.id, title: resource.title, recoverable: true }]
              : [],
          };
        }
        throw new Error(`Unexpected resource query route: ${requestPath}`);
      },
    },
    getHostState() {
      return hostState;
    },
    getSessionId() {
      return 'session-1';
    },
    async patchWorkbenchData(patch) {
      hostState = patchHostState(hostState, patch);
    },
  };
  const registry = new CommandRegistry({ appendLine() {} });
  registry.setContext(resourceContext);
  const extensionContext = { subscriptions: [] };
  registry.register(extensionContext, 'trainer.resource.delete', deleteResourceCommand);
  registry.register(extensionContext, 'trainer.resource.restore', restoreResourceCommand);
  const { WorkbenchSidebarController } = loadWithVscodeMock(bridgeModulePath, vscodeMock);
  controller = new WorkbenchSidebarController(
    { extensionPath, extensionUri: { fsPath: extensionPath } },
    registry,
    () => hostState,
    { appendLine() {} },
  );

  await controller.resolveWebviewView(harness.view);
  harness.postedMessages.length = 0;

  await harness.dispatchMessage({
    type: 'command/execute',
    payload: {
      commandId: 'trainer.resource.delete',
      payload: { resourceIds: [resource.id], __trainerResourceOperationId: 'resource-delete-1' },
    },
  });
  await flushAsyncBridgeWork();
  await flushAsyncBridgeWork();

  const deleteStatus = harness.postedMessages.find(
    (message) =>
      message.type === 'operation/status' &&
      message.payload.resourceOperation?.kind === 'delete' &&
      message.payload.resourceOperation?.requestId === 'resource-delete-1',
  );
  const deleteSnapshot = harness.postedMessages.find(
    (message) =>
      message.type === 'state/patch' &&
      message.payload.resources.length === 0 &&
      message.payload.deletedResources?.some((item) => item.resourceId === resource.id),
  );
  assert.equal(deleteStatus?.payload.tone, 'success', deleteStatus?.payload.message);
  assert.match(deleteStatus?.payload.message ?? '', /Deleted 1 resource\./);
  assert.ok(deleteSnapshot, 'the delete must return a Trash-backed state patch');

  await harness.dispatchMessage({
    type: 'command/execute',
    payload: {
      commandId: 'trainer.resource.restore',
      payload: { resourceIds: [resource.id], __trainerResourceOperationId: 'resource-restore-1' },
    },
  });
  await flushAsyncBridgeWork();
  await flushAsyncBridgeWork();

  const restoreStatus = harness.postedMessages.find(
    (message) =>
      message.type === 'operation/status' &&
      message.payload.resourceOperation?.kind === 'restore' &&
      message.payload.resourceOperation?.requestId === 'resource-restore-1',
  );
  const restoredSnapshot = [...harness.postedMessages]
    .reverse()
    .find((message) => message.type === 'state/patch');
  assert.equal(restoreStatus?.payload.tone, 'success', restoreStatus?.payload.message);
  assert.match(restoreStatus?.payload.message ?? '', /Restored 1 resource\./);
  assert.equal(restoredSnapshot?.payload.resources.some((item) => item.id === resource.id), true);
  assert.deepEqual(restoredSnapshot?.payload.deletedResources, []);

  assert.deepEqual(
    sidecarCalls.filter((call) => call.method === 'POST'),
    [
      {
        method: 'POST',
        port: 8765,
        requestPath: '/v1/library/resources/delete',
        body: { session_id: 'session-1', workspace_id: workspaceId, resource_id: resource.id },
      },
      {
        method: 'POST',
        port: 8765,
        requestPath: '/v1/library/resources/restore',
        body: { session_id: 'session-1', workspace_id: workspaceId, resource_id: resource.id },
      },
    ],
  );
  registry.dispose();
});

test('sidebar view re-asserts the text-free title whenever it becomes visible', async () => {
  const extensionPath = await createExtensionFixtureDir();
  const harness = createViewHarness();
  const vscodeMock = createVscodeMock();
  const { WorkbenchSidebarController } = loadWithVscodeMock(bridgeModulePath, vscodeMock);
  const controller = new WorkbenchSidebarController(
    { extensionPath, extensionUri: { fsPath: extensionPath } },
    { async execute() { return { ok: true, message: 'noop' }; } },
    () => createBootstrapState(),
    { appendLine() {} },
  );

  await controller.resolveWebviewView(harness.view);
  // VS Code keeps the manifest view name as the default title; a re-resolve
  // (view moved/rebuilt) would surface it again, so the visibility handler
  // re-asserts the empty title instead of relying on resolve alone.
  assert.equal(harness.view.title, '');
  harness.view.title = ' ';
  harness.triggerVisibility(true);
  await sleep(320);
  await flushAsyncBridgeWork();

  assert.equal(harness.view.title, '');
  controller.dispose();
});

test('debug snapshot keeps the latest restore payload and outbound message types', async () => {  const extensionPath = await createExtensionFixtureDir();
  const harness = createViewHarness();
  const vscodeMock = createVscodeMock();
  const { WorkbenchSidebarController } = loadWithVscodeMock(bridgeModulePath, vscodeMock);

  const controller = new WorkbenchSidebarController(
    { extensionPath, extensionUri: { fsPath: extensionPath } },
    { async execute() { return { ok: true, message: 'noop' }; } },
    () => createBootstrapState(),
    { appendLine() {} },
  );

  await controller.resolveWebviewView(harness.view);
  // The view title bar stays text-free; identity lives in the in-webview
  // session header (Trainer <workspace>).
  assert.equal(harness.view.title, '');
  await controller.postMessage({
    type: 'ui/restoreView',
    payload: {
      sessionId: 'session-2',
      activeView: 'coach',
      trainingSubmode: 'review',
    },
  });
  await controller.postMessage({
    type: 'operation/status',
    payload: { tone: 'success', message: 'Trainer restored the current view.' },
  });
  await harness.dispatchMessage({
    type: 'debug/visibleFacts',
    payload: {
      activeView: 'training',
      training: {
        surface: 'training',
        activeView: 'training',
        restoreKind: 'next_hop',
        visibleTitle: 'Next hop restored',
      },
    },
  });

  const snapshot = controller.getDebugSnapshot();
  assert.equal(snapshot.bootstrapNonce >= 1, true);
  assert.equal(snapshot.viewVisible, true);
  assert.equal(snapshot.lastPostedMessageType, 'operation/status');
  assert.deepEqual(snapshot.recentOutboundMessageTypes.slice(-3), [
    'bootstrap',
    'ui/restoreView',
    'operation/status',
  ]);
  assert.deepEqual(snapshot.lastRestorePayload, {
    sessionId: 'session-2',
    activeView: 'coach',
    trainingSubmode: 'review',
  });
  assert.deepEqual(snapshot.lastOperationStatusPayload, {
    tone: 'success',
    message: 'Trainer restored the current view.',
  });
  assert.deepEqual(snapshot.lastVisibleFactsPayload, {
    activeView: 'training',
    training: {
      surface: 'training',
      activeView: 'training',
      restoreKind: 'next_hop',
      visibleTitle: 'Next hop restored',
    },
  });
});

test('queued restore is replayed after a webview reports ready', async () => {
  const extensionPath = await createExtensionFixtureDir();
  const harness = createViewHarness();
  const vscodeMock = createVscodeMock();
  const { WorkbenchSidebarController } = loadWithVscodeMock(bridgeModulePath, vscodeMock);
  const controller = new WorkbenchSidebarController(
    { extensionPath, extensionUri: { fsPath: extensionPath } },
    { async execute() { return { ok: true, message: 'noop' }; } },
    () => createBootstrapState(),
    { appendLine() {} },
  );
  const payload = {
    activeView: 'training',
    trainingRestoreTarget: 'next_hop',
    trainingCardId: 'card-restore-1',
  };

  await controller.resolveWebviewView(harness.view);
  await controller.postMessage({ type: 'ui/restoreView', payload });
  await harness.dispatchMessage({ type: 'webview/ready' });
  await flushAsyncBridgeWork();

  const restores = harness.postedMessages.filter((message) => message.type === 'ui/restoreView');
  assert.equal(restores.length, 2);
  assert.deepEqual(restores.at(-1).payload, payload);
});

test('unknown webview messages are logged to the output channel', async () => {
  const extensionPath = await createExtensionFixtureDir();
  const harness = createViewHarness();
  const outputLines = [];
  const vscodeMock = createVscodeMock();
  const { WorkbenchSidebarController } = loadWithVscodeMock(bridgeModulePath, vscodeMock);

  const controller = new WorkbenchSidebarController(
    { extensionPath, extensionUri: { fsPath: extensionPath } },
    { async execute() { return { ok: true, message: 'noop' }; } },
    () => createBootstrapState(),
    { appendLine(line) { outputLines.push(line); } },
  );

  await controller.resolveWebviewView(harness.view);

  await harness.dispatchMessage({ type: 'unknown/message' });
  await flushAsyncBridgeWork();

  assert.match(outputLines.at(-1), /\[webview\] Unknown message:/);
});

test('host logs redact api keys from unknown messages and debug errors', async () => {
  const extensionPath = await createExtensionFixtureDir();
  const harness = createViewHarness();
  const outputLines = [];
  const vscodeMock = createVscodeMock();
  const { WorkbenchSidebarController } = loadWithVscodeMock(bridgeModulePath, vscodeMock);
  const leakKey = 'sk-test-not-a-real-key-aaaaaaaa';

  const controller = new WorkbenchSidebarController(
    { extensionPath, extensionUri: { fsPath: extensionPath } },
    { async execute() { return { ok: true, message: 'noop' }; } },
    () => createBootstrapState(),
    { appendLine(line) { outputLines.push(line); } },
  );

  await controller.resolveWebviewView(harness.view);
  outputLines.length = 0;

  await harness.dispatchMessage({
    type: 'unknown/leak',
    payload: { apiKey: leakKey, authorization: `Bearer ${leakKey}` },
  });
  await flushAsyncBridgeWork();
  assert.match(outputLines.at(-1), /\[webview\] Unknown message:/);
  assert.doesNotMatch(outputLines.at(-1), /sk-test-not-a-real-key-aaaaaaaa/);

  outputLines.length = 0;
  await harness.dispatchMessage({
    type: 'debug/error',
    payload: {
      source: 'privacy',
      message: `failed with ${leakKey}`,
      stack: `Error: api_key=${leakKey}`,
    },
  });
  await flushAsyncBridgeWork();
  assert.match(outputLines.at(-1), /\[webview:privacy\]/);
  assert.doesNotMatch(outputLines.join('\n'), /sk-test-not-a-real-key-aaaaaaaa/);
});

test('resource training handoff waits for state sync and only reports the selected generated card as ready', async () => {
  const extensionPath = await createExtensionFixtureDir();
  const harness = createViewHarness();
  const commandCalls = [];
  let hostState = createBootstrapState();
  const vscodeMock = createVscodeMock();
  const { WorkbenchSidebarController } = loadWithVscodeMock(bridgeModulePath, vscodeMock);
  const controller = new WorkbenchSidebarController(
    { extensionPath, extensionUri: { fsPath: extensionPath } },
    {
      async execute(commandId, payload) {
        commandCalls.push({ commandId, payload });
        hostState = { ...hostState, bootstrap: { ...hostState.bootstrap, workspaceTrainingState: { selectedCardId: 'card-from-resource', selectedCardType: 'flash', selectedCardStatus: 'active' } } };
        return {
          ok: true,
          data: {
            success: true,
            generatedCardId: 'card-from-resource',
            selectedCardId: 'card-from-resource',
          },
        };
      },
    },
    () => hostState,
    { appendLine() {} },
  );

  await controller.resolveWebviewView(harness.view);
  harness.postedMessages.length = 0;
  await harness.dispatchMessage({
    type: 'command/execute',
    payload: {
      commandId: 'trainer.training.generateCard',
      payload: {
        source: 'resource_knowledge',
        cardType: 'flash',
        resourceId: 'resource-42',
        __trainerResourceTrainingHandoffId: 'resource-training-bridge-1',
      },
    },
  });
  await flushAsyncBridgeWork();

  assert.deepEqual(commandCalls, [
    {
      commandId: 'trainer.training.generateCard',
      payload: {
        source: 'resource_knowledge',
        cardType: 'flash',
        resourceId: 'resource-42',
        __trainerResourceTrainingHandoffId: 'resource-training-bridge-1',
      },
    },
  ]);
  assert.deepEqual(harness.postedMessages.map((message) => message.type), [
    'state/patch',
    'training/resourceHandoff',
  ]);
  assert.deepEqual(harness.postedMessages[1], {
    type: 'training/resourceHandoff',
    payload: {
      requestId: 'resource-training-bridge-1',
      resourceId: 'resource-42',
      outcome: 'ready',
      generatedCardId: 'card-from-resource',
      selectedCardId: 'card-from-resource',
    },
  });
});

test('resource training handoff stays in Resources when a different card is active', async () => {
  const extensionPath = await createExtensionFixtureDir();
  const harness = createViewHarness();
  const vscodeMock = createVscodeMock();
  const { WorkbenchSidebarController } = loadWithVscodeMock(bridgeModulePath, vscodeMock);
  const controller = new WorkbenchSidebarController(
    { extensionPath, extensionUri: { fsPath: extensionPath } },
    {
      async execute() {
        return {
          ok: true,
          data: {
            success: true,
            generatedCardId: 'generated-card',
            selectedCardId: 'already-active-card',
          },
        };
      },
    },
    () => createBootstrapState(),
    { appendLine() {} },
  );

  await controller.resolveWebviewView(harness.view);
  harness.postedMessages.length = 0;
  await harness.dispatchMessage({
    type: 'command/execute',
    payload: {
      commandId: 'trainer.training.generateCard',
      payload: {
        resourceId: 'resource-42',
        __trainerResourceTrainingHandoffId: 'resource-training-bridge-2',
      },
    },
  });
  await flushAsyncBridgeWork();

  assert.equal(harness.postedMessages.at(-1).type, 'training/resourceHandoff');
  assert.equal(harness.postedMessages.at(-1).payload.outcome, 'not-current');
  assert.equal(harness.postedMessages.some((message) => message.type === 'operation/status'), false);
});

test('resource training handoff returns a linked failure when generation throws', async () => {
  const extensionPath = await createExtensionFixtureDir();
  const harness = createViewHarness();
  const vscodeMock = createVscodeMock();
  const { WorkbenchSidebarController } = loadWithVscodeMock(bridgeModulePath, vscodeMock);
  const controller = new WorkbenchSidebarController(
    { extensionPath, extensionUri: { fsPath: extensionPath } },
    {
      async execute() {
        throw new Error('sidecar unavailable');
      },
    },
    () => createBootstrapState(),
    { appendLine() {} },
  );

  await controller.resolveWebviewView(harness.view);
  harness.postedMessages.length = 0;
  await harness.dispatchMessage({
    type: 'command/execute',
    payload: {
      commandId: 'trainer.training.generateCard',
      payload: {
        resourceId: 'resource-42',
        __trainerResourceTrainingHandoffId: 'resource-training-bridge-3',
      },
    },
  });
  await flushAsyncBridgeWork();

  assert.equal(harness.postedMessages.at(-1).type, 'training/resourceHandoff');
  assert.equal(harness.postedMessages.at(-1).payload.outcome, 'failed');
  assert.equal(harness.postedMessages.at(-1).payload.reason, 'connection');
  assert.equal(harness.postedMessages.some((message) => message.type === 'operation/status'), false);
});

test('a resource training handoff still settles when the operation scope moved under the command', async () => {
  // The receipt is what releases the composer's pending promise. A scope that
  // moved while the card was being generated must not swallow it: without the
  // frame the learner waits out the full handoff timeout and is then told the
  // practice was not generated, for a card the sidecar did mint.
  const extensionPath = await createExtensionFixtureDir();
  const harness = createViewHarness();
  let hostState = createBootstrapState();
  let finish;
  const result = new Promise(resolve => { finish = resolve; });
  const { WorkbenchSidebarController } = loadWithVscodeMock(bridgeModulePath, createVscodeMock());
  const controller = new WorkbenchSidebarController(
    { extensionPath, extensionUri: { fsPath: extensionPath } },
    { async execute() { return result; } },
    () => hostState,
    { appendLine() {} },
  );
  await controller.resolveWebviewView(harness.view);
  await flushAsyncBridgeWork();
  const sync = harness.postedMessages.find(message => message.sync).sync;
  const message = {
    type: 'command/execute',
    payload: {
      commandId: 'trainer.training.generateCard',
      payload: {
        source: 'resource_knowledge',
        cardType: 'practice',
        resourceId: 'resource-42',
        __trainerResourceTrainingHandoffId: 'resource-training-bridge-scope',
      },
    },
    operation: {
      requestId: 'request-handoff-scope-moved',
      generation: sync.generation,
      revision: sync.revision,
      workspaceId: sync.workspaceId,
      sessionId: sync.sessionId,
    },
  };
  harness.postedMessages.length = 0;
  const executing = harness.dispatchMessage(message);
  await flushAsyncBridgeWork();
  hostState = { ...hostState, sessionId: 'new-session' };
  await controller.syncState();
  await flushAsyncBridgeWork();
  harness.postedMessages.length = 0;
  finish({
    ok: true,
    data: { success: true, generatedCardId: 'card-from-resource', selectedCardId: '' },
  });
  await executing;
  await flushAsyncBridgeWork();

  const handoff = harness.postedMessages.find(item => item.type === 'training/resourceHandoff');
  assert.ok(
    handoff,
    `the handoff receipt has to settle the learner promise: ${JSON.stringify(harness.postedMessages.map(item => item.type))}`,
  );
  assert.equal(handoff.payload.requestId, 'resource-training-bridge-scope');
  assert.equal(handoff.payload.resourceId, 'resource-42');
  assert.equal(handoff.payload.outcome, 'ready');
  controller.dispose();
});
