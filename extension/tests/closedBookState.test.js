'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');

const {
  createDefaultBootstrapData,
  mergeMemorySummary,
} = require(path.resolve(__dirname, '..', 'dist', 'extension', 'src', 'core', 'workbenchData.js'));

function createBootstrap() {
  return createDefaultBootstrapData(
    { trusted: true, workspaceFolder: '/repo' },
    undefined,
    { lifecycle: 'ready', host: '127.0.0.1', port: 34891, canStart: true },
  );
}

test('the closed-book assessment follows each turn decision and never carries over', () => {
  const entered = mergeMemorySummary(createBootstrap(), {
    context_id: 'ws-closed-book',
    teaching_decision: {
      workspace_id: 'ws-closed-book',
      mode: 'review_reflection',
      closed_book_assessment: true,
    },
  });

  assert.equal(entered.teachingDecision.closedBookAssessment, true);
  assert.equal(entered.teachingDecision.assessmentRevealedAnswer, false);

  const revealed = mergeMemorySummary(entered, {
    context_id: 'ws-closed-book',
    teaching_decision: {
      workspace_id: 'ws-closed-book',
      mode: 'guided',
      assessment_revealed_answer: true,
    },
  });

  // The turn that showed the answer ended the assessment.
  assert.equal(revealed.teachingDecision.closedBookAssessment, false);
  assert.equal(revealed.teachingDecision.assessmentRevealedAnswer, true);

  const next = mergeMemorySummary(revealed, {
    context_id: 'ws-closed-book',
    teaching_decision: { workspace_id: 'ws-closed-book', mode: 'guided' },
  });

  // An ordinary turn states neither flag; nothing lingers from the turn before.
  assert.equal(next.teachingDecision.closedBookAssessment, false);
  assert.equal(next.teachingDecision.assessmentRevealedAnswer, false);
});

test('a snapshot without a decision keeps the one already on screen', () => {
  const entered = mergeMemorySummary(createBootstrap(), {
    context_id: 'ws-closed-book',
    teaching_decision: { workspace_id: 'ws-closed-book', mode: 'review_reflection', closed_book_assessment: true },
  });
  const untouched = mergeMemorySummary(entered, { context_id: 'ws-closed-book' });

  assert.equal(untouched.teachingDecision.closedBookAssessment, true);
});
