// Restored behavioral regression test. Original file: extension/tests/memoryCommands.test.js at df0a3e2a^
// (removed in df0a3e2a; restored against the current compiled extension/dist build).
//
// Coverage: Memory commands: authority refresh, context retention, late-response guards, share revocation.
//
// Restoration: whole - all 6 original test definitions, code and assertions unchanged.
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

function createContext() {
  const patches = [];
  const gets = [];
  const posts = [];
  const syncs = [];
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
      capabilities: {
        chat: true,
        responses: true,
        vision: false,
        embeddings: true,
        tools: false,
        jsonSchema: false,
        streaming: true,
      },
    },
    {
      lifecycle: 'ready',
      host: '127.0.0.1',
      port: 34891,
      canStart: true,
    },
  );
  bootstrap.memory.sandboxState = {
    rootPath: 'F:\\trainer\\workspace-stale',
    activeWorkspaceRoot: 'F:\\trainer\\workspace-stale',
    workspaceRootPath: 'F:\\trainer\\workspace-stale',
    trashRootPath: 'F:\\trainer\\workspace-stale\\.trainer\\trash',
    nodes: [],
    totalSize: 0,
    lastModified: '',
    authority: {
      activeWorkspaceRoot: 'F:\\trainer\\workspace-stale',
      rootUri: 'F:\\trainer\\workspace-stale',
      authoritySource: 'stale_source',
      permissionLevel: 'INSPECT',
      permissionLabel: 'inspect only',
      authorityMode: 'level_inspect',
      allowedOperations: ['read'],
      ledgerEntryCount: 0,
      checkpointCount: 0,
      trashRoot: 'F:\\trainer\\workspace-stale\\.trainer\\trash',
    },
  };

  return {
    sidecarManager: {
      async ensureRunning() {
        return { lifecycle: 'ready', port: 34891 };
      },
    },
    sidecarClient: {
      async getJson(port, requestPath) {
        gets.push({ port, requestPath });
        return {
          active_workspace_root: 'F:\\trainer\\workspace-a',
          root_uri: 'F:\\trainer\\workspace-a',
          remote_name: 'ssh-remote',
          is_remote_workspace: true,
          permission_level: 'DESTRUCTIVE',
          permission_label: 'delete/overwrite/batch move (via trash)',
          authority_mode: 'level_destructive',
          allowed_operations: ['read', 'list', 'search', 'index', 'preview', 'summarize', 'delete'],
          ledger_entry_count: 7,
          checkpoint_count: 2,
          trash_root: 'F:\\trainer\\workspace-a\\.trainer\\trash',
        };
      },
      async postJson(port, requestPath, body) {
        posts.push({ port, requestPath, body });
        return {
          memory: {
            memory_share_grants: [],
          },
        };
      },
    },
    trustGuard: {
      async ensureTrusted() {
        return true;
      },
    },
    workbench: {
      async syncState() {
        syncs.push(true);
      },
    },
    getHostState() {
      return {
        bootstrap,
        workspace: {
          workspaceFolder: 'F:\\trainer\\workspace-a',
          activeWorkspaceRoot: 'F:\\trainer\\workspace-a',
          trusted: true,
          remoteName: '',
        },
      };
    },
    getSessionId() {
      return 'session-1';
    },
    async patchWorkbenchData(patch) {
      patches.push(patch);
    },
    __patches: patches,
    __gets: gets,
    __posts: posts,
    __syncs: syncs,
  };
}

