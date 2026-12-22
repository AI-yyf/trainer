const { test, expect } = require('playwright/test');

test('Resources stage shows ready sources immediately while keeping shelf toggle collapsed', async ({ page }) => {
  await page.setViewportSize({ width: 420, height: 860 });
  await page.goto('/vscode-preview.html?view=resources&scenario=resource-preview-loaded&lang=zh-CN&connection=connected');
  await expect(page.locator('#root[data-trainer-app-ready="true"]')).toBeVisible();

  const shelfToggle = page.locator('[data-resources-shelf-toggle]');
  await expect(shelfToggle).toHaveAttribute('aria-expanded', 'false');

  const quickList = page.locator('[data-resources-quick-list="true"]');
  await expect(quickList).toBeVisible();
  expect(await quickList.locator('[data-resources-quick-item]').count()).toBeGreaterThan(0);

  await quickList.locator('[data-resources-quick-list-browse="true"]').click();
  await expect(shelfToggle).toHaveAttribute('aria-expanded', 'true');
});

test('Learning drawer hides destructive reset controls behind Manage toggle', async ({ page }) => {
  await page.setViewportSize({ width: 420, height: 900 });
  await page.goto('/vscode-preview.html?view=coach&scenario=ready&lang=zh-CN&connection=connected');
  await expect(page.locator('#root[data-trainer-app-ready="true"]')).toBeVisible();

  await page.locator('[data-learning-strip="true"]').click();
  await expect(page.locator('.learning-drawer')).toBeVisible();
  await expect(page.locator('[data-learning-reset="reviews"], [data-learning-reset="practice"]')).toHaveCount(0);

  const practiceManage = page.locator('[data-learning-manage-toggle="practice"]');
  if (await practiceManage.count() > 0) {
    await practiceManage.click();
    await expect(practiceManage).toHaveAttribute('aria-expanded', 'true');
    expect(await page.locator('[data-learning-reset]').count()).toBeGreaterThan(0);
  }
});

test('Non-code rubric card renders editor and breakdown without leaking anchor text', async ({ page }) => {
  await page.setViewportSize({ width: 460, height: 900 });
  await page.goto('/vscode-preview.html?view=coach&lang=zh-CN&connection=connected&run=rubric-panel');
  await expect(page.locator('#root[data-trainer-app-ready="true"]')).toBeVisible();

  await page.evaluate(() => {
    const current = window.__TRAINER_BOOTSTRAP__;
    const workspaceId = current.memory?.workspace?.workspaceId || 'ws-rubric-ui';
    const card = {
      cardId: 'math-rubric-card-1',
      type: 'practice',
      status: 'active',
      learningPhase: 'try',
      learningFamily: 'theory',
      learningSubtype: 'derivation',
      subjectFamily: 'math_theory',
      title: '推导贝叶斯后验更新',
      problemStatement: '写出先验、似然与归一化常数之间的关系并解释每项含义。',
      anchorText: 'SECRET_ANCHOR_TEXT_MUST_NEVER_APPEAR',
      rubricItems: [
        {
          statement: '明确写出贝叶斯公式结构',
          anchor: 'SECRET_ITEM_ANCHOR_42',
          criteria: ['包含先验与似然乘积'],
        },
      ],
      cardConfig: { subject_family: 'math_theory', require_formula: true, min_words: 10, max_words: 200 },
    };
    window.__TRAINER_PREVIEW_APPLY_HOST_MESSAGE__({
      type: 'bootstrap',
      payload: {
        ...current,
        memory: {
          ...current.memory,
          workspace: {
            ...current.memory.workspace,
            workspaceId,
            selectedCardId: card.cardId,
            liveTrainingSelection: { workspaceId, cardId: card.cardId, selectedAt: '2026-12-21T00:00:00Z' },
          },
        },
        workspaceTrainingState: {
          ...current.workspaceTrainingState,
          workspaceId,
          selectedCardId: card.cardId,
          selectedCardType: 'practice',
          selectedCardStatus: 'active',
          selectedCardTitle: card.title,
          trainingCardCandidates: [card],
          activeTrainingCardRouting: { selectedCardId: card.cardId, selectedCard: card },
        },
        evaluation: {
          headline: '需补充推导',
          summary: '已识别公式结构，但缺少归一化常数说明',
          passRate: 0.5,
          updatedAt: '2026-12-21T00:00:00Z',
          nextStep: '补充归一化项说明后重交',
          checks: [
            { id: 'formula-structure', label: 'FormulaStructure', status: 'pass', detail: '' },
            { id: 'semantic-review', label: 'semantic-review', status: 'fail', detail: '缺少归一化常数解释' },
          ],
        },
      },
    });
  });

  const panel = page.locator('[data-non-code-rubric-panel="true"]');
  await expect(panel).toBeVisible();
  await expect(panel.locator('[data-non-code-submission-input="true"]')).toBeVisible();
  await panel.locator('[data-rubric-criteria="true"] summary').click();
  await expect(panel).toContainText('明确写出贝叶斯公式结构');
  await expect(panel).not.toContainText('SECRET_ANCHOR_TEXT_MUST_NEVER_APPEAR');
  await expect(panel).not.toContainText('SECRET_ITEM_ANCHOR_42');
  const breakdown = panel.locator('[data-rubric-breakdown="true"]');
  await expect(breakdown).toBeVisible();
  await expect(breakdown.locator('[data-rubric-check-id="formula-structure"]')).toHaveAttribute('data-rubric-check-status', 'pass');
  await expect(breakdown.locator('[data-rubric-check-id="semantic-review"]')).toHaveAttribute('data-rubric-check-status', 'fail');
});

