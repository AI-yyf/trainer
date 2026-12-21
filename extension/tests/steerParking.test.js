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
 * A reply with no boundary left cannot take an interjection. The sidecar says
 * so instead of queueing it; the host then parks the text for the moment the
 * reply ends. It is neither dropped (a send now would be refused) nor used to
 * cancel and restart the reply.
 */

function createContext() {
  const workbenchMessages = [];
  const postCalls = [];
  const hostState = {
    sessionId: 'session-park',
    workspace: { workspaceFolder: 'F:\\trainer-a' },
    bootstrap: {
      plan: { id: 'plan-1', frozen: false, stages: [], title: 'Plan', cadence: '', summary: '' },
      conversation: [],
      sessionHistory: [],
      memory: { weakSpots: [], recentWins: [], reviewSummary: '', reviewRhythm: '', dueReviews: [], teachingObservations: [], memoryEvidence: [] },
      profile: { focusAreas: [], goals: [], learnerName: 'Mimo', weeklyHours: 4, preferredStyle: 'guided', answerPolicy: 'coach-first' },
      providerConfig: {
        configured: true,
        name: 'Local Compatible',
        baseUrl: 'http://localhost:1234/v1',
        model: 'demo-model',
        apiKeyConfigured: true,
        capabilities: { chat: true, responses: true, vision: false, embeddings: false, tools: false, jsonSchema: false, streaming: true },
        availableModels: ['demo-model'],
        resolvedModel: 'demo-model',
        modelListStatus: 'ready',
        lastTestResult: {
          ok: true,
          status: 'connected',
          detail: 'Provider reachable. Chat probe succeeded.',
          checkedAt: new Date().toISOString(),
          providerName: 'Local Compatible',
          baseUrl: 'http://localhost:1234/v1',
          model: 'demo-model',
          responseLanguage: 'en-US',
        },
      },
      evaluation: { checks: [] },
    },
    streamingState: { isStreaming: false },
  };
  return {
    outputChannel: { appendLine() {} },
    extensionContext: { globalState: { async update() {} }, workspaceState: { async update() {} } },
    sidecarManager: { async ensureRunning() { return { lifecycle: 'ready', port: 34891 }; } },
    trainerWorkspace: { getRoot() { return 'F:\\trainer-workspace'; } },
    providerStore: {
      getConfig() { return { name: 'Local Compatible', baseUrl: 'http://localhost:1234/v1', model: 'demo-model' }; },
      async getApiKey() { return 'sk-test'; },
      getModelCache() { return undefined; },
      isModelCacheFresh() { return false; },
      isModelCacheCompatible() { return false; },
      async saveModelCache() {},
    },
    trustGuard: { async ensureTrusted() { return true; } },
    workbench: {
      async show() {},
      async postMessage(message) { workbenchMessages.push(message); },
      async syncState() {},
    },
    getHostState() { return hostState; },
    getSessionId() { return hostState.sessionId; },
    async setSessionId(id) { hostState.sessionId = id; },
    getStreamingState() { return hostState.streamingState; },
    async setStreamingState(state) { hostState.streamingState = state; },
    async patchWorkbenchData() {},
    sidecarClient: {
      async postJson(_port, requestPath) {
        postCalls.push(requestPath);
        throw new Error(`Unexpected POST ${requestPath}`);
      },
      async getJson(_port, requestPath) {
        throw new Error(`Unexpected GET ${requestPath}`);
      },
      async *fetchSSE() {
        throw new Error('Unexpected stream');
      },
    },
    __workbenchMessages: workbenchMessages,
    __postCalls: postCalls,
    __hostState: hostState,
  };
}

test('an interjection the running reply cannot take is parked for after it', async () => {
  const { sendStreamMessageCommand, steerStreamMessageCommand, cancelStreamMessageCommand } = loadWithVscodeMock(
    sessionCommandsModulePath,
    { window: { activeTextEditor: undefined } },
  );
  const context = createContext();
  const streamCalls = [];
  context.sidecarClient.fetchSSE = async function* (_port, _path, _body, options) {
    streamCalls.push(options);
    await new Promise((resolve) => options.signal.addEventListener('abort', resolve, { once: true }));
    throw new Error('request aborted by test');
  };
  const postJson = context.sidecarClient.postJson.bind(context.sidecarClient);
  context.sidecarClient.postJson = async (port, requestPath, body) => {
    context.__postCalls.push(requestPath);
    if (requestPath === '/v1/coach/stream/control' && body?.op === 'steer') {
      // The reply has no boundary left that would read the text.
      return { ok: false, session_id: body.session_id, queued: false, reason: 'turn_cannot_take_an_interjection' };
    }
    return postJson(port, requestPath, body);
  };

  const running = sendStreamMessageCommand(context, {
    text: 'Explain this from first principles.',
    stream: true,
    responseLanguage: 'en-US',
  });
  while (streamCalls.length === 0) {
    await new Promise((resolve) => setImmediate(resolve));
  }

  const result = await steerStreamMessageCommand(context, { text: 'And what about line 43?' });

  assert.equal(result.ok, true);
  assert.match(result.message, /after it/);
  // Neither dropped into a refused send, nor used to cancel and restart the reply.
  assert.equal(context.__postCalls.includes('/v1/coach/messages'), false);
  assert.equal(streamCalls.length, 1);
  assert.equal(context.getStreamingState().isStreaming, true);
  // Parked: the webview queues it as the next message once the reply ends.
  const parked = context.__workbenchMessages.find((message) => message.type === 'stream/steerRejected');
  assert.deepEqual(parked.payload, { text: 'And what about line 43?', reason: 'turn_cannot_take_an_interjection' });

  await cancelStreamMessageCommand(context, {});
  await running;
});
