import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const extensionRoot = path.resolve(__dirname, '..');
const require = createRequire(import.meta.url);
const { loadWithVscodeMock } = require('./helpers/loadWithVscodeMock');

test('WebviewHostController queues pre-ready messages, deduplicates by key, flushes on ready, and cleans up on dispose', async () => {
  const { WebviewHostController } = loadWithVscodeMock(
    path.join(extensionRoot, 'dist', 'extension', 'src', 'host', 'webviewHostController.js'),
    {},
  );
  const controller = new WebviewHostController({ maxQueueSize: 4 });
  const received = [];
  controller.attach({
    postMessage: async (msg) => {
      received.push(msg);
      return true;
    },
  });

  await controller.postMessage({ type: 'state', v: 1 }, { dedupeKey: 'state' });
  await controller.postMessage({ type: 'state', v: 2 }, { dedupeKey: 'state' });
  await controller.postMessage({ type: 'notice', text: 'hi' });
  assert.equal(controller.pendingCount(), 2);
  assert.equal(received.length, 0);

  const flushed = await controller.markReady();
  assert.equal(flushed, 2);
  assert.deepEqual(received, [
    { type: 'state', v: 2 },
    { type: 'notice', text: 'hi' },
  ]);

  const first = await controller.postMessage({ type: 'sync', rev: 1 }, { dedupeSignature: 'rev-1' });
  const dup = await controller.postMessage({ type: 'sync', rev: 1 }, { dedupeSignature: 'rev-1' });
  assert.equal(first, true);
  assert.equal(dup, false);

  controller.dispose();
  assert.equal(controller.isReady(), false);
  assert.equal(await controller.postMessage({ type: 'after-dispose' }), false);
});

test('createReadinessTransitionWatcher only triggers rehydration on non-ready -> ready transitions and catches errors', async () => {
  const { createReadinessTransitionWatcher } = await import('../dist/extension/src/host/sidecarManager.js');
  let readyCalls = 0;
  let caughtError = null;
  const watcher = createReadinessTransitionWatcher({
    onBecameReady: async () => {
      readyCalls += 1;
      if (readyCalls === 2) {
        throw new Error('boom');
      }
    },
    onError: (err) => {
      caughtError = err;
    },
  });

  watcher.handleStatus({ lifecycle: 'starting', host: '127.0.0.1', canStart: true });
  watcher.handleStatus({ lifecycle: 'ready', host: '127.0.0.1', canStart: true });
  watcher.handleStatus({ lifecycle: 'ready', host: '127.0.0.1', canStart: true });
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(readyCalls, 1);
  assert.equal(caughtError, null);

  watcher.handleStatus({ lifecycle: 'stopped', host: '127.0.0.1', canStart: true });
  watcher.handleStatus({ lifecycle: 'ready', host: '127.0.0.1', canStart: true });
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(readyCalls, 2);
  assert.ok(caughtError instanceof Error);
});

test('WorkspaceTrustAndRootsCoordinator serializes multi-root switches and wakes sidecar after trust grant', async () => {
  const { WorkspaceTrustAndRootsCoordinator } = await import('../dist/extension/src/host/workspaceTrustAndRoots.js');
  const coord = new WorkspaceTrustAndRootsCoordinator();

  assert.equal(coord.shouldWakeSidecarOnTrustGrant({ isVisible: false, sidecarLifecycle: 'idle' }), false);
  coord.markSurfaceOpened();
  assert.equal(coord.shouldWakeSidecarOnTrustGrant({ isVisible: false, sidecarLifecycle: 'idle' }), true);

  const order = [];
  let staleObserved = false;
  const p1 = coord.enqueueRootSwitch(async ({ isStale }) => {
    await new Promise((r) => setTimeout(r, 15));
    staleObserved = isStale();
    order.push('first');
  });
  const p2 = coord.enqueueRootSwitch(async ({ isStale }) => {
    assert.equal(isStale(), false);
    order.push('second');
  });
  await Promise.all([p1, p2]);
  assert.deepEqual(order, ['first', 'second']);
  assert.equal(staleObserved, true);
});

test('pdfjsViewer resolves pdfjs-dist locally, allows untrusted open, and formats ask-coach payloads', async () => {
  const { resolvePdfJsAssets, canOpenPdfLocally, buildPdfSelectionAskPayload } = loadWithVscodeMock(
    path.join(extensionRoot, 'dist', 'extension', 'src', 'features', 'pdf', 'pdfjsViewer.js'),
    {},
  );
  const assets = resolvePdfJsAssets(extensionRoot);
  assert.equal(assets.available, true);
  assert.ok(assets.pdfjsModulePath.endsWith('pdf.mjs'));
  assert.equal(canOpenPdfLocally(false), true);

  const payload = buildPdfSelectionAskPayload({
    filePath: '/tmp/notes.pdf',
    pageNumber: 3,
    selectedText: 'Gradient descent updates parameters.',
    question: 'Why does learning rate matter?',
  });
  assert.equal(payload.fileName, 'notes.pdf');
  assert.equal(payload.pageNumber, 3);
  assert.match(payload.prompt, /\[PDF notes\.pdf p\.3\]/);
});
