'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const path = require('node:path');

const httpClientModulePath = path.resolve(
  __dirname,
  '..',
  'dist',
  'extension',
  'src',
  'core',
  'httpClient.js',
);
const constantsModulePath = path.resolve(
  __dirname,
  '..',
  'dist',
  'extension',
  'src',
  'core',
  'constants.js',
);

// Wall-clock budget for the server to report an abort the client has already
// made. Closing the socket is local work that lands within a tick or two, so
// this budget only has to survive a machine that is busy or throttled. A 1.5s
// race here failed once in a full-suite run and passed in isolation.
const SERVER_ABORT_BUDGET_MS = 10_000;

/**
 * Awaits `promise`, rejecting with `timeoutMessage` only if it is still
 * unsettled after `timeoutMs`. The timer is cleared either way, so a prompt
 * result does not leave the process waiting on the budget.
 */
async function settleWithin(promise, timeoutMs, timeoutMessage) {
  let timer;
  try {
    return await Promise.race([
      promise,
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error(timeoutMessage)), timeoutMs);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

test('provider request timeout is extended but remains bounded', () => {
  const { SIDECAR_DEFAULTS } = require(constantsModulePath);

  assert.equal(SIDECAR_DEFAULTS.requestTimeoutMs, 15_000);
  assert.ok(SIDECAR_DEFAULTS.providerRequestTimeoutMs > SIDECAR_DEFAULTS.requestTimeoutMs);
  assert.ok(SIDECAR_DEFAULTS.providerRequestTimeoutMs <= SIDECAR_DEFAULTS.maxRequestTimeoutMs);
  // The coach turn opts into the full ceiling: reasoning-first gateways can
  // legitimately spend minutes per turn before the first visible frame.
  assert.equal(SIDECAR_DEFAULTS.coachTurnRequestTimeoutMs, 480_000);
  assert.ok(SIDECAR_DEFAULTS.maxRequestTimeoutMs >= SIDECAR_DEFAULTS.coachTurnRequestTimeoutMs);
  assert.ok(SIDECAR_DEFAULTS.providerRequestTimeoutMs <= 90_000);
});

test('postJson exposes only allow-listed workspace conflict metadata', async (t) => {
  const server = http.createServer((_request, response) => {
    response.writeHead(409, { 'content-type': 'application/json' });
    response.end(JSON.stringify({
      detail: {
        code: 'root_id_mismatch',
        category: 'workspace_root',
        path_state: 'unknown',
        message: 'C:\\Users\\secret\\project sk-live-should-not-appear',
      },
    }));
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const address = server.address();
  assert.equal(typeof address, 'object');
  assert.ok(address && 'port' in address);
  const { SidecarHttpClient, SidecarHttpError } = require(httpClientModulePath);

  await assert.rejects(
    () => new SidecarHttpClient().postJson(address.port, '/workspace/classify', { folder_path: 'project' }),
    (error) => {
      assert.ok(error instanceof SidecarHttpError);
      assert.equal(error.statusCode, 409);
      assert.deepEqual(error.metadata, {
        code: 'root_id_mismatch',
        category: 'workspace_root',
        pathState: 'unknown',
      });
      assert.doesNotMatch(error.message, /secret|sk-live|project/i);
      return true;
    },
  );
});

test('postJson aborts an in-flight request when the caller signal fires', async (t) => {
  const server = http.createServer((_request, _response) => {
    // Hold the response open: without signal support the call would wait for
    // the full request timeout.
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const address = server.address();
  assert.equal(typeof address, 'object');
  assert.ok(address && 'port' in address);
  const { SidecarHttpClient, SidecarRequestAbortedError } = require(httpClientModulePath);

  const controller = new AbortController();
  const pending = new SidecarHttpClient().postJson(
    address.port,
    '/session/message',
    { message: 'hi' },
    { signal: controller.signal, timeoutMs: 30_000 },
  );
  setTimeout(() => controller.abort(), 50);
  await assert.rejects(pending, (error) => error instanceof SidecarRequestAbortedError);
});

test('postJson rejects before sending when the signal is already aborted', async () => {
  const { SidecarHttpClient, SidecarRequestAbortedError } = require(httpClientModulePath);
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(
    () => new SidecarHttpClient().postJson(1, '/unused', {}, { signal: controller.signal }),
    (error) => error instanceof SidecarRequestAbortedError,
  );
});

test('putJson sends a JSON PUT request for explicit plan links', async (t) => {
  const requests = [];
  const server = http.createServer((request, response) => {
    const chunks = [];
    request.on('data', (chunk) => chunks.push(chunk));
    request.on('end', () => {
      requests.push({
        method: request.method,
        path: request.url,
        body: JSON.parse(Buffer.concat(chunks).toString('utf8')),
      });
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end(JSON.stringify({ ok: true }));
    });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));

  const address = server.address();
  assert.equal(typeof address, 'object');
  assert.ok(address && 'port' in address);
  const { SidecarHttpClient } = require(httpClientModulePath);
  const response = await new SidecarHttpClient().putJson(address.port, '/plan/global/projects', {
    workspace_id: 'workspace-a',
    project_plan_id: 'plan-a',
  });

  assert.deepEqual(response, { ok: true });
  assert.deepEqual(requests, [
    {
      method: 'PUT',
      path: '/plan/global/projects',
      body: { workspace_id: 'workspace-a', project_plan_id: 'plan-a' },
    },
  ]);
});

test('browse admission is sent on JSON and streaming sidecar requests', async (t) => {
  const requests = [];
  const server = http.createServer((request, response) => {
    requests.push({
      method: request.method,
      path: request.url,
      admission: request.headers['x-trainer-admission-mode'],
    });
    if (request.url === '/stream') {
      response.writeHead(200, { 'content-type': 'text/event-stream' });
      response.end('event: complete\ndata: {"ok":true}\n\n');
      return;
    }
    response.writeHead(200, { 'content-type': 'application/json' });
    response.end(JSON.stringify({ ok: true }));
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));

  const address = server.address();
  assert.equal(typeof address, 'object');
  assert.ok(address && 'port' in address);
  const { SidecarHttpClient } = require(httpClientModulePath);
  const client = new SidecarHttpClient();
  client.setTrainerAdmissionMode('browse');

  assert.deepEqual(await client.getJson(address.port, '/memory/summary'), { ok: true });
  const events = [];
  for await (const event of client.fetchSSE(address.port, '/stream', { message: 'test' })) {
    events.push(event);
  }

  assert.deepEqual(events, [{ event: 'complete', data: '{"ok":true}' }]);
  assert.deepEqual(requests, [
    { method: 'GET', path: '/memory/summary', admission: 'browse' },
    { method: 'POST', path: '/stream', admission: 'browse' },
  ]);
});

test('ignored admission is preserved on every sidecar request', async (t) => {
  const requests = [];
  const server = http.createServer((request, response) => {
    requests.push({
      method: request.method,
      path: request.url,
      admission: request.headers['x-trainer-admission-mode'],
    });
    response.writeHead(200, { 'content-type': 'application/json' });
    response.end(JSON.stringify({ ok: true }));
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));

  const address = server.address();
  assert.equal(typeof address, 'object');
  assert.ok(address && 'port' in address);
  const { SidecarHttpClient } = require(httpClientModulePath);
  const client = new SidecarHttpClient();
  client.setTrainerAdmissionMode('ignored');

  assert.deepEqual(await client.getJson(address.port, '/resource/search'), { ok: true });
  assert.deepEqual(await client.postJson(address.port, '/resource/upload', { name: 'notes' }), { ok: true });
  assert.deepEqual(await client.putJson(address.port, '/sandbox/root', { clear: true }), { ok: true });

  assert.deepEqual(requests, [
    { method: 'GET', path: '/resource/search', admission: 'ignored' },
    { method: 'POST', path: '/resource/upload', admission: 'ignored' },
    { method: 'PUT', path: '/sandbox/root', admission: 'ignored' },
  ]);
});

test('postJson accepts a bounded extended timeout for a delayed coach message', async (t) => {
  const server = http.createServer((_request, response) => {
    setTimeout(() => {
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end(JSON.stringify({ ok: true, delayed: true }));
    }, 80);
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));

  const address = server.address();
  assert.equal(typeof address, 'object');
  assert.ok(address && 'port' in address);
  const { SidecarHttpClient } = require(httpClientModulePath);

  const response = await new SidecarHttpClient().postJson(
    address.port,
    '/session/message',
    { message: 'Continue the coach session.' },
    // The 80ms simulated delay is the subject here; the deadline must keep a
    // wide margin so parallel suite load cannot turn it into a flaky abort
    // (the timeout ceiling invariants are asserted in their own test above).
    { timeoutMs: 2000 },
  );

  assert.deepEqual(response, { ok: true, delayed: true });
});

test('postJson aborts a delayed coach message once its finite deadline elapses', async (t) => {
  let resolveAborted;
  const serverObservedAbort = new Promise((resolve) => {
    resolveAborted = resolve;
  });
  const server = http.createServer((request, response) => {
    const responseTimer = setTimeout(() => {
      if (!response.destroyed) {
        response.writeHead(200, { 'content-type': 'application/json' });
        response.end(JSON.stringify({ ok: true }));
      }
    }, 250);
    request.once('aborted', () => {
      clearTimeout(responseTimer);
      resolveAborted(true);
    });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));

  const address = server.address();
  assert.equal(typeof address, 'object');
  assert.ok(address && 'port' in address);
  const { SidecarHttpClient } = require(httpClientModulePath);

  await assert.rejects(
    new SidecarHttpClient().postJson(
      address.port,
      '/session/message',
      { message: 'Continue the coach session.' },
      { timeoutMs: 50 },
    ),
    /timed out after 50ms: POST \/session\/message/i,
  );
  // The rejection above is the client's own deadline; this is the proof that
  // the deadline closed the request instead of only abandoning the promise.
  await settleWithin(
    serverObservedAbort,
    SERVER_ABORT_BUDGET_MS,
    'The server never observed the aborted POST /session/message within '
      + `${SERVER_ABORT_BUDGET_MS}ms: the client rejected on its deadline `
      + 'but left the request open.',
  );
});

test('fetchSSE accepts a bounded extended timeout for a delayed coach stream', async (t) => {
  const server = http.createServer((_request, response) => {
    setTimeout(() => {
      response.writeHead(200, { 'content-type': 'text/event-stream' });
      response.end('event: complete\ndata: {"ok":true,"delayed":true}\n\n');
    }, 80);
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));

  const address = server.address();
  assert.equal(typeof address, 'object');
  assert.ok(address && 'port' in address);
  const { SidecarHttpClient } = require(httpClientModulePath);
  const events = [];

  for await (const event of new SidecarHttpClient().fetchSSE(
    address.port,
    '/session/message/stream',
    { message: 'Continue the coach session.' },
    // Same margin rule as the postJson acceptance case above: the simulated
    // 80ms delay is the subject, not a 200ms knife edge under suite load.
    { timeoutMs: 2000 },
  )) {
    events.push(event);
  }

  assert.deepEqual(events, [{ event: 'complete', data: '{"ok":true,"delayed":true}' }]);
});

test('fetchSSE preserves recoverable SSE error frames before completion', async (t) => {
  const server = http.createServer((_request, response) => {
    response.writeHead(200, { 'content-type': 'text/event-stream' });
    response.end(
      'event: error\n' +
        'data: {"error":"buffered provider","recoverable":true,"terminal":false,"degraded":true}\n\n' +
        'event: complete\n' +
        'data: {"ok":true}\n\n',
    );
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));

  const address = server.address();
  assert.equal(typeof address, 'object');
  assert.ok(address && 'port' in address);
  const { SidecarHttpClient } = require(httpClientModulePath);
  const events = [];

  for await (const event of new SidecarHttpClient().fetchSSE(
    address.port,
    '/session/message/stream',
    { message: 'Continue the coach session.' },
  )) {
    events.push(event);
  }

  assert.deepEqual(events, [
    {
      event: 'error',
      data: '{"error":"buffered provider","recoverable":true,"terminal":false,"degraded":true}',
    },
    { event: 'complete', data: '{"ok":true}' },
  ]);
});

test('fetchSSE parses LF and CRLF frames when delimiters cross response chunks', async (t) => {
  const server = http.createServer((_request, response) => {
    response.writeHead(200, { 'content-type': 'text/event-stream' });
    response.write('event: status\r');
    setTimeout(() => {
      response.write('\ndata: {"phase":"requesting_model"}\r\n\r');
      setTimeout(() => {
        response.end(
          '\nevent: complete\n' +
            'data: {"ok":true}\n\n',
        );
      }, 5);
    }, 5);
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));

  const address = server.address();
  assert.equal(typeof address, 'object');
  assert.ok(address && 'port' in address);
  const { SidecarHttpClient } = require(httpClientModulePath);
  const events = [];

  for await (const event of new SidecarHttpClient().fetchSSE(
    address.port,
    '/session/message/stream',
    { message: 'Continue the coach session.' },
  )) {
    events.push(event);
  }

  assert.deepEqual(events, [
    { event: 'status', data: '{"phase":"requesting_model"}' },
    { event: 'complete', data: '{"ok":true}' },
  ]);
});

test('fetchSSE aborts a delayed coach stream once its finite deadline elapses', async (t) => {
  let resolveAborted;
  const serverObservedAbort = new Promise((resolve) => {
    resolveAborted = resolve;
  });
  const server = http.createServer((request, response) => {
    const responseTimer = setTimeout(() => {
      if (!response.destroyed) {
        response.writeHead(200, { 'content-type': 'text/event-stream' });
        response.end('event: complete\ndata: {"ok":true}\n\n');
      }
    }, 250);
    request.once('aborted', () => {
      clearTimeout(responseTimer);
      resolveAborted(true);
    });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));

  const address = server.address();
  assert.equal(typeof address, 'object');
  assert.ok(address && 'port' in address);
  const { SidecarHttpClient } = require(httpClientModulePath);

  await assert.rejects(
    async () => {
      for await (const _event of new SidecarHttpClient().fetchSSE(
        address.port,
        '/session/message/stream',
        { message: 'Continue the coach session.' },
        { timeoutMs: 50 },
      )) {
        // This response should be aborted before the server emits an event.
      }
    },
    /timed out after 50ms: POST \/session\/message\/stream/i,
  );
  // Same proof as the POST above, for the streaming lane: the deadline closed
  // the request on the server, not merely the promise on the client.
  await settleWithin(
    serverObservedAbort,
    SERVER_ABORT_BUDGET_MS,
    'The server never observed the aborted POST /session/message/stream within '
      + `${SERVER_ABORT_BUDGET_MS}ms: the client rejected on its deadline `
      + 'but left the stream open.',
  );
});

test('fetchSSE refreshes its idle deadline on incoming chunks so active long streams complete', async (t) => {
  const server = http.createServer((_request, response) => {
    response.writeHead(200, { 'content-type': 'text/event-stream' });
    let step = 0;
    const timer = setInterval(() => {
      step += 1;
      if (step <= 4) {
        response.write(`data: {"chunk":"part-${step} "}\n\n`);
      } else {
        clearInterval(timer);
        response.end('event: complete\ndata: {"ok":true}\n\n');
      }
    }, 40);
    response.once('close', () => clearInterval(timer));
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));

  const address = server.address();
  assert.equal(typeof address, 'object');
  assert.ok(address && 'port' in address);
  const { SidecarHttpClient } = require(httpClientModulePath);
  const events = [];

  // Total stream spans ~200ms > 110ms timeoutMs, but each chunk arrives every 40ms.
  for await (const event of new SidecarHttpClient().fetchSSE(
    address.port,
    '/session/message/stream',
    { message: 'Long active derivation' },
    { timeoutMs: 110 },
  )) {
    events.push(event);
  }

  assert.equal(events.filter((ev) => ev.event === 'message').length, 4);
  assert.equal(events[events.length - 1].event, 'complete');
});
