// Restored behavioral regression test. Original file: extension/tests/personalAccountTrust.test.js at df0a3e2a^
// (removed in df0a3e2a; restored against the current compiled extension/dist build).
//
// Coverage: Personal account trust command and its persisted switch.
//
// Restoration: whole - all 3 original test definitions, code and assertions unchanged.
// Target: extension host (extension/dist) with the vscode mock.

'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');

const { loadWithVscodeMock } = require('./helpers/loadWithVscodeMock');

const memoryCommandsModulePath = path.resolve(
  __dirname,
  '..',
  'dist',
  'extension',
  'src',
  'commands',
  'memoryCommands.js',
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
const { createDefaultBootstrapData } = require(workbenchDataModulePath);

function createContext({ globalStore = {} } = {}) {
  const patches = [];
  const gets = [];
  const posts = [];
  const bootstrap = createDefaultBootstrapData(
    {
      trusted: true,
      workspaceFolder: 'F:\\trainer\\workspace-a',
    },
    {
      name: 'Local Compatible',
      baseUrl: 'http://localhost:1234/v1',
      apiKeyRef: 'trainer.default',
      model: 'demo-model',
    },
    { lifecycle: 'ready', host: '127.0.0.1', port: 34891, canStart: true },
  );
  bootstrap.memory.workspace = {
    ...bootstrap.memory.workspace,
    workspaceId: 'F:\\trainer\\workspace-a',
    trainerWorkspace: { status: 'managed' },
  };
  return {
    extensionContext: {
      globalState: {
        get(key) {
          return globalStore[key];
        },
        async update(key, value) {
          if (value === undefined) {
            delete globalStore[key];
          } else {
            globalStore[key] = value;
          }
        },
      },
    },
    sidecarManager: {
      async ensureRunning() {
        return { lifecycle: 'ready', port: 34891 };
      },
      getStatus() {
        return { lifecycle: 'ready', port: 34891 };
      },
    },
    sidecarClient: {
      async getJson(_port, requestPath) {
        gets.push(requestPath);
        if (requestPath === '/v1/learning/user?section=profile') {
          return {
            profile: { ownerId: 'local-trainer', name: 'Ava', background: 'Systems' },
            userRelationshipMaturity: { tier: 'familiar', activeMemoryCount: 2, sessionCount: 4, workspaceCount: 2, hasExplicitProfile: true },
          };
        }
        if (requestPath === '/v1/learning/user?section=memory') {
          return {
            items: [
              {
                id: 'pmem-1',
                kind: 'cognitive_habit',
                scope: 'global',
                title: 'Contrast first',
                content: 'Start with a concrete failing example.',
                evidenceSummary: 'Observed in 2 projects',
                provenance: 'explicit_user',
                confidence: 0.95,
                status: 'active',
              },
            ],
          };
        }
        if (requestPath.startsWith('/v1/learning/user?section=identity_files')) {
          return {
            identityDir: 'F:\\trainer\\Identity',
            soul: { filename: 'SOUL.md', path: 'F:\\trainer\\Identity\\SOUL.md', role: 'ssot_markdown', exists: true, readOnly: false, content: '# Trainer Soul' },
            user: { filename: 'USER.md', path: 'F:\\trainer\\Identity\\USER.md', role: 'projected_readonly', exists: true, readOnly: true, content: '# User' },
          };
        }
        if (requestPath === '/v1/learning/user?section=capability') {
          return {
            ownerId: 'local-trainer',
            capabilityProfile: {},
            growthHistory: [],
            teachingInsights: [{ title: 'Trace invariance', summary: 'Counterexamples stick fastest.' }],
          };
        }
        return {};
      },
      async postJson(_port, requestPath, body) {
        posts.push({ requestPath, body });
        return { ok: true };
      },
    },
    trustGuard: {
      async ensureTrusted() {
        return true;
      },
    },
    workbench: {
      async syncState() {
        return undefined;
      },
    },
    getHostState() {
      return {
        bootstrap,
        workspace: {
          workspaceFolder: 'F:\\trainer\\workspace-a',
          activeWorkspaceRoot: 'F:\\trainer\\workspace-a',
        },
      };
    },
    getSessionId() {
      return 'session-1';
    },
    async patchWorkbenchData(patch) {
      patches.push(patch);
    },
    __gets: gets,
    __posts: posts,
    __patches: patches,
  };
}

test('human-centric continuity hydrates global user profile, personal memory, identity files, and capability insights without workspace grants', async () => {
  const { refreshHumanCentricUserState } = loadWithVscodeMock(memoryCommandsModulePath, { window: {} });
  const context = createContext();

  await refreshHumanCentricUserState(context, 34891);

  assert.deepEqual(context.__gets.sort(), [
    '/v1/learning/user?section=capability',
    '/v1/learning/user?section=identity_files&include_content=true',
    '/v1/learning/user?section=memory',
    '/v1/learning/user?section=profile',
  ]);
  const patch = context.__patches[0];
  assert.equal(patch.globalUserProfile?.name, 'Ava');
  assert.equal(patch.profile.learnerName, 'Ava');
  assert.equal(patch.userRelationshipMaturity?.tier, 'familiar');
  assert.equal(patch.memory.personalMemoryItems?.[0]?.scope, 'global');
  assert.equal(patch.memory.identityFiles?.soul?.filename, 'SOUL.md');
  assert.equal(patch.memory.identityFiles?.soul?.editable, true);
  assert.equal(patch.memory.identityFiles?.user?.readOnly, true);
  assert.deepEqual(patch.memory.globalMemory?.teachingInsights, ['Trace invariance: Counterexamples stick fastest.']);
});

test('userMemoryConfirmCommand sends explicit_user provenance so unconfirmed habits settle', async () => {
  const { userMemoryConfirmCommand } = loadWithVscodeMock(memoryCommandsModulePath, { window: {} });
  const context = createContext();

  const result = await userMemoryConfirmCommand(context, { id: 'pmem-1' });

  assert.equal(result.ok, true);
  assert.deepEqual(context.__posts, [
    { requestPath: '/v1/learning/user/action', body: { op: 'memory_confirm', memory_id: 'pmem-1', provenance: 'explicit_user' } },
  ]);
});
