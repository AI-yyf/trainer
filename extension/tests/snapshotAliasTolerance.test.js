'use strict';

// The sidecar serves `WorkbenchSnapshot` through FastAPI's default
// `response_model_by_alias=True`, so every aliased field arrives camelCase on
// the wire (GET /memory/summary, POST /learning/signal,
// PUT|POST /memory/global, POST /memory/settings). Verified against a running
// sidecar: the response carries `contextId`, `stageMaterials`,
// `globalUserProfile`, `projectPlanLink`, `memory.identityFiles`,
// `memory.projectProfileOverride`, `memory.subplans`, ... while the
// non-aliased fields stay snake_case.
//
// The host mapper therefore has to read both spellings. Nothing in this suite
// fed it a camelCase snapshot before, so a future "tidy up" that drops one side
// of a dual read would silently blank these fields in the workbench. This test
// pins the tolerance: the same snapshot, spelled both ways, must map to the
// same view.

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');

const compiledRoot = process.env.TRAINER_EXTENSION_DIST_ROOT ?? path.resolve(__dirname, '..', 'dist');
const { createDefaultBootstrapData, mergeMemorySummary } = require(
  path.resolve(compiledRoot, 'extension', 'src', 'core', 'workbenchData.js'),
);

const WORKSPACE_ID = 'workspace-alias';

// Full snake path -> camel leaf key, mirroring the aliases declared on
// WorkbenchSnapshot and the models it embeds.
const ALIASES = new Map([
  ['context_id', 'contextId'],
  ['session_history_restored', 'sessionHistoryRestored'],
  ['global_plan.current_project_plan_id', 'currentProjectPlanId'],
  ['global_plan.current_stage_id', 'currentStageId'],
  ['global_plan.current_step', 'currentStep'],
  ['global_plan.why_now', 'whyNow'],
  ['global_user_profile.owner_id', 'ownerId'],
  ['global_user_profile.response_language', 'responseLanguage'],
  ['global_user_profile.learner_instructions', 'learnerInstructions'],
  ['global_user_profile.created_at', 'createdAt'],
  ['global_user_profile.updated_at', 'updatedAt'],
  ['project_plan_link.global_plan_id', 'globalPlanId'],
  ['project_plan_link.workspace_id', 'workspaceId'],
  ['project_plan_link.project_plan_id', 'projectPlanId'],
  ['project_plan_link.linked_at', 'linkedAt'],
  ['project_plan_link.updated_at', 'updatedAt'],
  ['plan.workspace_id', 'workspaceId'],
  ['memory.identity_files', 'identityFiles'],
  ['memory.identity_files.identity_dir', 'identityDir'],
  ['memory.project_profile_override', 'projectProfileOverride'],
  ['memory.project_profile_override.workspace_id', 'workspaceId'],
  ['memory.project_profile_override.target_project', 'targetProject'],
  ['memory.project_profile_override.updated_at', 'updatedAt'],
  ['memory.subplans.parent_plan_id', 'parentPlanId'],
  ['memory.subplans.progress_percent', 'progressPercent'],
  ['memory.subplans.created_at', 'createdAt'],
  ['memory.subplans.updated_at', 'updatedAt'],
]);

function snakeSnapshot() {
  return {
    context_id: WORKSPACE_ID,
    session_history_restored: true,
    plan: { id: 'plan-1', title: 'Alias plan', workspace_id: WORKSPACE_ID },
    global_plan: {
      id: 'global-plan-1',
      title: 'Global alias plan',
      current_project_plan_id: 'project-plan-1',
      current_stage_id: 'stage-1',
      current_step: 'Read the guard',
      why_now: 'The learner asked for it',
    },
    global_user_profile: {
      owner_id: 'local-trainer',
      name: 'Kai',
      response_language: 'zh-CN',
      learner_instructions: 'Prefer worked examples',
      created_at: '2026-01-01T00:00:00+00:00',
      updated_at: '2026-02-01T00:00:00+00:00',
    },
    project_plan_link: {
      global_plan_id: 'global-plan-1',
      workspace_id: WORKSPACE_ID,
      project_plan_id: 'plan-1',
      linked_at: '2026-01-05T00:00:00+00:00',
      updated_at: '2026-02-05T00:00:00+00:00',
    },
    memory: {
      workspace: { workspace_id: WORKSPACE_ID },
      identity_files: { identity_dir: '/library/identity' },
      project_profile_override: {
        workspace_id: WORKSPACE_ID,
        target_project: 'Alias trainer',
        updated_at: '2026-03-01T00:00:00+00:00',
      },
      subplans: [
        {
          id: 'subplan-1',
          parent_plan_id: 'plan-1',
          title: 'Sub plan',
          progress_percent: 40,
          created_at: '2026-01-06T00:00:00+00:00',
          updated_at: '2026-02-06T00:00:00+00:00',
        },
      ],
    },
  };
}

