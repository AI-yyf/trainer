const { test, expect } = require("playwright/test");

const { closeLearningDrawer } = require("./workbench-navigation");

/**
 * The browser side panel is the same webview as the VS Code sidebar, with the
 * page it is reading as its context. Three things are specific to it: the
 * reference the learner can attach to the next message, the Trainer project
 * the panel answers for (and the lock that stops it following the focused
 * window), and the plain word it gives when nothing is reachable.
 *
 * `?sidepanel=1` and `?sidepanel=offline` stand in for the Chrome transport.
 */

async function openPreview(page, query) {
  await page.goto(`/vscode-preview.html?view=coach&lang=zh-CN&connection=connected&scenario=ready&${query}`);
  await expect(page.locator('#root[data-trainer-app-ready="true"]')).toBeVisible();
}

async function lastTurnRequest(page) {
  const requests = await page.evaluate(() => window.__TRAINER_PREVIEW_TURN_REQUESTS__ ?? []);
  return requests.at(-1);
}

test("a staged selection is a reference the next message carries once", async ({ page }) => {
  // Not in the side panel there is no page to reference.
  await openPreview(page, "run=side-panel-sidebar");
  await expect(page.getByTestId("composer-page-context")).toHaveCount(0);
  await expect(page.getByTestId("trainer-side-panel-project-toggle")).toHaveCount(0);
  await openPreview(page, "sidepanel=1");

  const selection = "列表推导式比等价的 for 循环更快，因为映射循环在解释器内部完成。";
  await page.evaluate((text) => {
    window.__TRAINER_PREVIEW_APPLY_HOST_MESSAGE__({
      type: "ui/pageContext",
      payload: { selection: text, title: "Guide", url: "https://docs.example.org/guide" },
    });
  }, selection);

  const capsule = page.getByTestId("composer-page-context");
  await expect(capsule).toContainText(`引用当前选区（${selection.length} 字）`);
  // The page itself is off until the learner turns it on.
  const pageToggle = capsule.getByRole("button", { name: "结合当前页面" });
  await expect(pageToggle).toHaveAttribute("aria-pressed", "false");

  const composer = page.locator("#coach-composer");
  await composer.fill("这一段和 for 循环的差别在哪？");
  await page.locator(".composer__send").click();
  await expect(page.locator('[data-surface="coach"]').getByText("这一段和 for 循环的差别在哪？", { exact: true }).first()).toBeVisible();
  // The staged selection rides along by itself; the page is not asked for.
  const selectionTurn = await lastTurnRequest(page);
  expect(selectionTurn.includeCurrentFile).toBe(false);
  expect(selectionTurn.includeSelection).toBe(true);

  // One question, one attachment: the turn consumed the reference, and only
  // the page toggle is left. Turning it on attaches the page itself.
  await expect(capsule).not.toContainText("引用当前选区");
  await pageToggle.click();
  await expect(pageToggle).toHaveAttribute("aria-pressed", "true");
  await expect(page.locator(".composer__send.is-busy")).toHaveCount(0, { timeout: 20000 });

  await composer.fill("那生成器呢？");
  await page.locator(".composer__send").click();
  await expect(page.locator('[data-surface="coach"]').getByText("那生成器呢？", { exact: true }).first()).toBeVisible();
  // The page is still on, the dropped selection is gone from the request.
  const afterDrop = await lastTurnRequest(page);
  expect(afterDrop.includeCurrentFile).toBe(true);
  expect(afterDrop.includeSelection).toBe(false);
});

test("the header names the project the panel answers for, and a pick locks it", async ({ page }) => {
  await openPreview(page, "sidepanel=1");

  const chip = page.getByTestId("trainer-side-panel-project-toggle");
  await expect(chip).toContainText("trainer");
  await expect(chip).toHaveAttribute("data-connection", "connected");
  await expect(chip).not.toContainText("已锁定");

  // Opened: every Trainer window that is up, the focused one marked, and the
  // rule while nothing is locked.
  await chip.click();
  const popover = page.locator(".side-panel-project__popover");
  const options = page.getByTestId("trainer-side-panel-project-option");
  await expect(options).toHaveCount(2);
  await expect(options.nth(1)).toContainText("Algorithms project");
  await expect(options.nth(1)).toContainText("聚焦中");
  await expect(options.nth(0)).toContainText("当前");
  await expect(popover).toContainText("面板会自动跟随获得焦点的 VS Code 窗口");

  // Locking to the other project: the chip names it and says it is locked.
  await options.nth(1).click();
  await expect(chip).toContainText("Algorithms project");
  await expect(chip).toContainText("已锁定");
  await expect(popover).toHaveCount(0);

  // The way back is the same list.
  await chip.click();
  const unlock = page.getByTestId("trainer-side-panel-project-unlock");
  await expect(unlock).toContainText("跟随获得焦点的 VS Code 窗口");
  await unlock.click();
  await expect(chip).not.toContainText("已锁定");
  await expect(chip).toContainText("trainer");
});