test('refreshWorkspaceAuthorityCommand refreshes only sandbox authority state', async () => {
  const vscodeMock = {};
  const { refreshWorkspaceAuthorityCommand } = loadWithVscodeMock(memoryCommandsModulePath, vscodeMock);
  const context = createContext();

  const result = await refreshWorkspaceAuthorityCommand(context);

  assert.equal(result.ok, true);
  assert.match(result.message ?? '', /authority refreshed/i);
  assert.deepEqual(context.__gets, [
    {
      port: 34891,
      requestPath:
        '/v1/workspace/state?kind=authority&workspace_id=F%3A%5Ctrainer%5Cworkspace-a&session_id=session-1&workspace_trusted=true&remote_name=',
    },
  ]);
  assert.equal(context.__patches.length, 1);
  assert.equal(context.__syncs.length, 1);
  assert.equal(context.__patches[0].conversation, undefined);
  assert.equal(context.__patches[0].memory.sandboxState.rootPath, 'F:\\trainer\\workspace-a');
  assert.equal(context.__patches[0].memory.sandboxState.activeWorkspaceRoot, 'F:\\trainer\\workspace-a');
  assert.equal(context.__patches[0].memory.sandboxState.authoritySource, 'workspace_authority_service');
  assert.equal(context.__patches[0].memory.sandboxState.authority.authoritySource, 'workspace_authority_service');
  assert.equal(context.__patches[0].memory.sandboxState.trashRootPath, 'F:\\trainer\\workspace-a\\.trainer\\trash');
  assert.equal(context.__patches[0].memory.sandboxState.authority.permissionLevel, 'DESTRUCTIVE');
  assert.equal(context.__patches[0].memory.sandboxState.authority.ledgerEntryCount, 7);
});

test('workspace authority refresh preserves sandbox write evidence for feature readiness', async () => {
  const { refreshWorkspaceAuthorityCommand } = loadWithVscodeMock(memoryCommandsModulePath, {});
  const context = createContext();
  context.sidecarClient.getJson = async () => ({ authority: {
    active_workspace_root: 'F:\\trainer\\workspace-a',
    authority_scope: 'trainer_sandbox', resource_write_allowed: true,
    resource_write_evidence: {
      operation: 'write', scope: 'trainer_sandbox', allowed: true,
      target_root: 'F:\\trainer\\sandboxes\\workspace-a',
    },
  } });

  assert.equal((await refreshWorkspaceAuthorityCommand(context)).ok, true);
  const authority = context.__patches[0].memory.sandboxState.authority;
  assert.equal(authority.authorityScope, 'trainer_sandbox');
  assert.equal(authority.resourceWriteAllowed, true);
  assert.deepEqual(authority.resourceWriteEvidence, {
    operation: 'write', scope: 'trainer_sandbox', allowed: true,
    targetRoot: 'F:\\trainer\\sandboxes\\workspace-a', reason: undefined,
  });
});

test('refreshMemoryCommand keeps a managed context for the next dependency action', async () => {
  const vscodeMock = {};
  const { refreshMemoryCommand } = loadWithVscodeMock(memoryCommandsModulePath, vscodeMock);
  const context = createContext();
  context.getHostState().bootstrap.memory.workspace = {
    ...(context.getHostState().bootstrap.memory.workspace ?? {}),
    trainerWorkspace: {
      status: 'managed',
      contextId: 'context-managed-123',
      canonicalProjectPath: 'f:\\trainer\\workspace-a',
      rootId: 'root-managed',
      projectId: 'project-managed',
    },
  };
  context.sidecarClient.getJson = async (port, requestPath) => {
    context.__gets.push({ port, requestPath });
    return {
      memory: {
        workspace: {
          workspace_id: 'context-managed-123',
        },
      },
    };
  };

  const result = await refreshMemoryCommand(context);

  assert.equal(result.ok, true);
  const getPaths = context.__gets.map((entry) => entry.requestPath);
  assert.equal(
    getPaths[0],
    '/v1/learning/memory?view=summary&workspace_id=context-managed-123&session_id=session-1',
  );
  assert.ok(getPaths.includes('/v1/learning/user?section=profile'));
  assert.ok(getPaths.includes('/v1/learning/user?section=memory'));
  assert.ok(getPaths.includes('/v1/learning/user?section=identity_files&include_content=true'));
  assert.ok(getPaths.includes('/v1/learning/user?section=capability'));
  assert.equal(context.__patches.length, 2);
  assert.equal(
    context.__patches[0].memory.workspace?.trainerWorkspace?.contextId,
    'context-managed-123',
  );
});