function camelize(node, prefix = '') {
  if (Array.isArray(node)) {
    return node.map((item) => camelize(item, prefix));
  }
  if (node === null || typeof node !== 'object') {
    return node;
  }
  const out = {};
  for (const [key, value] of Object.entries(node)) {
    const full = `${prefix}${key}`;
    out[ALIASES.get(full) ?? key] = camelize(value, `${full}.`);
  }
  return out;
}

function createBootstrap() {
  const data = createDefaultBootstrapData(
    {
      trusted: true,
      workspaceFolder: '/trainer',
      activeFile: null,
      recentFiles: [],
      recentEditedFiles: [],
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
    { lifecycle: 'ready', host: '127.0.0.1', port: 34891, canStart: true },
  );
  data.memory.workspace = { ...data.memory.workspace, workspaceId: WORKSPACE_ID };
  data.workspaceTrainingState = { ...(data.workspaceTrainingState ?? {}), workspaceId: WORKSPACE_ID };
  return data;
}

// `coachingState.updatedAt` is stamped at merge time, so it is the one field
// that legitimately differs between two runs of the same input.
function stableView(patch) {
  const view = JSON.parse(JSON.stringify(patch));
  if (view.coachingState) {
    delete view.coachingState.updatedAt;
  }
  return view;
}

test('a camelCase workbench snapshot maps to the same view as its snake_case twin', () => {
  const snake = snakeSnapshot();
  const camel = camelize(snake);

  assert.notDeepEqual(camel, snake, 'the camelCase payload must actually differ from the snake_case one');
  assert.equal(camel.contextId, WORKSPACE_ID);
  assert.equal(camel.global_plan.currentStageId, 'stage-1');
  assert.equal(camel.project_plan_link.projectPlanId, 'plan-1');
  assert.equal(camel.memory.identityFiles.identityDir, '/library/identity');

  const fromSnake = mergeMemorySummary(createBootstrap(), snake);
  const fromCamel = mergeMemorySummary(createBootstrap(), camel);

  assert.deepEqual(stableView(fromCamel), stableView(fromSnake));
});

test('aliased snapshot fields survive into the workbench view', () => {
  const patch = mergeMemorySummary(createBootstrap(), camelize(snakeSnapshot()));

  assert.equal(patch.sessionHistoryRestored, true);
  assert.equal(patch.globalPlan?.currentProjectPlanId, 'project-plan-1');
  assert.equal(patch.globalPlan?.currentStageId, 'stage-1');
  assert.equal(patch.globalPlan?.currentStep, 'Read the guard');
  assert.equal(patch.globalPlan?.whyNow, 'The learner asked for it');
  assert.equal(patch.globalUserProfile?.ownerId, 'local-trainer');
  assert.equal(patch.globalUserProfile?.responseLanguage, 'zh-CN');
  assert.equal(patch.globalUserProfile?.learnerInstructions, 'Prefer worked examples');
  assert.equal(patch.projectPlanLink?.globalPlanId, 'global-plan-1');
  assert.equal(patch.projectPlanLink?.projectPlanId, 'plan-1');
  assert.equal(patch.projectPlanLink?.workspaceId, WORKSPACE_ID);
  assert.equal(patch.memory?.identityFiles?.identityDir, '/library/identity');
  assert.equal(patch.memory?.projectProfileOverride?.targetProject, 'Alias trainer');
  assert.equal(patch.memory?.projectProfileOverride?.workspaceId, WORKSPACE_ID);
  assert.equal(patch.memory?.subplans?.[0]?.parentPlanId, 'plan-1');
  assert.equal(patch.memory?.subplans?.[0]?.progressPercent, 40);
});

test('a camelCase snapshot keeps the workspace-scoped plan it belongs to', () => {
  const patch = mergeMemorySummary(createBootstrap(), camelize(snakeSnapshot()));

  assert.equal(patch.plan?.id, 'plan-1');
  assert.equal(patch.plan?.title, 'Alias plan');
  assert.equal(patch.memory?.workspace?.workspaceId, WORKSPACE_ID);
});
