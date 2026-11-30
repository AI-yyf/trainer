const { test, expect } = require("playwright/test");

/**
 * A closed-book assessment is a visible state of the composer: the frame says
 * the answer is being withheld, and one button asks for it. Asking is a real
 * turn — a direct-answer request in the button's own words — so the coach
 * leaves the assessment and the open attempt is recorded as demonstrated.
 */

const WORKSPACE_ID = "workspace-closed-book";

async function openCoachPreview(page) {
  await page.goto(`/vscode-preview.html?view=coach&lang=zh-CN&connection=connected&scenario=ready&run=closed-book`);
  await expect(page.locator('#root[data-trainer-app-ready="true"]')).toBeVisible();
}

async function seedClosedBook(page) {
  await page.evaluate((workspaceId) => {
    const current = /** @type {import('../extension/webview/src/lib/types').BootstrapData} */ (window.__TRAINER_BOOTSTRAP__);
    window.__TRAINER_PREVIEW_APPLY_HOST_MESSAGE__({ type: "bootstrap", payload: {
      ...current,
      sessionHistoryRestored: true,
      teachingDecision: {
        ...current.teachingDecision,
        mode: "review_reflection",
        closedBookAssessment: true,
        assessmentRevealedAnswer: false,
        workspaceId,
      },
    } });
  }, WORKSPACE_ID);
}

test("the composer shows a running closed-book assessment", async ({ page }) => {
  await openCoachPreview(page);
  const frame = page.locator(".composer__frame");
  await expect(frame).not.toHaveClass(/composer__frame--closed-book/);
  await expect(page.getByTestId("composer-closed-book")).toHaveCount(0);

  await seedClosedBook(page);

  await expect(frame).toHaveClass(/composer__frame--closed-book/);
  const bar = page.getByTestId("composer-closed-book");
  await expect(bar).toBeVisible();
  await expect(bar).toContainText("闭卷考核中");
  await expect(bar.getByRole("button", { name: "直接看答案" })).toBeVisible();
});

test("asking for the answer sends a direct-answer turn in the button's words", async ({ page }) => {
  await openCoachPreview(page);
  await seedClosedBook(page);

  await page.getByTestId("composer-closed-book").getByRole("button", { name: "直接看答案" }).click();

  // The learner's request shows in the thread at once, and the turn that went
  // out is the direct-answer request — not an ordinary guided message.
  const coach = page.locator('[data-surface="coach"]');
  await expect(coach.getByText("直接看答案", { exact: true }).first()).toBeVisible();
  const requests = await page.evaluate(() => window.__TRAINER_PREVIEW_TURN_REQUESTS__ ?? []);
  expect(requests).toHaveLength(1);
  expect(requests[0].text).toBe("直接看答案");
  expect(requests[0].answerMode).toBe("direct");
  expect(requests[0].intent).toBe("coach");
});
