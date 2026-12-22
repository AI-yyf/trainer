'use strict';

const assert = require('node:assert/strict');
const path = require('node:path');
const test = require('node:test');

const { loadWithVscodeMock } = require('./helpers/loadWithVscodeMock');
const {
  loadWebviewModule,
  renderWebviewComponent,
  withFakeWindow,
} = require('./helpers/loadWebviewModule');

const trainingCommandsModulePath = path.resolve(__dirname, '..', 'dist', 'extension', 'src', 'commands', 'trainingCommands.js');
const workbenchDataModulePath = path.resolve(__dirname, '..', 'dist', 'extension', 'src', 'core', 'workbenchData.js');

const ALL_LOCALES = ['zh-CN', 'en-US', 'es-ES', 'fr-FR', 'de-DE', 'ja-JP', 'ko-KR', 'pt-BR'];

function createHostContext(overrides = {}) {
  const postCalls = [];
  const synced = [];
  const { createDefaultBootstrapData } = require(workbenchDataModulePath);
  const hostState = {
    workspace: {
      trusted: true,
      workspaceName: 'review-audit',
      activeFile: '/ws/app.py',
      recentFiles: [],
      recentEditedFiles: [],
      workspaceFolder: '/ws',
    },
    sidecar: { lifecycle: 'ready', host: '127.0.0.1', port: 34891, canStart: true },
    bootstrap: createDefaultBootstrapData(
      { trusted: true, workspaceFolder: '/ws', activeFile: '/ws/app.py', recentFiles: [], recentEditedFiles: [] },
      undefined,
      { lifecycle: 'ready', host: '127.0.0.1', port: 34891, canStart: true },
    ),
  };
  return {
    __postCalls: postCalls,
    __synced: synced,
    providerStore: {
      getConfig: () => overrides.providerConfig,
      getApiKey: async () => overrides.apiKey,
    },
    workspaceTrust: { isTrusted: () => true },
    sidecarManager: {
      getStatus: () => hostState.sidecar,
      ensureRunning: async () => hostState.sidecar,
    },
    sidecarClient: {
      postJson: async (port, reqPath, body) => {
        postCalls.push([port, reqPath, body]);
        if (reqPath === '/training/flashcard/answer') {
          return { correct: true, score: 1, detail: 'ok' };
        }
        return { ok: true, detail: 'ok' };
      },
      getJson: async () => ({
        memory: { workspace: { workspace_id: '/ws' }, training_card_candidates: [], training_event_ledger: [] },
      }),
    },
    outputChannel: { appendLine() {} },
    workbench: {
      show: async () => undefined,
      revealActiveSurface: async () => undefined,
      syncState: async () => { synced.push(true); },
      postMessage: async () => undefined,
    },
    patchWorkbenchData: async () => undefined,
    getHostState: () => hostState,
    getSessionId: () => 'session-review-audit',
  };
}

test('trainingReviewQueueActionCommand normalizes legacy action=start to accept with exact 8-key payload', async () => {
  const vscodeMock = { commands: { async executeCommand() { return undefined; } } };
  const { trainingReviewQueueActionCommand } = loadWithVscodeMock(trainingCommandsModulePath, vscodeMock);
  const ctx = createHostContext();

  const res = await trainingReviewQueueActionCommand(ctx, {
    concept: 'Python 装饰器',
    action: 'start',
    focusArea: 'Python 装饰器',
    taskHint: '复习 functools.wraps',
  });

  assert.equal(res.ok, true);
  const [, reqPath, body] = ctx.__postCalls[0];
  assert.equal(reqPath, '/v1/learning/reviews/action');
  assert.deepEqual(body, {
    workspace_id: '/ws',
    concept: 'Python 装饰器',
    action: 'accept',
    scope: 'single',
    batch_limit: 4,
    focus_area: 'Python 装饰器',
    task_hint: '复习 functools.wraps',
    note: '',
  });
});

