'use strict';

// The webview drops any frame stamped with a request issued against another
// conversation (useWorkbenchState.applyHostMessage). A request that moves the
// UI to another conversation itself — a side question on a branch, or a
// conversation opened from the history drawer — must be stamped with the
// conversation it moved to from then on, or its own reply is dropped.
//
// These drive the real WorkbenchSidebarController and the real commands with a
// mocked sidecar, then replay the webview's rule on what the host posted. The
// browser preview bypasses both, which is how the branch feature passed its
// e2e while showing nothing in VS Code.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');

const { loadWithVscodeMock } = require('./helpers/loadWithVscodeMock');

const extensionRoot = path.resolve(__dirname, '..');
const bridgePath = path.join(extensionRoot, 'dist', 'extension', 'src', 'host', 'webviewHostController.js');
const registryPath = path.join(extensionRoot, 'dist', 'extension', 'src', 'core', 'commandRegistry.js');
const sessionPath = path.join(extensionRoot, 'dist', 'extension', 'src', 'commands', 'sessionCommands.js');
const { patchHostState } = require(path.join(extensionRoot, 'dist', 'extension', 'src', 'core', 'workbenchData.js'));
const {
  operationMatchesWebviewScope,
  appliedWebviewSyncCursor,
} = require(path.join(extensionRoot, 'dist', 'shared', 'src', 'webviewSync.js'));

const CAPS = { chat: true, responses: true, vision: false, embeddings: false, tools: false, jsonSchema: false, streaming: true };
const MAIN = 'session-main';
const OTHER = 'session-other';
const BRANCH = 'session-branch';
const SEND = 'trainer.session.sendStreamMessage';
const ACTIVATE = 'trainer.session.activateSession';

function baseState() {
  return {
    provider: { name: 'Local Compatible', baseUrl: 'http://localhost:1234/v1', apiKeyRef: 'secret:x', model: 'demo-model', capabilities: CAPS },
    providerApiKeyConfigured: true,
    sidecar: { lifecycle: 'ready', host: '127.0.0.1', port: 34891, canStart: true },
    workspace: { trusted: true, workspaceFolder: 'trainer', remoteName: '' },
    sessionId: MAIN,
    streamingState: { isStreaming: false },
    bootstrap: {
      workspaceName: 'trainer', sessionLabel: 'Session 1',
      connection: { state: 'connected', provider: { name: 'Local Compatible', model: 'demo-model', capabilities: CAPS } },
      liveContext: { activeFile: 'a.ts', activeLanguageId: 'typescript', diagnosticsSummary: '', documentVersion: 1 },
      profile: { learnerName: 'You', goals: [], weeklyHours: 4, preferredStyle: 'Coach first', answerPolicy: 'coach-first', focusAreas: [] },
      plan: { id: 'plan-1', title: 'Plan', frozen: false, cadence: '', summary: '', stages: [] },
      task: { id: 'task-1', title: 'T', description: 'd', constraints: [], acceptanceCriteria: [], nextActionLabel: 'x' },
      evaluation: { headline: 'n', summary: 'Pending', passRate: 0, updatedAt: 'Now', checks: [], nextStep: 's' },
      memory: { currentFocus: 'f', weakSpots: [], recentWins: [], reviewSummary: 'Ready', dueReviews: [] },
      resources: [], commands: [],
      conversation: [
        { id: 'message-1', role: 'user', body: 'q', timestamp: '09:00' },
        { id: 'message-2', role: 'assistant', author: 'Trainer', body: 'a', timestamp: '09:01' },
      ],
      providerConfig: {
        configured: true, name: 'Local Compatible', baseUrl: 'http://localhost:1234/v1', model: 'demo-model', apiKeyConfigured: true,
        capabilities: CAPS, availableModels: ['demo-model'], resolvedModel: 'demo-model', modelListStatus: 'ready',
        lastTestResult: {
          ok: true, status: 'connected', detail: 'ok', checkedAt: new Date().toISOString(),
          providerName: 'Local Compatible', baseUrl: 'http://localhost:1234/v1', model: 'demo-model',
          capabilityEvidence: [{ name: 'streaming', declared: true, observed: true, state: 'verified' }],
          streamingReady: true, streamProbeStatus: 'verified',
        },
      },
      streamingState: { isStreaming: false },
    },
  };
}

