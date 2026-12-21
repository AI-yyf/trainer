'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');

const { loadWithVscodeMock } = require('./helpers/loadWithVscodeMock');

const sessionCommandsModulePath = path.resolve(
  __dirname,
  '..',
  'dist',
  'extension',
  'src',
  'commands',
  'sessionCommands.js',
);

/**
 * A side question is asked on a branch: `sendStreamMessageCommand` branches
 * the conversation on screen at the anchored message, adopts the branch, and
 * only then sends — so the question lands on the branch and the main line
 * keeps what it had.
 */

const VERIFIED_STREAMING_PROBE = {
  capabilityEvidence: [
    { name: 'streaming', declared: true, observed: true, state: 'verified' },
  ],
  streamingReady: true,
  streamProbeStatus: 'verified',
};

function createContext({ sessionId = 'session-main' } = {}) {
  const postCalls = [];
  const workbenchMessages = [];
  const sessionIds = [];
  const patches = [];
  const hostState = {
    sessionId,
    workspace: { workspaceFolder: 'F:\\trainer-a' },
    sidecar: { lifecycle: 'ready', host: '127.0.0.1', port: 34891, canStart: true },
    bootstrap: {
      plan: { id: 'plan-1', frozen: false, stages: [], title: 'Plan', cadence: '', summary: '' },
      conversation: [],
      sessionHistory: [],
      memory: { weakSpots: [], recentWins: [], reviewSummary: '' },
      profile: { focusAreas: [] },
      providerConfig: {
        configured: true,
        name: 'Local Compatible',
        baseUrl: 'http://localhost:1234/v1',
        model: 'demo-model',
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
        availableModels: ['demo-model'],
        resolvedModel: 'demo-model',
        modelListStatus: 'ready',
        lastTestResult: {
          ok: true,
          status: 'connected',
          detail: 'Provider previously validated.',
          checkedAt: new Date().toISOString(),
          providerName: 'Local Compatible',
          baseUrl: 'http://localhost:1234/v1',
          model: 'demo-model',
          ...VERIFIED_STREAMING_PROBE,
        },
      },
      evaluation: { checks: [] },
    },
    streamingState: { isStreaming: false },
  };
  return {
    outputChannel: { appendLine() {} },
    extensionContext: {
      globalState: { async update() {} },
      workspaceState: { async update() {} },
    },
    sidecarManager: {
      async ensureRunning() {
        return { lifecycle: 'ready', port: 34891 };
      },
    },
    trainerWorkspace: { getRoot() { return 'F:\\trainer-workspace'; } },
    providerStore: {
      getConfig() {
        return { name: 'Local Compatible', baseUrl: 'http://localhost:1234/v1', model: 'demo-model' };
      },
      async getApiKey() {
        return 'sk-test';
      },
      getLastTestResult() {
        return hostState.bootstrap.providerConfig.lastTestResult;
      },
      getModelCache() { return undefined; },
      isModelCacheFresh() { return false; },
      isModelCacheCompatible() { return false; },
      async saveModelCache() {},
      async saveLastTestResult() {},
      async clearLastTestResult() {},
    },
    trustGuard: {
      async ensureTrusted() { return true; },
      async refreshSnapshot() {},
      getLastActiveEditor() { return undefined; },
    },
    workbench: {
      async show() {},
      async postMessage(message) { workbenchMessages.push(message); },
      async syncState() {},
    },
    getHostState() { return hostState; },
    getSessionId() { return hostState.sessionId; },
    async setSessionId(next) { hostState.sessionId = next; sessionIds.push(next); },
    getStreamingState() { return hostState.streamingState; },
    async setStreamingState(state) { hostState.streamingState = state; },
    async patchWorkbenchData(patch) { patches.push(patch); },
    sidecarClient: {
      async postJson(port, requestPath, body) {
        postCalls.push({ port, requestPath, body });
        throw new Error(`Unexpected POST ${requestPath}`);
      },
      async getJson(port, requestPath) {
        throw new Error(`Unexpected GET ${requestPath}`);
      },
      async *fetchSSE() {
        throw new Error('the stream is not under test');
      },
    },
    __postCalls: postCalls,
    __workbenchMessages: workbenchMessages,
    __sessionIds: sessionIds,
    __patches: patches,
    __hostState: hostState,
  };
}

const BRANCH_REQUEST = {
  text: '那这里的默认值呢？',
  stream: true,
  includeCurrentFile: false,
  branchFrom: { anchorMessageId: 'message-2' },
};

