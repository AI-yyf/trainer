"use strict";

const assert = require("node:assert/strict");
const test = require("node:test");

const { loadWebviewModuleAsync } = require("./helpers/loadWebviewModule");

/**
 * The Browser Side Panel's conversation identity.
 *
 * A draft belongs to the conversation it was typed in. The workbench scopes a
 * draft by the session id, so switching conversations must actually move the
 * panel onto the new session — otherwise the panel keeps the old
 * conversation, and the old conversation's unsent draft, while the learner
 * believes they started a new one.
 *
 * The webview only applies a snapshot that its sync cursor accepts
 * (`decideWebviewSync`). A bootstrap that arrives under the previous
 * generation but a different session id is rejected: the panel would keep
 * showing the old conversation. A conversation switch is therefore a new
 * generation.
 */

const WAIT_MS = 2000;

const AUTH = {
  "trainerCapture.baseUrl": "http://127.0.0.1:8765",
  "trainerCapture.credential": "paired-credential",
  "trainerCapture.workspaceId": "ws-sidepanel",
  "trainerCapture.workspaceName": "Side Panel Workspace",
};

function jsonResponse(status, body) {
  return { ok: status >= 200 && status < 300, status, json: async () => body };
}

async function createHarness({ respond }) {
  const { createChromeSidePanelTransport } = await loadWebviewModuleAsync(
    "src/lib/chromeSidePanelTransport.ts",
  );
  const stored = { ...AUTH };
  const events = [];
  const transport = createChromeSidePanelTransport({
    platform: {
      storageGet: async (defaults) => ({ ...defaults, ...stored }),
      storageSet: async (items) => {
        Object.assign(stored, items);
      },
      sendRuntimeMessage: async () => ({}),
      queryActiveTab: async () => undefined,
      fetchFn: async (url) => {
        const target = String(url);
        events.push({ kind: "fetch", url: target });
        return respond(target);
      },
    },
  });
  transport.subscribe((message) => events.push({ kind: "message", message }));
  return { transport, events, stored };
}

/** The bootstrap messages the transport emitted, in order. */
const bootstraps = (events) =>
  events
    .filter((event) => event.kind === "message" && event.message.type === "bootstrap")
    .map((event) => event.message);

/** Waits until `count` bootstraps have been emitted. */
async function waitForBootstraps(events, count) {
  const deadline = Date.now() + WAIT_MS;
  while (Date.now() < deadline) {
    if (bootstraps(events).length >= count) return bootstraps(events);
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error(`Only ${bootstraps(events).length} of ${count} bootstraps arrived.`);
}

test("a new conversation advances the sync generation, so the webview applies it", async () => {
  const { decideWebviewSync, appliedWebviewSyncCursor } = await loadWebviewModuleAsync(
    "../../shared/src/webviewSync.ts",
  );
  const { transport, events } = await createHarness({
    respond: (url) => {
      if (url.includes("/browser/chat/session/new")) {
        return jsonResponse(200, { session_id: "session-B", messages: [], contextId: "ws-sidepanel" });
      }
      if (url.includes("/browser/chat/bootstrap")) {
        return jsonResponse(200, { session_id: "session-A", messages: [], contextId: "ws-sidepanel" });
      }
      return jsonResponse(200, {});
    },
  });

  transport.postMessage({ type: "request/bootstrap" });
  const [first] = await waitForBootstraps(events, 1);
  assert.equal(first.sync.sessionId, "session-A");
  assert.equal(first.payload.sessionLabel, "session-A", "the panel names the conversation it shows");

  transport.postMessage({ type: "command/execute", payload: { commandId: "trainer.session.new" } });
  const [, second] = await waitForBootstraps(events, 2);
  assert.equal(second.sync.sessionId, "session-B", "the new conversation replaces the old one");
  assert.equal(second.payload.sessionLabel, "session-B");

  // The webview's own rule decides whether the panel moves: a snapshot under
  // a new generation is applied, one under the old generation is rejected.
  const cursor = appliedWebviewSyncCursor(first.sync);
  assert.equal(
    decideWebviewSync(cursor, second.sync),
    "apply",
    "the new conversation's snapshot must be applied by the webview",
  );
  assert.ok(
    second.sync.generation > first.sync.generation,
    `a conversation switch is a new scope: generation ${first.sync.generation} → ${second.sync.generation}`,
  );
});

test("opening another conversation from the history moves the panel onto it", async () => {
  const { decideWebviewSync, appliedWebviewSyncCursor } = await loadWebviewModuleAsync(
    "../../shared/src/webviewSync.ts",
  );
  const { transport, events } = await createHarness({
    respond: (url) => {
      if (url.includes("session_id=session-A")) {
        return jsonResponse(200, { session_id: "session-A", messages: [], contextId: "ws-sidepanel" });
      }
      if (url.includes("/browser/chat/bootstrap")) {
        return jsonResponse(200, { session_id: "session-B", messages: [], contextId: "ws-sidepanel" });
      }
      return jsonResponse(200, {});
    },
  });

  transport.postMessage({ type: "request/bootstrap" });
  const [first] = await waitForBootstraps(events, 1);
  assert.equal(first.sync.sessionId, "session-B");

  transport.postMessage({
    type: "command/execute",
    payload: { commandId: "trainer.session.select", payload: { sessionId: "session-A" } },
  });
  const [, second] = await waitForBootstraps(events, 2);
  assert.equal(second.sync.sessionId, "session-A", "the history opens the session that was asked for");

  const cursor = appliedWebviewSyncCursor(first.sync);
  assert.equal(
    decideWebviewSync(cursor, second.sync),
    "apply",
    "the requested conversation's snapshot must be applied by the webview",
  );
});
