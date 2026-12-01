'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { transpileTsModule } = require('./helpers/loadWebviewModule');

const { summarizeSafeCoachToolResult } = transpileTsModule('components/coach/coachToolResultCopy.ts', {
  fresh: true,
});

test('generic tool result summaries never reuse HTTP, traceback, or JSON payload prose', () => {
  const raw = 'HTTP 502: upstream failed\\nTraceback (most recent call last): {"token":"hidden"}';

  assert.equal(
    summarizeSafeCoachToolResult({ summary: raw, note: raw, detail: raw, error: raw }, 'en-US'),
    undefined,
  );
  assert.equal(
    summarizeSafeCoachToolResult({ items: [{ id: 'one' }], summary: raw }, 'en-US'),
    'Found 1 items',
  );
});

test('generic tool result summaries preserve safe summary and note hints', () => {
  assert.equal(
    summarizeSafeCoachToolResult({ summary: 'Plan anchor found.' }, 'en-US'),
    'Plan anchor found.',
  );
  assert.equal(
    summarizeSafeCoachToolResult({ note: 'Weak spot: recovery truth.' }, 'en-US'),
    'Weak spot: recovery truth.',
  );
});