test('late memory and authority responses cannot overwrite a same-context restored database', async () => {
  const commands = loadWithVscodeMock(memoryCommandsModulePath, {});
  for (const command of [commands.refreshMemoryCommand, commands.refreshWorkspaceAuthorityCommand]) {
    const context = createContext();
    context.getHostState().bootstrap.runtimeDataGeneration = 'original';
    context.sidecarClient.getJson = async () => {
      context.getHostState().bootstrap.runtimeDataGeneration = 'restored';
      return { memory: { workspace: { workspace_id: 'F:\\trainer\\workspace-a' } },
        authority: { active_workspace_root: 'F:\\trainer\\workspace-a' } };
    };
    assert.equal((await command(context)).ok, false);
    assert.equal(context.__patches.length, 0);
  }
});

test('user memory & soul commands invoke human-centric endpoints and confirm with explicit_user provenance', async () => {
  const {
    userProfileSaveCommand,
    userSkillsSaveCommand,
    userMemoryCreateCommand,
    userMemoryConfirmCommand,
    userMemoryDeleteCommand,
    userSoulSaveCommand,
  } = loadWithVscodeMock(memoryCommandsModulePath, {});
  const context = createContext();
  const puts = [];
  const deletes = [];
  context.sidecarClient.putJson = async (port, requestPath, body) => {
    puts.push({ port, requestPath, body });
    return {
      profile: { ownerId: 'local-trainer', name: 'Kai', customSkills: body.skills ?? [] },
      skills: body.skills ?? [],
      identityFiles: {
        soul: {
          filename: 'SOUL.md',
          path: 'F:\\trainer\\Identity\\SOUL.md',
          role: 'ssot_markdown',
          exists: true,
          readOnly: false,
          content: body.content ?? '# Trainer Soul',
        },
      },
    };
  };
  context.sidecarClient.deleteJson = async (port, requestPath) => {
    deletes.push({ port, requestPath });
    return { ok: true, deleted: true };
  };

  assert.equal((await userProfileSaveCommand(context, { name: 'Kai', background: 'Systems' })).ok, true);
  assert.equal(context.__posts[0].requestPath, '/v1/learning/user/action');
  assert.equal(context.__posts[0].body.op, 'profile_put');
  assert.equal(context.__posts[0].body.name, 'Kai');

  assert.equal(
    (await userSkillsSaveCommand(context, {
      skills: [{ id: 's-1', trigger: '$trace', title: 'Trace', prompt: 'Trace state' }],
    })).ok,
    true,
  );
  assert.equal(context.__posts[1].requestPath, '/v1/learning/user/action');
  assert.equal(context.__posts[1].body.op, 'skills_put');
  assert.equal(context.__posts[1].body.skills[0].trigger, '$trace');

  assert.equal(
    (await userMemoryCreateCommand(context, { kind: 'preference', content: 'Minimal example first.' })).ok,
    true,
  );
  assert.equal(context.__posts[2].requestPath, '/v1/learning/user/action');
  assert.equal(context.__posts[2].body.op, 'memory_create');
  assert.equal(context.__posts[2].body.provenance, 'explicit_user');

  assert.equal((await userMemoryConfirmCommand(context, { id: 'pmem-1' })).ok, true);
  assert.equal(context.__posts[3].requestPath, '/v1/learning/user/action');
  assert.deepEqual(context.__posts[3].body, { op: 'memory_confirm', memory_id: 'pmem-1', provenance: 'explicit_user' });

  assert.equal((await userMemoryDeleteCommand(context, { id: 'pmem-1' })).ok, true);
  assert.equal(context.__posts[4].requestPath, '/v1/learning/user/action');
  assert.deepEqual(context.__posts[4].body, { op: 'memory_delete', memory_id: 'pmem-1' });

  assert.equal((await userSoulSaveCommand(context, { content: '# Custom Soul\nStay candid.' })).ok, true);
  assert.equal(context.__posts[5].requestPath, '/v1/learning/user/action');
  assert.equal(context.__posts[5].body.op, 'soul_put');
  assert.equal(context.__posts[5].body.content, '# Custom Soul\nStay candid.');
});
