'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { loadWebviewModule } = require('./helpers/loadWebviewModule');

const loadHostText = () => loadWebviewModule('lib/hostText.ts');

test('usable text survives normalization', () => {
  const { normalizeHostText } = loadHostText();
  assert.equal(normalizeHostText('  已验证:边界检查通过  '), '已验证:边界检查通过');
  assert.equal(normalizeHostText('tools'), 'tools');
});

test('a value that is not text is dropped instead of reaching the view', () => {
  const { normalizeHostText } = loadHostText();
  assert.equal(normalizeHostText({ id: 'malformed' }), undefined);
  assert.equal(normalizeHostText(42), undefined);
  assert.equal(normalizeHostText(true), undefined);
  assert.equal(normalizeHostText(['a']), undefined);
  assert.equal(normalizeHostText(null), undefined);
  assert.equal(normalizeHostText(undefined), undefined);
  assert.equal(normalizeHostText('   '), undefined);
});

test('the training state\'s text fields are normalized and the rest is carried through', () => {
  const { normalizeTrainingStateTextFields } = loadHostText();
  const state = {
    workspaceId: 'workspace-1',
    latestLearningVerifiedResult: { id: 'malformed' },
    latestLearningBlocker: '  等教练确认  ',
    latestLearningPartialProgress: 7,
    selectedCardTitle: 'Fixture 练习',
    selectedCardStatus: 'active',
    trainingCardCandidates: [{ cardId: 'card-1' }],
  };
  const normalized = normalizeTrainingStateTextFields(state);
  assert.equal(normalized.latestLearningVerifiedResult, undefined);
  assert.equal(normalized.latestLearningBlocker, '等教练确认');
  assert.equal(normalized.latestLearningPartialProgress, undefined);
  assert.equal(normalized.selectedCardTitle, 'Fixture 练习');
  assert.equal(normalized.workspaceId, 'workspace-1');
  assert.equal(normalized.selectedCardStatus, 'active');
  assert.deepEqual(normalized.trainingCardCandidates, [{ cardId: 'card-1' }]);
});

test('an absent training state stays absent', () => {
  const { normalizeTrainingStateTextFields } = loadHostText();
  assert.equal(normalizeTrainingStateTextFields(undefined), undefined);
});