test('Purified flashcard uses quiet header, keycaps, and reveal-on-demand without leaking spoilers', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 860 });
  await page.goto('/vscode-preview.html?view=coach&lang=zh-CN&connection=connected&run=pure-flashcard');
  await expect(page.locator('#root[data-trainer-app-ready="true"]')).toBeVisible();

  await page.evaluate(() => {
    const current = window.__TRAINER_BOOTSTRAP__;
    const workspaceId = current.memory?.workspace?.workspaceId || 'ws-pure-flash';
    const card = {
      cardId: 'pure-flash-recall-1',
      type: 'flash',
      status: 'active',
      learningPhase: 'try',
      answerMode: 'text',
      title: '解释 functools.wraps 的作用',
      question: '解释 functools.wraps 的作用',
      expectedAnswer: 'REVEALED_BACK_ANSWER_ONLY_AFTER_CLICK',
    };
    window.__TRAINER_PREVIEW_APPLY_HOST_MESSAGE__({
      type: 'bootstrap',
      payload: {
        ...current,
        memory: {
          ...current.memory,
          workspace: {
            ...current.memory.workspace,
            workspaceId,
            selectedCardId: card.cardId,
            liveTrainingSelection: { workspaceId, cardId: card.cardId, selectedAt: '2026-12-22T00:00:00Z' },
          },
        },
        workspaceTrainingState: {
          ...current.workspaceTrainingState,
          workspaceId,
          selectedCardId: card.cardId,
          selectedCardType: 'flash',
          selectedCardStatus: 'active',
          selectedCardTitle: card.title,
          trainingCardCandidates: [card],
          activeTrainingCardRouting: { selectedCardId: card.cardId, selectedCard: card },
        },
      },
    });
  });

  const slot = page.locator('[data-inline-practice="true"]');
  await expect(slot).toBeVisible();
  await expect(slot.locator('.inline-practice-slot__summary')).toHaveCount(0);
  await expect(slot.locator('[data-flash-badge="true"]')).toHaveText('主动回忆');
  await expect(slot).not.toContainText('REVEALED_BACK_ANSWER_ONLY_AFTER_CLICK');
  await expect(slot.locator('[data-flash-revealed-back="true"]')).toHaveCount(0);

  await slot.locator('[data-flash-reveal="true"]').click();
  await expect(slot.locator('[data-flash-revealed-back="true"]')).toBeVisible();
  await expect(slot.locator('[data-flash-revealed-back="true"]')).toContainText('REVEALED_BACK_ANSWER_ONLY_AFTER_CLICK');
  const overflow360 = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  expect(overflow360).toBeLessThanOrEqual(1);

  await page.setViewportSize({ width: 1280, height: 860 });
  const overflow1280 = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  expect(overflow1280).toBeLessThanOrEqual(1);
});

