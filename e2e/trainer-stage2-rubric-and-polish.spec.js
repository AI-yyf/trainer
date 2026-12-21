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
