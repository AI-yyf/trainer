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
    workspace_id: path.resolve('/ws'),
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

    // 3. Needs-primer card: shows retry control + interactive choices, NEVER misleading FSRS ratings or reference answer spoiler
    const retryHtml = renderWebviewComponent(
      'components/training/InteractiveFlashcardPanel.tsx',
      'InteractiveFlashcardPanel',
      {
        language: 'zh-CN',
        cardId: 'flash-mcq-1',
        selectedCardStatus: 'needs_primer',
        cardOverride: {
          cardId: 'flash-mcq-1', type: 'flash', answerMode: 'single_choice',
          choices: ['POST', 'PUT'], expectedAnswer: 'SECRET_EXPECTED_ON_RETRY', learnerAnswer: 'POST', status: 'needs_primer',
        },
      },
    );
    assert.match(retryHtml, /data-flash-retry="true"/);
    assert.match(retryHtml, /data-flash-choice-index="0"/);
    assert.doesNotMatch(retryHtml, /data-flash-rating=/);
    assert.doesNotMatch(retryHtml, /data-flash-expected-answer="true"/);
    assert.doesNotMatch(retryHtml, /SECRET_EXPECTED_ON_RETRY/);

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

test('flashcardHelpers resolveNextRadioIndex wraps radiogroup arrow keys cleanly', () => {
  const { resolveNextRadioIndex } = loadWebviewModule('components/training/flashcardHelpers.ts');
  assert.equal(resolveNextRadioIndex('ArrowDown', null, 3), 0);
  assert.equal(resolveNextRadioIndex('ArrowRight', 1, 3), 2);
  assert.equal(resolveNextRadioIndex('ArrowDown', 2, 3), 0);
  assert.equal(resolveNextRadioIndex('ArrowUp', null, 3), 2);
  assert.equal(resolveNextRadioIndex('ArrowLeft', 0, 3), 2);
  assert.equal(resolveNextRadioIndex('Enter', 1, 3), null);
  assert.equal(resolveNextRadioIndex('ArrowDown', 0, 0), null);
});

test('InteractiveFlashcardPanel syncs focus on 1-9/arrows, submits selected option on Enter, and clears text card after markNeedReview', async (t) => {
  const { createDomWorld, React } = require('./helpers/webviewDomWorld');
  const dom = createDomWorld();
  t.after(async () => { await dom.flush(); dom.restore(); });
  const { InteractiveFlashcardPanel } = loadWebviewModule('components/training/InteractiveFlashcardPanel.tsx');
  const submitted = [];

  dom.mount(React.createElement(InteractiveFlashcardPanel, {
    language: 'zh-CN',
    cardId: 'flash-kb-1',
    selectedCardStatus: 'active',
    onSubmitAnswer: async (payload) => { submitted.push(payload); return true; },
    cardOverride: {
      cardId: 'flash-kb-1',
      type: 'flash',
      answerMode: 'single_choice',
      choices: ['POST', 'PUT', 'PATCH'],
      expectedAnswer: 'PUT',
      status: 'active',
    },
  }));

  const panel = dom.document.querySelector('[data-interactive-flashcard="true"]');
  const opt0 = dom.document.querySelector('[data-flash-choice-index="0"]');
  const opt1 = dom.document.querySelector('[data-flash-choice-index="1"]');
  const opt2 = dom.document.querySelector('[data-flash-choice-index="2"]');
  dom.act(() => panel.focus());
  dom.keydown(panel, '1');
  assert.equal(dom.activeElement(), opt0, 'pressing 1 moves DOM focus to choice 0');
  assert.equal(opt0.getAttribute('aria-checked'), 'true');
  dom.keydown(opt0, 'ArrowDown');
  assert.equal(dom.activeElement(), opt1, 'ArrowDown moves DOM focus to choice 1');
  assert.equal(opt1.getAttribute('aria-checked'), 'true');
  dom.keydown(opt1, 'ArrowUp');
  dom.keydown(opt0, 'ArrowUp');
  assert.equal(dom.activeElement(), opt2, 'ArrowUp wraps to choice 2');
  dom.keydown(opt2, 'Enter');
  await dom.flush();
  assert.equal(submitted.length, 1, 'Enter on selected option submits immediately');
  assert.equal(submitted[0].selectedOptionIndex, 2);

  // Open-recall markNeedReview collapses back into calm single retry action without spoiler or ratings
  const recallSubmits = [];
  dom.mount(React.createElement(InteractiveFlashcardPanel, {
    language: 'zh-CN',
    cardId: 'flash-recall-again',
    selectedCardStatus: 'active',
    onSubmitAnswer: async (payload) => { recallSubmits.push(payload); return true; },
    cardOverride: {
      cardId: 'flash-recall-again',
      type: 'flash',
      answerMode: 'text',
      expectedAnswer: 'SECRET_BACK_TEXT',
      status: 'active',
    },
  }));
  dom.click(dom.document.querySelector('[data-flash-reveal="true"]'));
  assert.ok(dom.document.querySelector('[data-flash-revealed-back="true"]'));
  dom.click(dom.document.querySelector('[data-flash-mark-again="true"]'));
  await dom.flush();
  assert.equal(recallSubmits[0]?.rating, 'again');
  assert.equal(dom.document.querySelector('[data-flash-revealed-back="true"]'), null);
  assert.equal(dom.document.querySelector('[data-flash-expected-answer="true"]'), null);
  assert.equal(dom.document.querySelector('[data-flash-rating="again"]'), null);
  assert.ok(dom.document.querySelector('[data-flash-retry="true"]'));
  assert.ok(dom.document.querySelector('[data-flash-status-note="true"]'));
});