test('trainingFlashcardAnswerCommand forwards optional rating only when provided', async () => {
  const vscodeMock = { commands: { async executeCommand() { return undefined; } } };
  const { trainingFlashcardAnswerCommand } = loadWithVscodeMock(trainingCommandsModulePath, vscodeMock);
  const ctx = createHostContext();

  await trainingFlashcardAnswerCommand(ctx, {
    cardId: 'card-rate-1',
    learnerAnswer: 'PUT',
    selectedOptionIndex: 1,
    rating: 'good',
  });
  await trainingFlashcardAnswerCommand(ctx, {
    cardId: 'card-rate-2',
    learnerAnswer: 'PUT',
    selectedOptionIndex: 1,
  });

  assert.equal(ctx.__postCalls[0][2].rating, 'good');
  assert.equal('rating' in ctx.__postCalls[1][2], false);
});

test('interactiveFlashcardCopy covers all 8 locales with non-empty localized copy', () => {
  const { INTERACTIVE_FLASHCARD_COPY } = loadWebviewModule('components/training/interactiveFlashcardCopy.ts');
  for (const locale of ALL_LOCALES) {
    const entry = INTERACTIVE_FLASHCARD_COPY[locale];
    assert.ok(entry, `Missing locale ${locale}`);
    assert.ok(entry.reviewCardBadge.trim().length > 0);
    assert.ok(entry.submitAnswer.trim().length > 0);
    assert.ok(entry.retryCard.trim().length > 0);
    assert.ok(entry.blankLabel(0).trim().length > 0);
    for (const mode of ['single_choice', 'multiple_choice', 'true_false', 'fill_blank', 'sorting', 'text']) {
      assert.ok(entry.modeLabels[mode].trim().length > 0, `Missing mode ${mode} in ${locale}`);
    }
    for (const rating of ['again', 'hard', 'good', 'easy']) {
      assert.ok(entry.ratings[rating].trim().length > 0, `Missing rating ${rating} in ${locale}`);
    }
  }
});