/** A rendered webview: it acknowledges every state message as applied. */
function viewHarness() {
  const posted = [];
  let onMessage = () => {};
  const view = {
    visible: true,
    webview: {
      html: '', options: undefined, cspSource: 'vscode-webview://view',
      async postMessage(message) {
        // A snapshot, as a real webview serialises the frame when it is posted.
        posted.push(structuredClone(message));
        if (message.sync) {
          queueMicrotask(() => onMessage({ type: 'state/ack', payload: { ...message.sync, status: 'applied', appliedRevision: message.sync.revision } }));
        }
        return true;
      },
      onDidReceiveMessage(handler) { onMessage = handler; return { dispose() {} }; },
      asWebviewUri(uri) { return { toString() { return `webview-resource:${String(uri.fsPath).replace(/\\/g, '/')}`; } }; },
    },
    onDidDispose() { return { dispose() {} }; },
    onDidChangeVisibility() { return { dispose() {} }; },
    dispose() {},
  };
  return { view, posted, dispatch: (message) => onMessage(message) };
}

async function fixtureDir() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'trainer-adoption-scope-'));
  const dist = path.join(root, 'webview', 'dist');
  await fs.mkdir(path.join(dist, 'assets'), { recursive: true });
  await fs.copyFile(path.join(extensionRoot, 'tests', 'fixtures', 'webview-index.html'), path.join(dist, 'index.html'));
  await fs.writeFile(path.join(dist, 'assets', 'index.js'), 'console.log("fixture");\n', 'utf8');
  await fs.writeFile(path.join(dist, 'assets', 'index.css'), 'body{}\n', 'utf8');
  return root;
}

/** What the webview keeps of what the host posted, in order (applyHostMessage's scope rule). */
function replayWebviewRule(posted, cursorBefore) {
  let cursor = cursorBefore;
  const kept = [];
  const dropped = [];
  for (const message of posted) {
    if (message.sync) cursor = appliedWebviewSyncCursor(message.sync);
    const scope = message.scope;
    const scopeStale = Boolean(scope) && (
      scope.generation !== cursor.generation || scope.workspaceId !== cursor.workspaceId || scope.sessionId !== cursor.sessionId
    );
    const operationStale = Boolean(message.operation) && !operationMatchesWebviewScope(message.operation, cursor);
    (scopeStale || operationStale ? dropped : kept).push(message.type);
  }
  return { kept, dropped, cursor };
}

async function openSidebar(context) {
  const extensionPath = await fixtureDir();
  const harness = viewHarness();
  const vscodeMock = {
    Uri: { file(p) { return { fsPath: p, toString() { return `file://${String(p).replace(/\\/g, '/')}`; } }; } },
    commands: { async executeCommand() {}, registerCommand() { return { dispose() {} }; } },
  };
  const { WorkbenchSidebarController } = loadWithVscodeMock(bridgePath, vscodeMock);
  const { CommandRegistry } = loadWithVscodeMock(registryPath, vscodeMock);
  const commands = loadWithVscodeMock(sessionPath, vscodeMock);
  const output = { appendLine() {} };
  const registry = new CommandRegistry(output);
  registry.register({ subscriptions: [] }, SEND, (ctx, payload) => commands.sendStreamMessageCommand(ctx, payload));
  registry.register({ subscriptions: [] }, ACTIVATE, (ctx, payload) => commands.activateCoachSessionCommand(ctx, payload));
  registry.setContext(context);
  const controller = new WorkbenchSidebarController(
    { extensionPath, extensionUri: { fsPath: extensionPath } }, registry, context.getHostState, output,
  );
  context.workbench = {
    show: () => controller.show(),
    syncState: () => controller.syncState(),
    postMessage: (message) => controller.postMessage(message),
    adoptOperationScope: () => controller.adoptOperationScope(),
  };

  await controller.resolveWebviewView(harness.view);
  await harness.dispatch({ type: 'webview/ready' });
  await new Promise((resolve) => setImmediate(resolve));
  await new Promise((resolve) => setImmediate(resolve));
  const cursor = appliedWebviewSyncCursor(harness.posted.filter((message) => message.sync).at(-1).sync);
  harness.posted.length = 0;
  return { harness, cursor };
}

