'use strict';

/**
 * A floating promise that can reject is a promise nobody owns.
 *
 * Two of them shipped: a durable training command (`useTrainingCommands`) and
 * the resources "retry indexing" button (`useWorkbenchRuntimeDerivedState`).
 * Both reject on a host error status, on the 45 s timeout and on unmount — and
 * the retry button exists exactly when indexing is already broken, so the
 * rejection is the expected outcome. Dropping it left the learner with a card
 * that silently did nothing and handed the error to the global
 * `unhandledrejection` handler, which asks for a full bootstrap recovery.
 *
 * The training-command half is exercised for real here: the hook is rendered
 * and its rejection is observed. The resource-index half lives inside a hook
 * whose context object is the whole workbench, so it is pinned at the source.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const {
  React,
  renderToStaticMarkup,
  loadWebviewModule,
  withFakeWindow,
} = require('./helpers/loadWebviewModule');

const repoRoot = process.cwd();

function readSource(relativePath) {
  return fs.readFileSync(path.join(repoRoot, relativePath), 'utf8');
}

function renderHook(hook, ...args) {
  let captured;
  function Probe() {
    captured = hook(...args);
    return null;
  }
  renderToStaticMarkup(React.createElement(Probe));
  return captured;
}

/** Let the microtask queue drain and Node decide whether a rejection is unhandled. */
function settle() {
  return new Promise((resolve) => setTimeout(resolve, 25));
}

async function withRejectionWatch(body) {
  const rejections = [];
  const listener = (reason) => rejections.push(reason);
  process.on('unhandledRejection', listener);
  try {
    await body();
    await settle();
  } finally {
    process.off('unhandledRejection', listener);
  }
  return rejections;
}

test('a rejected durable training command reports to its caller and escapes nothing', async () => {
  const module = loadWebviewModule('extension/webview/src/app/useTrainingCommands.ts');
  const failure = new Error('host ack failed');

  const seen = [];
  const rejections = await withFakeWindow(async () => {
    const commands = renderHook(module.useTrainingCommands, () => undefined, {
      requestTrainingPersistence: () => Promise.reject(failure),
      onDurableCommandFailure: (error) => seen.push(error),
    });
    commands.onCardStatusTransition('card-1', 'completed', 'learner finished');
    return withRejectionWatch(async () => undefined);
  });

  assert.deepEqual(seen, [failure], 'the caller must learn that the command did not persist');
  assert.deepEqual(rejections, [], 'the rejection must not reach the global unhandledrejection handler');
});

test('a durable training command that persists reports no failure', async () => {
  const module = loadWebviewModule('extension/webview/src/app/useTrainingCommands.ts');

  const seen = [];
  const persisted = [];
  const rejections = await withFakeWindow(async () => {
    const commands = renderHook(module.useTrainingCommands, () => undefined, {
      requestTrainingPersistence: (commandId, payload) => {
        persisted.push({ commandId, payload });
        return Promise.resolve({ ok: true });
      },
      onDurableCommandFailure: (error) => seen.push(error),
    });
    commands.onCardStatusTransition('card-2', 'completed');
    return withRejectionWatch(async () => undefined);
  });

  assert.deepEqual(seen, [], 'a persisted command is not a failure');
  assert.equal(persisted.length, 1);
  assert.equal(persisted[0].payload.cardId, 'card-2');
  assert.deepEqual(rejections, []);
});

test('a non-durable training command never goes through the persistence bridge', async () => {
  const module = loadWebviewModule('extension/webview/src/app/useTrainingCommands.ts');

  const persisted = [];
  const rejections = await withFakeWindow(async () => {
    const commands = renderHook(module.useTrainingCommands, () => undefined, {
      requestTrainingPersistence: (commandId) => {
        persisted.push(commandId);
        return Promise.resolve({ ok: true });
      },
      onDurableCommandFailure: () => assert.fail('a plain command must not report a durable failure'),
    });
    commands.onRefreshTask('focus area');
    commands.onRefreshDeck();
    commands.onSubmitFlashAnswer({ cardId: 'card-3', answer: 'x' });
    return withRejectionWatch(async () => undefined);
  });

  assert.deepEqual(persisted, [], 'only the eight durable command ids use the persistence bridge');
  assert.deepEqual(rejections, []);
});

test('the resources retry-index button handles its own rejection', () => {
  const source = readSource('extension/webview/src/app/useWorkbenchRuntimeDerivedState.tsx');

  assert.doesNotMatch(
    source,
    /void requestResourceIndex\(\);/,
    'a bare floating call hands the rejection to the global unhandledrejection handler',
  );
  assert.match(
    source,
    /void requestResourceIndex\(\)\.catch\(/,
    'the retry button must own the rejection it is most likely to produce',
  );
  assert.match(
    source,
    /appUiCopy\(layout\.composerLanguage, "资料索引没有完成，请稍后重试。"\)/,
    'the failure reaches the learner in their own language',
  );
});

test('the host message handler wires the durable failure to a localized operation message', () => {
  const handler = readSource('extension/webview/src/app/useWorkbenchHostMessageHandler.ts');
  const helpers = readSource('extension/webview/src/app/helpers/operationMessages.ts');
  const copy = readSource('extension/webview/src/lib/i18n/appUiCopy.ts');

  assert.match(
    handler,
    /onDurableCommandFailure: \(\) => \{\s*setOperationMessage\(\{\s*tone: "error",\s*message: trainingDurableCommandFailureMessage\(layout\.composerLanguage\),/,
    'the failure surfaces as an operation message, not as a bootstrap recovery',
  );
  assert.match(
    helpers,
    /export function trainingDurableCommandFailureMessage\(/,
    'the message is a dedicated helper, not the persistence copy that mentions a coach stream',
  );
  assert.match(copy, /"训练操作没有保存，请重试。": \{/);
  assert.match(copy, /"资料索引没有完成，请稍后重试。": \{/);
});
