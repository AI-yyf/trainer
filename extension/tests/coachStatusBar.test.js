'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');

const { loadWithVscodeMock } = require('./helpers/loadWithVscodeMock');

const modulePath = path.resolve(__dirname, '..', 'dist', 'extension', 'src', 'core', 'coachStatusBar.js');

function createVscodeMock() {
  const items = [];
  return {
    StatusBarAlignment: { Left: 1, Right: 2 },
    window: {
      createStatusBarItem(alignment, priority) {
        const item = {
          alignment,
          priority,
          text: '',
          command: undefined,
          tooltip: undefined,
          visible: false,
          show() {
            this.visible = true;
          },
          hide() {
            this.visible = false;
          },
          dispose() {
            this.visible = false;
            this.disposed = true;
          },
        };
        items.push(item);
        return item;
      },
    },
    __items: items,
  };
}

function bootstrap({ phase, due, language = 'zh-CN' } = {}) {
  return {
    memory: {
      dueReviews: Array.from({ length: due ?? 0 }, () => ({ id: 'review' })),
      workspace: { responseLanguage: language },
    },
    workspaceTrainingState: {
      activeTrainingCardRouting: phase
        ? { selectedCard: { learningPhase: phase, title: 'Practice' } }
        : undefined,
    },
  };
}

test('the status bar is silent without a pending verification or a due review', () => {
  const vscodeMock = createVscodeMock();
  const { CoachStatusBar, deriveCoachStatusBar } = loadWithVscodeMock(modulePath, vscodeMock);
  const bar = new CoachStatusBar();
  const [item] = vscodeMock.__items;

  assert.deepEqual(deriveCoachStatusBar(undefined), { awaitingVerification: false, dueReviews: 0 });
  assert.deepEqual(deriveCoachStatusBar(bootstrap({ phase: 'try', due: 0 })), {
    awaitingVerification: false,
    dueReviews: 0,
  });
  bar.refresh(bootstrap({ phase: 'try', due: 0 }));
  assert.equal(item.visible, false);
  assert.equal(item.command, undefined);
});

test('a practice waiting to be verified is one quiet line that verifies the file', () => {
  const vscodeMock = createVscodeMock();
  const { CoachStatusBar } = loadWithVscodeMock(modulePath, vscodeMock);
  const bar = new CoachStatusBar();
  const [item] = vscodeMock.__items;

  bar.refresh(bootstrap({ phase: 'verify', due: 0 }));

  assert.equal(item.visible, true);
  assert.equal(item.text, '$(book) Trainer: 待验证');
  assert.match(item.tooltip, /校验当前文件/);
  assert.equal(item.command, 'trainer.evaluate.currentFile');
});

test('due reviews name their count and open the review queue', () => {
  const vscodeMock = createVscodeMock();
  const { CoachStatusBar } = loadWithVscodeMock(modulePath, vscodeMock);
  const bar = new CoachStatusBar();
  const [item] = vscodeMock.__items;

  bar.refresh(bootstrap({ due: 3 }));
  assert.equal(item.text, '$(book) Trainer: 3 项待复习');
  assert.equal(item.command, 'trainer.review.openQueue');

  // Both at once: the check the learner owes comes first, the count follows.
  bar.refresh(bootstrap({ phase: 'verify', due: 2 }));
  assert.equal(item.text, '$(book) Trainer: 待验证 · 2 项待复习');
  assert.equal(item.command, 'trainer.evaluate.currentFile');

  // English when the learner works in English.
  bar.refresh(bootstrap({ phase: 'verify', due: 1, language: 'en-US' }));
  assert.equal(item.text, '$(book) Trainer: verify · 1 due');
});

test('the line disappears again once nothing is pending', () => {
  const vscodeMock = createVscodeMock();
  const { CoachStatusBar } = loadWithVscodeMock(modulePath, vscodeMock);
  const bar = new CoachStatusBar();
  const [item] = vscodeMock.__items;

  bar.refresh(bootstrap({ due: 1 }));
  assert.equal(item.visible, true);
  bar.refresh(bootstrap({ due: 0 }));
  assert.equal(item.visible, false);
  assert.equal(item.command, undefined);
  assert.equal(item.text, '');

  bar.dispose();
  assert.equal(item.disposed, true);
});