/** A command context over an in-memory host state and a sidecar that answers three routes. */
function createContext({ sidecar }) {
  let hostState = baseState();
  const context = {
    outputChannel: { appendLine() {} },
    extensionContext: { globalState: { async update() {} }, workspaceState: { async update() {} } },
    sidecarManager: { ensureRunning: async () => ({ lifecycle: 'ready', port: 34891 }), getStatus: () => ({ lifecycle: 'ready', port: 34891 }) },
    trainerWorkspace: { getRoot() { return 'trainer-workspace'; } },
    providerStore: {
      getConfig() { return { name: 'Local Compatible', baseUrl: 'http://localhost:1234/v1', model: 'demo-model' }; },
      async getApiKey() { return 'sk-test'; },
      getLastTestResult() { return hostState.bootstrap.providerConfig.lastTestResult; },
      getModelCache() { return undefined; }, isModelCacheFresh() { return false; }, isModelCacheCompatible() { return false; },
      async saveModelCache() {}, async saveLastTestResult() {}, async clearLastTestResult() {},
    },
    trustGuard: { async ensureTrusted() { return true; }, async refreshSnapshot() {}, getLastActiveEditor() { return undefined; } },
    workbench: null,
    patchWorkbenchData: async (patch) => { hostState = patchHostState(hostState, patch); },
    getHostState: () => hostState,
    getStreamingState: () => hostState.streamingState,
    setStreamingState: async (state) => { hostState = { ...hostState, streamingState: state, bootstrap: { ...hostState.bootstrap, streamingState: state } }; },
    getSessionId: () => hostState.sessionId,
    setSessionId: async (id) => { hostState = { ...hostState, sessionId: id }; },
    sidecarClient: {
      async postJson(port, requestPath, body) {
        const reply = sidecar.post?.[requestPath];
        if (reply) return typeof reply === 'function' ? reply(body) : reply;
        throw new Error(`Unexpected POST ${requestPath}`);
      },
      async getJson(port, requestPath) { throw new Error(`Unexpected GET ${requestPath}`); },
      // One visible chunk; the transport then ends without a completion event.
      async *fetchSSE() { yield { event: 'chunk', data: JSON.stringify({ chunk: '答案' }) }; },
    },
  };
  return context;
}

const CONVERSATION = [
  { id: 'message-1', role: 'user', content: 'q' },
  { id: 'message-2', role: 'assistant', content: 'a' },
];
const SNAPSHOT = { messages: CONVERSATION, memory: {}, plan: { id: 'plan-1', title: 'Plan', frozen: false, stages: [] } };

async function dispatchAsWebview(harness, cursor, message) {
  await harness.dispatch({
    ...message,
    operation: {
      generation: cursor.generation, workspaceId: cursor.workspaceId, sessionId: cursor.sessionId, revision: cursor.revision,
      commandId: message.payload.commandId ?? SEND, requestId: `webview-${Math.random().toString(36).slice(2, 8)}`,
    },
  });
  await new Promise((resolve) => setTimeout(resolve, 400));
  await new Promise((resolve) => setImmediate(resolve));
}

test('a side question streams into the branch it opened', async () => {
  const context = createContext({
    sidecar: { post: { '/v1/coach/sessions/fork': { session_id: BRANCH, workspace_id: 'ws', snapshot: SNAPSHOT } } },
  });
  const { harness, cursor } = await openSidebar(context);

  await dispatchAsWebview(harness, cursor, {
    type: 'session/sendStreamMessage',
    payload: { text: '那这里的默认值呢？', stream: true, includeCurrentFile: false, branchFrom: { anchorMessageId: 'message-2' } },
  });

  const { kept, dropped, cursor: after } = replayWebviewRule(harness.posted, cursor);
  assert.equal(after.sessionId, BRANCH);
  assert.deepEqual(dropped, [], kept.join(' '));
  assert.ok(kept.includes('ui/sessionForked'));
  assert.ok(kept.includes('stream/start'));
  assert.ok(kept.includes('stream/chunk'));
  // The request's own end lands too: the new conversation is not left with a
  // running operation nobody finishes.
  const end = harness.posted.filter((message) => message.type === 'operation/lifecycle').at(-1);
  assert.equal(end.payload.identity.sessionId, BRANCH);
});

test('a conversation opened from the history drawer lands its view on that conversation', async () => {
  const context = createContext({ sidecar: { post: { '/v1/coach/sessions/action': (body) => {
    assert.equal(body?.op, 'activate');
    return { session_id: OTHER, snapshot: SNAPSHOT };
  } } } });
  const { harness, cursor } = await openSidebar(context);

  await dispatchAsWebview(harness, cursor, { type: 'command/execute', payload: { commandId: ACTIVATE, payload: { sessionId: OTHER } } });

  const { kept, dropped } = replayWebviewRule(harness.posted, cursor);
  assert.deepEqual(dropped, [], kept.join(' '));
  assert.ok(kept.includes('ui/restoreView'));
});

test('a request that moves nothing is stamped as before', async () => {
  const context = createContext({ sidecar: {} });
  const { harness, cursor } = await openSidebar(context);

  await dispatchAsWebview(harness, cursor, {
    type: 'session/sendStreamMessage',
    payload: { text: '继续讲', stream: true, includeCurrentFile: false },
  });

  const { kept, dropped } = replayWebviewRule(harness.posted, cursor);
  assert.deepEqual(dropped, [], kept.join(' '));
  assert.ok(kept.includes('stream/chunk'));
});