test("when no Trainer window is reachable the panel says so and offers the way in", async ({ page }) => {
  await openPreview(page, "sidepanel=offline");

  const chip = page.getByTestId("trainer-side-panel-project-toggle");
  await expect(chip).toHaveAttribute("data-connection", "offline");
  await chip.click();

  const status = page.getByTestId("trainer-side-panel-project-status");
  await expect(status).toContainText("Trainer 未运行");
  await expect(status).toContainText("在 VS Code 中打开 Trainer 后会自动连接");
  const wayIn = page.locator(".side-panel-project__popover").getByRole("button", { name: "在 VS Code 中打开 Trainer" });
  await expect(wayIn).toBeVisible();

  // A locked project whose window has closed is not a dead end: the lock can
  // be lifted from here, with the same words as while it is reachable.
  await page.keyboard.press("Escape");
  await chip.click();
  await page.getByTestId("trainer-side-panel-project-option").nth(1).click();
  await expect(chip).toContainText("Algorithms project");
  await expect(chip).toContainText("已锁定");
  await chip.click();
  await expect(status).toContainText("Trainer 未运行");
  const unlock = page.getByTestId("trainer-side-panel-project-unlock");
  await expect(unlock).toContainText("跟随获得焦点的 VS Code 窗口");
  await unlock.click();
  await expect(chip).not.toContainText("已锁定");

  // Escape closes it; nothing else on the page changed.
  await chip.click();
  await page.keyboard.press("Escape");
  await expect(status).toHaveCount(0);

  // A step that only VS Code can run ends the same way: with the way back.
  await page.evaluate(() => {
    window.__TRAINER_PREVIEW_APPLY_HOST_MESSAGE__({
      type: "operation/status",
      payload: {
        tone: "info",
        surface: "global",
        message: "此练习操作需要在 VS Code 中完成并验证结果，当前未保存。",
        openInVsCode: "coach",
      },
    });
  });
  await expect(page.getByTestId("operation-open-in-vscode")).toHaveText("在 VS Code 中继续");
});

test("the way back lands on the practice and the file it touches", async ({ page }) => {
  await openPreview(page, "run=side-panel-way-back");
  await page.evaluate(() => {
    window.__TRAINER_PREVIEW_APPLY_HOST_MESSAGE__({
      type: "operation/status",
      payload: {
        tone: "info",
        surface: "global",
        message: "此练习操作需要在 VS Code 中完成并验证结果，当前未保存。",
        // What the side panel transport mints from the blocked step.
        openInVsCode: "training?cardId=card-42&file=src%2Fpayments.py",
      },
    });
  });
  await page.getByTestId("operation-open-in-vscode").click();

  const sent = await page.evaluate(() =>
    (window.__TRAINER_PREVIEW_ACTIONS__ ?? []).filter((action) => action.type === "ui/openInVsCode").at(-1),
  );
  // Sent as given: the host opens that practice and, read-only, that file.
  expect(sent.payload.target).toBe("training?cardId=card-42&file=src%2Fpayments.py");
});

test("a deep link's card switches the practice to that card, once", async ({ page }) => {
  await openPreview(page, "run=side-panel-way-back-card");
  await page.evaluate(() => {
    window.__TRAINER_PREVIEW_APPLY_HOST_MESSAGE__({
      type: "ui/restoreView",
      payload: { activeView: "training", trainingCardId: "card-42" },
    });
  });

  // "training" is the chat destination with the practice drawer open; the
  // active card is server-owned, so the switch is the surface's own transition.
  await expect(page.getByTestId("trainer-view-nav-coach")).toHaveAttribute("aria-current", "page");
  await expect
    .poll(async () => page.evaluate(() =>
      (window.__TRAINER_PREVIEW_ACTIONS__ ?? [])
        .filter((action) => action.type === "command/execute" && action.payload.commandId.includes("trainingCard"))
        .map((action) => action.payload.payload),
    ))
    .toEqual([{ cardId: "card-42", newStatus: "active", reason: "continue_in_vs_code", __trainerTrainingPersistenceId: expect.any(String) }]);
});

test("a deep link naming the card already on screen switches nothing", async ({ page }) => {
  await openPreview(page, "run=side-panel-way-back-same");
  await page.evaluate(() => {
    // The card the preview has active (mock bootstrap), so there is nothing to switch.
    window.__TRAINER_PREVIEW_APPLY_HOST_MESSAGE__({
      type: "ui/restoreView",
      payload: { activeView: "training", trainingCardId: "card-ui-training-1" },
    });
  });
  await page.waitForTimeout(400);
  const transitions = await page.evaluate(() =>
    (window.__TRAINER_PREVIEW_ACTIONS__ ?? []).filter(
      (action) => action.type === "command/execute" && action.payload.commandId.includes("trainingCard"),
    ),
  );
  expect(transitions).toHaveLength(0);
});

test("in the side panel a practice offers one way into the editor, not a check that cannot run", async ({ page }) => {
  await page.goto(
    `/vscode-preview.html?view=training&lang=zh-CN&connection=connected&scenario=training-debug&sidepanel=1`,
  );
  await expect(page.locator('#root[data-trainer-app-ready="true"]')).toBeVisible();
  await closeLearningDrawer(page);

  // The control that cannot run here is not shown; one honest entry stands in.
  await expect(page.getByRole("button", { name: "验证当前文件", exact: true })).toHaveCount(0);
  const entry = page.getByRole("button", { name: "在 VS Code 中继续实践", exact: true });
  await expect(entry).toBeVisible();
  await entry.click();

  // It lands on this practice, and no check is asked of a host that is not there.
  const sent = await page.evaluate(() =>
    (window.__TRAINER_PREVIEW_ACTIONS__ ?? []).filter((action) => action.type === "ui/openInVsCode").at(-1),
  );
  // This practice, and the file its step touches — the debug scenario's card.
  expect(sent.payload.target).toBe(
    "training?cardId=card-training-debug-practice&file=.vscode%2Flaunch.json",
  );
  const checks = await page.evaluate(() =>
    (window.__TRAINER_PREVIEW_ACTIONS__ ?? []).filter(
      (action) => action.type === "command/execute" && String(action.payload.commandId).includes("evaluate"),
    ),
  );
  expect(checks).toHaveLength(0);
});

