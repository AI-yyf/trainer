'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { loadWebviewModule } = require('./helpers/loadWebviewModule');

const loadLearningSummary = () => loadWebviewModule('lib/learningSummary.ts');

function projectionWith(states) {
  const dimensions = {};
  for (const [key, state, verifiedCount] of states) {
    dimensions[key] = { state, verifiedCount };
  }
  return { dimensions };
}

test('the evidence ladder only climbs: not verified < assisted < independent < repeatedly verified', () => {
  const { capabilityLevel, MAX_CAPABILITY_LEVEL } = loadLearningSummary();
  const ladder = ['not_verified', 'assisted', 'independent', 'repeat_verified'].map(capabilityLevel);
  for (let index = 1; index < ladder.length; index += 1) {
    assert.ok(ladder[index] > ladder[index - 1], `ladder must climb at step ${index}: ${ladder}`);
  }
  assert.equal(ladder.at(-1), MAX_CAPABILITY_LEVEL, 'repeatedly verified fills the whole column');
});

test('a repeatedly verified dimension never draws as an empty column', () => {
  const { deriveLearningSummary } = loadLearningSummary();
  const summary = deriveLearningSummary({
    language: 'zh-CN',
    dueCount: 0,
    projection: projectionWith([
      ['comprehension', 'repeat_verified', 9],
      ['implementation', 'assisted', 4],
      ['debugging', 'independent', 6],
      ['transfer', 'not_verified', 0],
    ]),
  });
  const byState = Object.fromEntries(summary.progressRows.map((row) => [row.stateKey, row]));
  assert.equal(byState.repeat_verified.level, 3);
  assert.equal(byState.repeat_verified.state, '稳定掌握');
  assert.equal(byState.repeat_verified.evidenceCount, 9);
  assert.equal(byState.independent.level, 2);
  assert.equal(byState.assisted.level, 1);
  assert.equal(byState.not_verified.level, 0);
  assert.equal(summary.evidenceCount, 19);
});

test('needs review claims no progress and says so in words', () => {
  const { deriveLearningSummary } = loadLearningSummary();
  const summary = deriveLearningSummary({
    language: 'en-US',
    dueCount: 0,
    projection: projectionWith([['debugging', 'needs_review', 1]]),
  });
  const row = summary.progressRows.find((candidate) => candidate.stateKey === 'needs_review');
  assert.ok(row, 'the needs-review dimension is listed');
  assert.equal(row.level, 0);
  assert.equal(row.state, 'Needs review');
});

test('an unknown or legacy band key draws as nothing, never as progress', () => {
  const { capabilityLevel } = loadLearningSummary();
  assert.equal(capabilityLevel('emerging'), 0);
  assert.equal(capabilityLevel('mastered'), 0);
  assert.equal(capabilityLevel(''), 0);
  assert.equal(capabilityLevel('toString'), 0);
});
