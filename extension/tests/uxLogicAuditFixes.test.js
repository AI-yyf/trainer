'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { loadWebviewModule } = require('./helpers/loadWebviewModule');

const { deriveTrainerCapabilityVerdict } = require('../dist/shared/src/capabilityVerdict.js');
const { selectScopedSettingsLastTest } = require('../dist/shared/src/settingsCapabilityGovernance.js');
const { canConverseBeforeAdmission } = require('../dist/shared/src/workspaceAuthority.js');
const { requestsLearningPlanChange } = require('../dist/shared/src/learnerInstructions.js');
const { shouldAttachCurrentFile } = require('../dist/shared/src/sendIntelligence.js');
const { isNonChatModel } = require('../dist/shared/src/providerModelAdaptation.js');
const { resolveUnifiedComposerIntent } = loadWebviewModule('lib/unifiedComposerIntent.ts');

test('toolsOverride and visionOverride take effect in deriveTrainerCapabilityVerdict', () => {
  const base = {
    providerConfigured: true,
    apiKeyConfigured: true,
    imageProtocolSupported: true,
    authority: {
      authorityScope: 'trainer_sandbox',
      resourceWriteAllowed: true,
      resourceWriteEvidence: { operation: 'write', scope: 'trainer_sandbox', allowed: true },
    },
  };
  const enabled = deriveTrainerCapabilityVerdict({ ...base, toolsOverride: true, visionOverride: true });
  assert.equal(enabled.verifiedTools, true);
  assert.equal(enabled.formalPlan, true);
  assert.equal(enabled.imageInput, true);

  const disabled = deriveTrainerCapabilityVerdict({
    ...base,
    lastTestOk: true,
    capabilityTruth: { toolsReady: true, visionReady: true },
    toolsOverride: false,
    visionOverride: false,
  });
  assert.equal(disabled.verifiedTools, false);
  assert.equal(disabled.imageInput, false);
});

test('selectScopedSettingsLastTest reuses verified probes across workspaces for matching profile/endpoint', () => {
  const probe = {
    ok: true,
    workspaceId: 'workspace-a',
    profileId: 'profile-1',
    baseUrl: 'https://api.example.com/v1',
    protocol: 'openai_chat_completions_compatible',
    toolsReady: true,
  };
  const across = selectScopedSettingsLastTest(probe, {
    workspaceId: 'workspace-b',
    providerProfileId: 'profile-1',
    baseUrl: 'https://api.example.com/v1/',
    protocol: 'openai_chat_completions_compatible',
  });
  assert.equal(across?.toolsReady, true);

  const mismatchedEndpoint = selectScopedSettingsLastTest(probe, {
    workspaceId: 'workspace-b',
    providerProfileId: 'profile-1',
    baseUrl: 'https://other.example.com/v1',
    protocol: 'openai_chat_completions_compatible',
  });
  assert.equal(mismatchedEndpoint, undefined);
});

test('client-side intent, admission, file attach, and model picker avoid false positives', () => {
  assert.equal(canConverseBeforeAdmission('project-found', { text: 'How does SQLite write transactions work?', activeView: 'resources' }), true);
  assert.equal(canConverseBeforeAdmission('project-found', { text: 'React 表单怎么保存状态？', activeView: 'resources' }), true);
  assert.equal(canConverseBeforeAdmission('project-found', { text: '', activeView: 'coach', attachments: [{ kind: 'image' }] }), true);
  assert.equal(requestsLearningPlanChange('make a backup plan for Redis'), false);
  assert.equal(requestsLearningPlanChange('update my caching plan'), false);
  assert.equal(resolveUnifiedComposerIntent('RAG', 'resources').kind, 'resource-turn');
  assert.equal(resolveUnifiedComposerIntent('搜索 Transformer 相关论文', 'coach').kind, 'message');
  assert.equal(shouldAttachCurrentFile('为什么第 42 行报错？', 'coach'), true);
  assert.equal(shouldAttachCurrentFile('explain the bug in handleSubmit', 'coach'), true);
  assert.equal(isNonChatModel('qwen-audio-chat'), false);
  assert.equal(isNonChatModel('my-ocr-assistant'), false);
  assert.equal(isNonChatModel('text-embedding-3-small'), true);
});