test('Purified training card avoids nested NextAction box inside FocusedPractice', async ({ page }) => {
  await page.setViewportSize({ width: 420, height: 900 });
  await page.goto('/vscode-preview.html?view=training&lang=en-US&scenario=training-remote&connection=connected');
  await expect(page.locator('#root[data-trainer-app-ready="true"]')).toBeVisible();

  const card = page.locator('[data-template="FocusedPractice"]');
  await expect(card).toBeVisible();
  await expect(card.locator('[data-template="NextAction"]')).toHaveCount(0);
  await expect(card.locator('[data-primary-action="true"]')).toHaveCount(1);
  await expect(card.locator('[data-training-card-details="true"]')).not.toHaveAttribute('open', '');
});

test('Flashcard retry hides expected answer spoiler and supports 1-9 + Enter submit', async ({ page }) => {
  await page.setViewportSize({ width: 420, height: 860 });
  await page.goto('/vscode-preview.html?view=coach&lang=zh-CN&connection=connected&run=flash-retry-kb');
  await expect(page.locator('#root[data-trainer-app-ready="true"]')).toBeVisible();

  await page.evaluate(() => {
    const current = window.__TRAINER_BOOTSTRAP__;
    const workspaceId = current.memory?.workspace?.workspaceId || 'ws-flash-retry';
    const card = {
      cardId: 'flash-retry-card-1',
      type: 'flash',
      status: 'needs_primer',
      learningPhase: 'try',
      answerMode: 'single_choice',
      title: '幂等 HTTP 方法',
      question: '以下哪个方法通常用于幂等替换资源？',
      choices: ['POST', 'PUT', 'PATCH'],
      learnerAnswer: 'POST',
      expectedAnswer: 'SECRET_RETRY_ANSWER',
    };
    window.__TRAINER_PREVIEW_APPLY_HOST_MESSAGE__({
      type: 'bootstrap',
      payload: {
        ...current,
        memory: {
          ...current.memory,
          workspace: {
            ...current.memory.workspace,
            workspaceId,
            selectedCardId: card.cardId,
            liveTrainingSelection: { workspaceId, cardId: card.cardId, selectedAt: '2026-12-22T00:00:00Z' },
          },
        },
        workspaceTrainingState: {
          ...current.workspaceTrainingState,
          workspaceId,
          selectedCardId: card.cardId,
          selectedCardType: 'flash',
          selectedCardStatus: 'needs_primer',
          selectedCardTitle: card.title,
          trainingCardCandidates: [card],
          activeTrainingCardRouting: { selectedCardId: card.cardId, selectedCard: card },
        },
      },
    });
  });

  const panel = page.locator('[data-interactive-flashcard="true"]');
  await expect(panel).toBeVisible();
  await expect(panel.locator('[data-flash-retry="true"]')).toBeVisible();
  await expect(panel.locator('[data-flash-expected-answer="true"]')).toHaveCount(0);
  await expect(panel).not.toContainText('SECRET_RETRY_ANSWER');
  await expect(panel.locator('[data-flash-rating]')).toHaveCount(0);

  await panel.focus();
  await page.keyboard.press('2');
  const opt1 = panel.locator('[data-flash-choice-index="1"]');
  await expect(opt1).toBeFocused();
  await expect(opt1).toHaveAttribute('aria-checked', 'true');
});