test('InteractiveFlashcardPanel renders MCQ, multi-select, fill-blank, sorting, open recall without premature answer spoilers', () => {
  withFakeWindow(() => {
    // 1. Active single-choice card: shows A/B/C buttons + submit, NEVER reveals expectedAnswer beforehand
    const mcqActiveHtml = renderWebviewComponent(
      'components/training/InteractiveFlashcardPanel.tsx',
      'InteractiveFlashcardPanel',
      {
        language: 'zh-CN',
        cardId: 'flash-mcq-1',
        selectedCardStatus: 'active',
        cardOverride: {
          cardId: 'flash-mcq-1',
          type: 'flash',
          answerMode: 'single_choice',
          choices: ['POST', 'PUT', 'PATCH'],
          expectedAnswer: 'PUT',
          status: 'active',
        },
      },
    );
    assert.match(mcqActiveHtml, /data-flash-mode="single_choice"/);
    assert.match(mcqActiveHtml, /data-flash-choice-index="0"[^>]*>[\s\S]*?<kbd[^>]*>A<\/kbd>[\s\S]*?POST/);
    assert.match(mcqActiveHtml, /data-flash-choice-index="1"[^>]*>[\s\S]*?<kbd[^>]*>B<\/kbd>[\s\S]*?PUT/);
    assert.match(mcqActiveHtml, /data-flash-badge="true">单选题</);
    assert.doesNotMatch(mcqActiveHtml, /复习卡 ·/);
    assert.doesNotMatch(mcqActiveHtml, /training-flash-panel__hint/);
    assert.match(mcqActiveHtml, /data-flash-submit="true"/);
    assert.doesNotMatch(mcqActiveHtml, /data-flash-expected-answer="true"/);
    assert.doesNotMatch(mcqActiveHtml, /data-flash-rating=/);

    // 2. Answered card: reveals reference answer + FSRS rating buttons (again/hard/good/easy)
    const mcqAnsweredHtml = renderWebviewComponent(
      'components/training/InteractiveFlashcardPanel.tsx',
      'InteractiveFlashcardPanel',
      {
        language: 'en-US',
        cardId: 'flash-mcq-1',
        selectedCardStatus: 'answered',
        cardOverride: {
          cardId: 'flash-mcq-1',
          type: 'flash',
          answerMode: 'single_choice',
          choices: ['POST', 'PUT', 'PATCH'],
          expectedAnswer: 'PUT',
          learnerAnswer: 'PUT',
          status: 'answered',
        },
      },
    );
    assert.match(mcqAnsweredHtml, /data-flash-expected-answer="true"/);
    assert.match(mcqAnsweredHtml, /data-flash-rating="again"/);
    assert.match(mcqAnsweredHtml, /data-flash-rating="hard"/);
    assert.match(mcqAnsweredHtml, /data-flash-rating="good"/);
    assert.match(mcqAnsweredHtml, /data-flash-rating="easy"/);

    // 3. Needs-primer card: shows retry control + interactive choices, NEVER misleading FSRS ratings
    const retryHtml = renderWebviewComponent(
      'components/training/InteractiveFlashcardPanel.tsx',
      'InteractiveFlashcardPanel',
      {
        language: 'zh-CN',
        cardId: 'flash-mcq-1',
        selectedCardStatus: 'needs_primer',
        cardOverride: {
          cardId: 'flash-mcq-1', type: 'flash', answerMode: 'single_choice',
          choices: ['POST', 'PUT'], expectedAnswer: 'PUT', learnerAnswer: 'POST', status: 'needs_primer',
        },
      },
    );
    assert.match(retryHtml, /data-flash-retry="true"/);
    assert.match(retryHtml, /data-flash-choice-index="0"/);
    assert.doesNotMatch(retryHtml, /data-flash-rating=/);

    // 3b. Reopened/retried active card carrying stale learnerAnswer restores controls & never spoils expectedAnswer
    const reopenedHtml = renderWebviewComponent(
      'components/training/InteractiveFlashcardPanel.tsx',
      'InteractiveFlashcardPanel',
      {
        language: 'en-US',
        cardId: 'flash-mcq-1',
        selectedCardStatus: 'active',
        cardOverride: {
          cardId: 'flash-mcq-1', type: 'flash', answerMode: 'single_choice',
          choices: ['POST', 'PUT'], expectedAnswer: 'PUT', learnerAnswer: 'POST', status: 'active',
        },
      },
    );
    assert.match(reopenedHtml, /data-flash-choice-index="0"/);
    assert.match(reopenedHtml, /data-flash-submit="true"/);
    assert.doesNotMatch(reopenedHtml, /data-flash-expected-answer="true"/);
    assert.doesNotMatch(reopenedHtml, /data-flash-feedback="true"/);

    // 4. Fill-blank card: renders compact text inputs (never a competing textarea)
    const fillHtml = renderWebviewComponent(
      'components/training/InteractiveFlashcardPanel.tsx',
      'InteractiveFlashcardPanel',
      {
        language: 'en-US',
        cardId: 'flash-fill-1',
        promptText: 'Use ____ to filter rows and ____ to group.',
        selectedCardStatus: 'active',
        cardOverride: {
          cardId: 'flash-fill-1',
          type: 'flash',
          answerMode: 'fill_blank',
          status: 'active',
        },
      },
    );
    assert.match(fillHtml, /data-flash-mode="fill_blank"/);
    assert.match(fillHtml, /data-flash-blank-index="0"/);
    assert.match(fillHtml, /data-flash-blank-index="1"/);
    assert.doesNotMatch(fillHtml, /<textarea/i);

    // 5. Sorting card: renders reorder buttons
    const sortHtml = renderWebviewComponent(
      'components/training/InteractiveFlashcardPanel.tsx',
      'InteractiveFlashcardPanel',
      {
        language: 'en-US',
        cardId: 'flash-sort-1',
        selectedCardStatus: 'active',
        cardOverride: {
          cardId: 'flash-sort-1',
          type: 'flash',
          answerMode: 'sorting',
          choices: ['Parse', 'Validate', 'Persist'],
          status: 'active',
        },
      },
    );
    assert.match(sortHtml, /data-flash-mode="sorting"/);
    assert.match(sortHtml, /data-flash-sort-move="up"/);
    assert.match(sortHtml, /data-flash-sort-move="down"/);

    // 6. Open-recall card: renders reveal toggle without leaking expectedAnswer in initial HTML
    const recallHtml = renderWebviewComponent(
      'components/training/InteractiveFlashcardPanel.tsx',
      'InteractiveFlashcardPanel',
      {
        language: 'en-US',
        cardId: 'flash-text-1',
        selectedCardStatus: 'active',
        cardOverride: {
          cardId: 'flash-text-1',
          type: 'flash',
          answerMode: 'text',
          expectedAnswer: 'TOP_SECRET_RECALL_BACK',
          status: 'active',
        },
      },
    );
    assert.match(recallHtml, /data-flash-mode="text"/);
    assert.match(recallHtml, /data-flash-reveal="true"/);
    assert.doesNotMatch(recallHtml, /TOP_SECRET_RECALL_BACK/);
    assert.doesNotMatch(recallHtml, /data-flash-revealed-back="true"/);

    // 7. Answered card with matching learnerAnswer omits redundant learnerAnswer row
    const dedupAnsweredHtml = renderWebviewComponent(
      'components/training/InteractiveFlashcardPanel.tsx',
      'InteractiveFlashcardPanel',
      {
        language: 'en-US',
        cardId: 'flash-mcq-dedup',
        selectedCardStatus: 'answered',
        cardOverride: {
          cardId: 'flash-mcq-dedup',
          type: 'flash',
          answerMode: 'single_choice',
          choices: ['POST', 'PUT'],
          expectedAnswer: 'PUT',
          learnerAnswer: ' put ',
          status: 'answered',
        },
      },
    );
    assert.match(dedupAnsweredHtml, /data-flash-expected-answer="true"/);
    assert.doesNotMatch(dedupAnsweredHtml, /data-flash-learner-answer="true"/);
  });
});

