const { test, expect } = require("playwright/test");

/**
 * Two native ways into the coach from outside the composer:
 *
 *   - A question sent from the editor's selection arrives as a message that is
 *     sent at once, not left waiting in the composer.
 *   - The project panel lists the three kinds of project side by side — a
 *     local code project, a Remote-SSH project, a study space — each one
 *     step away.
 */

async function openCoachPreview(page, params) {
  const query = new URLSearchParams({ view: "coach", lang: "zh-CN", connection: "connected", ...params });
  await page.goto(`/vscode-preview.html?${query.toString()}`);
  await expect(page.locator('#root[data-trainer-app-ready="true"]')).toBeVisible();
}

test("a question sent from the editor is sent at once, not left in the composer", async ({ page }) => {
  await openCoachPreview(page, { scenario: "ready", run: "editor-prompt-submit" });

  await page.evaluate(() => {
    window.__TRAINER_PREVIEW_APPLY_HOST_MESSAGE__({
      type: "ui/coachPrompt",
      payload: {
        draft: "请讲懂这段代码（`src/app.py:3`）：\n\n```python\nx = 1\n```",
        source: "commandPalette",
        submit: true,
      },
    });
  });

  const requests = async () => page.evaluate(() => window.__TRAINER_PREVIEW_TURN_REQUESTS__ ?? []);
  await expect.poll(async () => (await requests()).length).toBe(1);
  const [request] = await requests();
  expect(request.text).toContain("请讲懂这段代码");
  // It went out as a message, so nothing is left behind in the composer.
  await expect(page.locator("#coach-composer")).toHaveValue("");
});

test("a prompt without the submit flag only fills the composer", async ({ page }) => {
  await openCoachPreview(page, { scenario: "ready", run: "editor-prompt-prefill" });

  await page.evaluate(() => {
    window.__TRAINER_PREVIEW_APPLY_HOST_MESSAGE__({
      type: "ui/coachPrompt",
      payload: { draft: "帮我确认当前工作区边界。", source: "commandPalette" },
    });
  });

  await expect(page.locator("#coach-composer")).toHaveValue("帮我确认当前工作区边界。");
  expect(await page.evaluate(() => window.__TRAINER_PREVIEW_TURN_REQUESTS__ ?? [])).toEqual([]);
});

test("the project panel lists a local, a Remote-SSH and a study project side by side", async ({ page }) => {
  await openCoachPreview(page, {
    scenario: "workspace-admission",
    workspaceAdmission: "project-found",
    run: "project-entries",
  });

  // Record the commands the surface posts to its host. The preview host logs
  // every message it receives, so read them from there.
  await page.evaluate(() => {
    const original = console.debug.bind(console);
    window.__POSTED_COMMANDS__ = [];
    console.debug = (...args) => {
      const message = args[1];
      if (message?.type === "command/execute") {
        window.__POSTED_COMMANDS__.push(message.payload?.commandId);
      }
      original(...args);
    };
  });
  const posted = async () => page.evaluate(() => window.__POSTED_COMMANDS__ ?? []);

  const entries = page.getByTestId("workspace-admission-entries");
  await expect(entries).toBeVisible();
  await expect(entries).toContainText("从哪里开始");
  await expect(entries.getByRole("button", { name: "本地代码项目" })).toBeVisible();
  await expect(entries.getByRole("button", { name: "Remote-SSH 项目" })).toBeVisible();
  await expect(entries.getByRole("button", { name: "独立学科空间" })).toBeVisible();

  await entries.getByRole("button", { name: "Remote-SSH 项目" }).click();
  await expect.poll(async () => (await posted()).includes("trainer.workspace.connectRemote")).toBe(true);

  await entries.getByRole("button", { name: "独立学科空间" }).click();
  await expect.poll(async () => (await posted()).includes("trainer.workspace.createStudyProject")).toBe(true);
});
