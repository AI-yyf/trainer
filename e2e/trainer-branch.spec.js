const { test, expect } = require("playwright/test");

/**
 * A side question is asked on a branch of the conversation. Any message can be
 * branched from: the next send goes to a branch that carries the conversation
 * up to that message, the main line keeps what it had, the thread says it is a
 * branch and offers the way back, and the message it came from points into it.
 */

async function openCoachPreview(page) {
  await page.goto(`/vscode-preview.html?view=coach&lang=zh-CN&connection=connected&scenario=ready`);
  await expect(page.locator('#root[data-trainer-app-ready="true"]')).toBeVisible();
}

async function askAndWait(page, text) {
  const composer = page.locator("#coach-composer");
  await composer.fill(text);
  await page.locator(".composer__send").click();
  await expect(page.locator(".composer__send.is-busy")).toHaveCount(0, { timeout: 20000 });
}

function coachSurface(page) {
  return page.locator('[data-surface="coach"]');
}

async function lastTurnRequest(page) {
  const requests = await page.evaluate(() => window.__TRAINER_PREVIEW_TURN_REQUESTS__ ?? []);
  return requests.at(-1);
}

test("a side question is asked on a branch, and the thread says where the branch came from", async ({ page }) => {
  await openCoachPreview(page);
  await askAndWait(page, "这段为什么会报 KeyError？");
  // An ordinary turn is not a branch.
  expect((await lastTurnRequest(page)).branchFrom).toBeUndefined();

  const reply = coachSurface(page).locator('[data-role="assistant"]').last();
  await reply.hover();
  // One icon among the reply's actions, not a line of its own.
  const start = reply.getByRole("button", { name: "从这里开一条支线" });
  await expect(start).toBeVisible();
  await expect(reply.locator(".message-bubble__branch-action")).toHaveCount(0);
  await start.click();

  // The composer says what the next send will do, and can be talked out of it.
  const banner = page.getByTestId("composer-branch");
  await expect(banner).toContainText("支线：从「");
  await expect(banner).toContainText("分出，主线保持不变");
  await banner.getByTestId("composer-branch-cancel").click();
  await expect(banner).toHaveCount(0);

  await reply.hover();
  const anchored = (await reply.getAttribute("data-message-id")) ?? "";
  await start.click();
  await page.locator("#coach-composer").fill("那这里的默认值呢？");
  await page.locator(".composer__send").click();

  // The turn went out as a branch of the conversation at that reply.
  const request = await lastTurnRequest(page);
  expect(request.text).toBe("那这里的默认值呢？");
  expect(request.branchFrom.anchorMessageId).toBe(anchored);
  await expect(page.locator(".composer__send.is-busy")).toHaveCount(0, { timeout: 20000 });

  // The thread says it is a branch, offers the way back, and the composer's
  // branch line is gone: one send, one branch.
  await expect(page.getByTestId("coach-branch-banner")).toContainText("支线 · 分自主线");
  await expect(page.getByTestId("coach-branch-back")).toHaveText("回到主线");
  await expect(page.getByTestId("composer-branch")).toHaveCount(0);
  // The side question and its answer are in the thread.
  await expect(coachSurface(page).getByText("那这里的默认值呢？", { exact: true }).first()).toBeVisible();
});

test("a sent message can be adjusted and asked again from where it was asked", async ({ page }) => {
  await openCoachPreview(page);
  await askAndWait(page, "先讲讲闭包");
  await askAndWait(page, "再举个例子");

  // The learner's own message carries two icons: copy, and adjust-and-resend.
  const question = coachSurface(page).locator('[data-role="user"]').last();
  await question.hover();
  await expect(question.getByRole("button", { name: "复制" })).toBeVisible();
  await expect(question.getByRole("button", { name: "调整后重新发送" })).toBeVisible();
  // Starting a side thread belongs to the reply, not to the learner's message.
  await expect(question.getByRole("button", { name: "从这里开一条支线" })).toHaveCount(0);

  await question.getByRole("button", { name: "调整后重新发送" }).click();
  const editor = question.getByTestId("message-edit-textarea");
  await expect(editor).toHaveValue("再举个例子");
  await editor.fill("举一个闭包的例子");
  await question.getByTestId("message-edit-save").click();
  await expect.poll(async () => (await lastTurnRequest(page)).text).toBe("举一个闭包的例子");
  expect((await lastTurnRequest(page)).branchFrom.anchorMessageId).toBeTruthy();

});

test("a message a branch was opened from points into that branch", async ({ page }) => {
  await openCoachPreview(page);
  await askAndWait(page, "先讲讲闭包");
  const reply = coachSurface(page).locator('[data-role="assistant"]').last();
  const anchorMessageId = (await reply.getAttribute("data-message-id")) ?? "";
  // Before any branch, the message only offers to start one.
  await reply.hover();
  await expect(reply.getByTestId("message-branch-link")).toHaveCount(0);

  // What the host reports once a branch was opened from that message.
  await page.evaluate((messageId) => {
    const current = /** @type {import('../extension/webview/src/lib/types').BootstrapData} */ (window.__TRAINER_BOOTSTRAP__);
    window.__TRAINER_PREVIEW_APPLY_HOST_MESSAGE__({
      type: "ui/sessionForked",
      payload: {
        sessionId: "session-side-thread",
        parentSessionId: current.sessionLabel,
        anchorMessageId: messageId,
      },
    });
  }, anchorMessageId);

  await reply.hover();
  const link = reply.getByTestId("message-branch-link");
  await expect(link).toHaveText("已分出支线");
  await link.click();
  // The way in is an ordinary conversation switch, addressed by its id.
  const activate = await page.evaluate(() =>
    (window.__TRAINER_PREVIEW_ACTIONS__ ?? []).filter((action) => action.type === "command/execute").at(-1),
  );
  expect(activate.payload.commandId).toContain("activateSession");
  expect(activate.payload.payload.sessionId).toBe("session-side-thread");
});

test("a side thread opened on one conversation is not started from another", async ({ page }) => {
  await openCoachPreview(page);
  await askAndWait(page, "这段为什么会报 KeyError？");
  const reply = coachSurface(page).locator('[data-role="assistant"]').last();
  await reply.hover();
  await reply.getByTestId("message-branch-action").click();
  await expect(page.getByTestId("composer-branch")).toContainText("支线：从「");

  // Another conversation: the anchored message is not in it.
  await page.getByRole("button", { name: "会话历史", exact: true }).click();
  await page.locator(".app-shell-overlay__panel").getByText("新对话", { exact: true }).click();
  await expect(page.getByTestId("composer-branch")).toHaveCount(0);

  await askAndWait(page, "换个话题");
  expect((await lastTurnRequest(page)).branchFrom).toBeUndefined();
});