test('InlinePracticeSlotHeader hides duplicate title when expanded and shows it when collapsed', () => {
  withFakeWindow(() => {
    const expanded = renderWebviewComponent(
      'components/training/InlinePracticeSlotHeader.tsx',
      'InlinePracticeSlotHeader',
      {
        language: 'zh-CN',
        collapsed: false,
        kind: 'review',
        title: 'Python 装饰器',
        onToggle() {},
      },
    );
    assert.match(expanded, /data-inline-practice-badge="review"/);
    assert.doesNotMatch(expanded, /inline-practice-slot__summary/);

    const collapsed = renderWebviewComponent(
      'components/training/InlinePracticeSlotHeader.tsx',
      'InlinePracticeSlotHeader',
      {
        language: 'zh-CN',
        collapsed: true,
        kind: 'review',
        title: 'Python 装饰器',
        onToggle() {},
      },
    );
    assert.match(collapsed, /inline-practice-slot__summary">Python 装饰器</);
  });
});

test('flashcardHelpers resolve keyboard shortcuts and answer equivalence cleanly', () => {
  const {
    flashAnswersEquivalent,
    resolveFlashChoiceIndexFromKey,
    resolveFlashRatingFromKey,
  } = loadWebviewModule('components/training/flashcardHelpers.ts');

  assert.equal(resolveFlashChoiceIndexFromKey('1', 3), 0);
  assert.equal(resolveFlashChoiceIndexFromKey('b', 3), 1);
  assert.equal(resolveFlashChoiceIndexFromKey('9', 3), null);
  assert.equal(resolveFlashRatingFromKey('1'), 'again');
  assert.equal(resolveFlashRatingFromKey('2'), 'hard');
  assert.equal(resolveFlashRatingFromKey('3'), 'good');
  assert.equal(resolveFlashRatingFromKey('4'), 'easy');
  assert.equal(resolveFlashRatingFromKey('5'), null);
  assert.equal(flashAnswersEquivalent('  Put  Value ', 'put value'), true);
  assert.equal(flashAnswersEquivalent('POST', 'PUT'), false);
});

test('TrainingWorkbenchView surfaces interactive flashcards, hint ladder for flashcards, and one-click review queue actions', () => {
  withFakeWindow(() => {
    const html = renderWebviewComponent(
      'components/training/TrainingWorkbenchView.tsx',
      'TrainingWorkbenchView',
      {
        language: 'zh-CN',
        cardId: 'flash-live-1',
        cardOnly: true,
        cardType: 'flash',
        selectedCardStatus: 'active',
        card: {
          title: 'Python 装饰器',
          currentStep: 'functools.wraps 的作用是什么？',
          flashPrompt: 'functools.wraps 的作用是什么？',
          verifyItems: [],
          hintLadder: ['先回忆 __name__ 与 __doc__ 属性'],
        },
        handoff: {},
        reviewItems: [
          {
            id: 'rev-1',
            title: 'Python 装饰器',
            concept: 'python/decorators',
            focusArea: 'Python',
            taskHint: '回忆 functools.wraps',
          },
        ],
      },
    );
    assert.match(html, /data-interactive-flashcard="true"/);
    assert.match(html, /training-hint-reveal/);
    assert.doesNotMatch(html, /training-review-row__actions-details/);
  });
});

test('TrainingCardLibrary distinguishes review vs practice cards and allows reopening answered cards', () => {
  withFakeWindow(() => {
    const html = renderWebviewComponent(
      'components/training/TrainingCardLibrary.tsx',
      'TrainingCardLibrary',
      {
        language: 'zh-CN',
        cards: [
          {
            cardId: 'rev-card-1',
            type: 'flash',
            title: '闭包变量绑定',
            reviewState: 'saved',
            status: 'answered',
          },
          {
            cardId: 'prac-card-1',
            type: 'practice',
            title: '实现重试装饰器',
            reviewState: 'saved',
            status: 'candidate',
          },
        ],
        busy: false,
        onAction() {},
        onImportance() {},
        onPriority() {},
        onMerge() {},
      },
    );
    assert.match(html, /复习卡 · 闭包变量绑定/);
    assert.match(html, /练习卡 · 实现重试装饰器/);
    assert.match(html, /data-library-card-type="flash"/);
    assert.match(html, /打开卡片/);
  });
});

test('LearningDrawerDuePreview renders clickable topic buttons when onStartItem is provided', () => {
  withFakeWindow(() => {
    const html = renderWebviewComponent(
      'components/learning/LearningDrawerNavAndPreview.tsx',
      'LearningDrawerDuePreview',
      {
        language: 'zh-CN',
        items: [{ concept: 'python/decorators', title: '装饰器', meta: '今日到期' }],
        onStartItem() {},
      },
    );
    assert.match(html, /data-due-topic-concept="python\/decorators"/);
    assert.match(html, /<button[^>]*>装饰器<\/button>/);
  });
});

test('useLearningDrawerSections dispatches action=accept with canonical concept (never action=start)', () => {
  const { useLearningDrawerSections } = loadWebviewModule('components/learning/useLearningDrawerSections.tsx');
  const started = [];
  let openedQueue = 0;

  const sections = useLearningDrawerSections({
    language: 'zh-CN',
    summary: { dueCount: 2, progressRows: [], evidenceCount: 0 },
    planDetail: null,
    operationMessageSurface: 'none',
    goal: { active: false, paused: false, onPause() {}, onResume() {}, onClear() {} },
    reviewItems: [{ concept: 'python/decorators', title: '装饰器', focusArea: 'Python', taskHint: '回忆 wraps' }],
    dueReviews: [{ concept: 'python/decorators', reason: 'due', focusArea: 'Python', taskHint: '回忆 wraps' }],
    onReviewQueueStart: (payload) => started.push(payload),
    onOpenReviewQueue: () => { openedQueue += 1; },
  });

  assert.equal(typeof sections.practice.onAction, 'function');
  sections.practice.onAction();
  assert.equal(openedQueue, 1);
  assert.deepEqual(started, [{ concept: 'python/decorators', action: 'accept', focusArea: 'Python', taskHint: '回忆 wraps' }]);
});