test('a side question branches the conversation first, then goes out on the branch', async () => {
  const { sendStreamMessageCommand } = loadWithVscodeMock(sessionCommandsModulePath, {
    commands: { async executeCommand() {} },
  });
  const context = createContext();
  const forks = [];
  const streams = [];
  context.sidecarClient.postJson = async (port, requestPath, body) => {
    if (requestPath === '/v1/coach/sessions/fork') {
      forks.push(body);
      return {
        session_id: 'session-branch',
        workspace_id: body.workspace_id,
        snapshot: {
          messages: [
            { id: 'message-1', role: 'user', content: '先讲讲闭包' },
            { id: 'message-2', role: 'assistant', content: '闭包是……' },
          ],
          memory: {},
          plan: { id: 'plan-1', title: 'Plan', frozen: false, stages: [] },
        },
      };
    }
    throw new Error(`Unexpected POST ${requestPath}`);
  };
  context.sidecarClient.fetchSSE = async function* (port, requestPath, body) {
    streams.push({ port, requestPath, body });
    throw new Error('stream transport ended');
  };

  await sendStreamMessageCommand(context, BRANCH_REQUEST).catch(() => undefined);

  // The conversation on screen was branched at the anchored message.
  assert.equal(forks.length, 1);
  assert.equal(forks[0].session_id, 'session-main');
  assert.equal(forks[0].anchor_message_id, 'message-2');
  // The branch was adopted: it is the session now, with its history on show.
  assert.deepEqual(context.__sessionIds, ['session-branch']);
  const restored = context.__workbenchMessages.find((message) => message.type === 'ui/restoreView');
  assert.equal(restored.payload.sessionId, 'session-branch');
  // And the thread is told where the branch came from.
  const forked = context.__workbenchMessages.find((message) => message.type === 'ui/sessionForked');
  assert.deepEqual(forked.payload, {
    sessionId: 'session-branch',
    parentSessionId: 'session-main',
    anchorMessageId: 'message-2',
  });
  // The question itself went out on the branch, once.
  assert.equal(streams.length, 1);
  assert.equal(streams[0].requestPath, '/v1/coach/messages/stream');
  assert.equal(streams[0].body.mode, 'message');
  assert.equal(streams[0].body.session_id, 'session-branch');
  assert.equal(streams[0].body.message, '那这里的默认值呢？');
});

test('when the branch cannot be opened the question is not sent anywhere', async () => {
  const { sendStreamMessageCommand } = loadWithVscodeMock(sessionCommandsModulePath, {
    commands: { async executeCommand() {} },
  });
  const context = createContext();
  let streams = 0;
  context.sidecarClient.postJson = async (port, requestPath) => {
    if (requestPath === '/v1/coach/sessions/fork') {
      // The reply on the main line is still streaming.
      const error = new Error('HTTP 409');
      error.statusCode = 409;
      throw error;
    }
    throw new Error(`Unexpected POST ${requestPath}`);
  };
  context.sidecarClient.fetchSSE = async function* () {
    streams += 1;
  };

  const result = await sendStreamMessageCommand(context, BRANCH_REQUEST).catch((error) => ({ ok: false, message: String(error) }));

  assert.equal(result.ok, false);
  assert.match(result.message ?? '', /branch/i);
  assert.equal(streams, 0, 'no message leaves on a conversation that was not branched');
  assert.deepEqual(context.__sessionIds, [], 'the conversation on screen is left as it was');
});

test('a message without a branch is an ordinary send', async () => {
  const { sendStreamMessageCommand } = loadWithVscodeMock(sessionCommandsModulePath, {
    commands: { async executeCommand() {} },
  });
  const context = createContext();
  const posts = [];
  context.sidecarClient.postJson = async (port, requestPath) => {
    posts.push(requestPath);
    throw new Error(`Unexpected POST ${requestPath}`);
  };
  context.sidecarClient.fetchSSE = async function* (port, requestPath, body) {
    posts.push(`${requestPath} ${body.session_id}`);
    throw new Error('stream transport ended');
  };

  await sendStreamMessageCommand(context, { ...BRANCH_REQUEST, branchFrom: undefined }).catch(() => undefined);

  assert.equal(posts.some((entry) => entry.startsWith('/v1/coach/sessions/fork')), false);
  assert.deepEqual(context.__sessionIds, []);
  assert.equal(posts.some((entry) => entry === '/v1/coach/messages/stream session-main'), true);
});
