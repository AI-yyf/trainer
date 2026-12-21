"use strict";

const assert = require("node:assert/strict");
const test = require("node:test");
const { loadWebviewModuleAsync: loadWebviewModule } = require("./helpers/loadWebviewModule");

const repoRoot = require("node:path").resolve(__dirname, "../..");
const sharedRoot = require("node:path").join(repoRoot, "extension", "webview");

/**
 * The browser panel runs the same workbench as VS Code, so its training lane
 * has to carry the whole attempt: start, draft, evidence, return.
 *
 * Before this, the panel started an attempt and recorded the practice return
 * but never sent the draft or the evidence, so the work in between was lost and
 * the attempt stayed open.
 */
async function loadTransport() {
  const originalWindow = global.window;
  global.window = {
    __TRAINER_SURFACE__: "sidebar",
    localStorage: { getItem: () => null, setItem: () => undefined },
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
    dispatchEvent: () => true,
  };
  try {
    const transport = await loadWebviewModule("src/lib/chromeSidePanelTransport.ts");
    const commands = await loadWebviewModule("../../shared/src/commands.ts");
    return { transport, commands };
  } finally {
    global.window = originalWindow;
  }
}

test("the browser training lane carries the whole attempt", async () => {
  const { transport, commands } = await loadTransport();
  const { trainerCommands } = commands;

  const start = transport.buildTrainingLaneRequest(
    trainerCommands.trainingAttemptStart,
    { cardId: "card-1" },
    "session-1",
    "request-1",
    "en-US",
  );
  assert.equal(start.lanePath, "/v1/learning/training/attempts");
  assert.equal(start.body.op, "start");
  assert.equal(start.body.card_id, "card-1");

  const update = transport.buildTrainingLaneRequest(
    trainerCommands.trainingAttemptUpdate,
    { attemptId: "attempt-1", cardId: "card-1", answerDraft: "the boundary check" },
    "session-1",
    "request-2",
    "en-US",
  );
  assert.equal(update.lanePath, "/v1/learning/training/attempts");
  assert.equal(update.body.op, "update");
  assert.equal(update.body.attempt_id, "attempt-1");
  assert.equal(update.body.answer_draft, "the boundary check");

  const evidence = transport.buildTrainingLaneRequest(
    trainerCommands.trainingAttemptEvidence,
    {
      attemptId: "attempt-1",
      artifactHash: "sha256:abc",
      result: "passed",
      runnerVersion: "trainer-browser-panel",
      executionLocation: "browser_panel",
      limitations: ["learner_self_report"],
    },
    "session-1",
    "request-3",
    "en-US",
  );
  assert.equal(evidence.lanePath, "/v1/learning/training/attempts");
  assert.equal(evidence.body.op, "evidence");
  assert.equal(evidence.body.attempt_id, "attempt-1");
  assert.equal(evidence.body.artifact_hash, "sha256:abc");
  assert.equal(evidence.body.result, "passed");
  assert.deepEqual(evidence.body.limitations, ["learner_self_report"]);

  const returned = transport.buildTrainingLaneRequest(
    trainerCommands.trainingPracticeReturn,
    { cardId: "card-1", passed: true, summary: "the boundary check" },
    "session-1",
    "request-4",
    "en-US",
  );
  assert.equal(returned.lanePath, "/v1/learning/training/cards");
  assert.equal(returned.body.op, "practice_return");
  assert.equal(returned.body.card_id, "card-1");
});

test("the browser lane can start a card, so a minted practice can be shown", async () => {
  const { transport, commands } = await loadTransport();
  const { trainerCommands } = commands;

  const start = transport.buildTrainingLaneRequest(
    trainerCommands.trainingCardLibrary,
    { cardId: "card-9", action: "start" },
    "session-1",
    "request-5",
    "en-US",
  );
  assert.equal(start.lanePath, "/v1/learning/training/cards");
  assert.equal(start.body.op, "library");
  assert.equal(start.body.card_id, "card-9");
  assert.equal(start.body.action, "start");
});