test('CandidateManageDisclosure represents all priority values in -5..5', () => {
  withFakeWindow(() => {
    const html = renderWebviewComponent(
      'components/training/CandidateManageDisclosure.tsx',
      'CandidateManageDisclosure',
      {
        language: 'en-US',
        cardId: 'cand-1',
        cardPriorityValue: 4,
        onSetPriority() {},
      },
    );
    assert.match(html, /<option[^>]*value="5"/);
    assert.match(html, /<option[^>]*value="4"[^>]*selected=""/);
    assert.match(html, /<option[^>]*value="-5"/);
  });
});

test('applyCoachPromptMessage preserves unsent draft only when preserveExistingDraft=true and not submitting', () => {
  const stores = loadWebviewModule('stores/index.ts', { cache: false });
  stores.hydrateWorkbenchStores();
  const data = stores.composeBootstrapData();
  const sessionKey = `${data.workspaceName}\u0000${data.sessionLabel}`;
  stores.useCoachStore.getState().selectComposerDraftScope(sessionKey);
  stores.useCoachStore.getState().setComposerDraft('Draft in progress');

  stores.applyHostMessageToStores({
    type: 'ui/coachPrompt',
    payload: { draft: 'PDF figure question', submit: false, preserveExistingDraft: true },
  });
  assert.equal(
    stores.composePersistedLayout().composerDraft,
    'Draft in progress\n\nPDF figure question',
  );

  // Deduplicates when identical draft already present
  stores.applyHostMessageToStores({
    type: 'ui/coachPrompt',
    payload: { draft: 'PDF figure question', submit: false, preserveExistingDraft: true },
  });
  assert.equal(
    stores.composePersistedLayout().composerDraft,
    'Draft in progress\n\nPDF figure question',
  );

  // Without preserveExistingDraft, legacy host prompt replacement still matches e2e/trainer-session-recovery.spec.js
  stores.applyHostMessageToStores({
    type: 'ui/coachPrompt',
    payload: { draft: 'HOST PROMPT' },
  });
  assert.equal(stores.composePersistedLayout().composerDraft, 'HOST PROMPT');
});

test('hostMessageSchema preserves preserveExistingDraft on ui/coachPrompt', () => {
  const listeners = new Map();
  withFakeWindow(
    () => {
      const { subscribeToHostMessages } = loadWebviewModule('lib/vscode.ts', { cache: false });
      const received = [];
      const unsubscribe = subscribeToHostMessages((msg) => received.push(msg));
      try {
        for (const fn of listeners.get('message') ?? []) {
          fn({
            data: {
              type: 'ui/coachPrompt',
              payload: { draft: 'Look at this figure', submit: false, preserveExistingDraft: true },
            },
          });
        }
      } finally {
        unsubscribe();
      }
      assert.equal(received.length, 1);
      assert.equal(received[0]?.type, 'ui/coachPrompt');
      assert.equal(received[0]?.payload?.preserveExistingDraft, true);
    },
    {
      extraWindow: {
        addEventListener: (type, fn) => {
          const list = listeners.get(type) ?? [];
          list.push(fn);
          listeners.set(type, list);
        },
        removeEventListener: (type, fn) => {
          listeners.set(type, (listeners.get(type) ?? []).filter((entry) => entry !== fn));
        },
      },
    },
  );
});

test('CoachInlineCardStrip openCoachTrainingCard closes drawer and dispatches start without opening empty drawer prematurely', () => {
  const Module = require('node:module');
  const webviewRoot = path.resolve(__dirname, '..', 'webview');
  const webviewRequire = Module.createRequire(path.join(webviewRoot, 'package.json'));
  const { buildSync } = webviewRequire('esbuild');
  const entry = path.join(webviewRoot, 'src', '__test_inline_card_open.ts');
  const { outputFiles } = buildSync({
    stdin: {
      contents: `
        export { openCoachTrainingCard } from "./components/coach/CoachInlineCardStrip";
        export { useTrainingStore, useWorkspaceStore } from "./stores";
      `,
      resolveDir: path.join(webviewRoot, 'src'),
      loader: 'ts',
    },
    bundle: true,
    platform: 'node',
    format: 'cjs',
    write: false,
    logLevel: 'silent',
    tsconfig: path.join(webviewRoot, 'tsconfig.json'),
  });
  const mod = new Module(entry, module);
  mod.filename = entry;
  mod.paths = Module._nodeModulePaths(webviewRoot);
  mod._compile(outputFiles[0].text, entry);
  const { openCoachTrainingCard, useTrainingStore, useWorkspaceStore } = mod.exports;

  const posted = [];
  withFakeWindow(() => {
    useWorkspaceStore.getState().openLearningDrawer('practice');
    openCoachTrainingCard('card-abc');
    assert.equal(useWorkspaceStore.getState().learningDrawerOpen, false);
    assert.equal(useTrainingStore.getState().requestedTrainingCardId, 'card-abc');
    assert.equal(posted[0]?.payload?.commandId, 'trainer.trainingCard.libraryAction');
    assert.deepEqual(posted[0]?.payload?.payload, { cardId: 'card-abc', action: 'start' });
  }, { postedMessages: posted });
});
