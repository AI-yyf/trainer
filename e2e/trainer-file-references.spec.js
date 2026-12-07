const { test, expect } = require("playwright/test");

/**
 * A file the coach names in a reply is something the learner can go to: the
 * reference opens the file read-only at the line, and the collapsed tool-trail
 * capsule under the reply summarizes what was consulted and how long it took.
 *
 * The preview has no editor, so it records each jump instead of performing it.
 */

async function openCoachPreview(page) {
  await page.goto(
    `/vscode-preview.html?view=coach&lang=zh-CN&connection=connected&scenario=ready&run=file-references`,
  );
  await expect(page.locator('#root[data-trainer-app-ready="true"]')).toBeVisible();
}

async function seedReplyWithFileReferences(page) {
  await page.evaluate(() => {
    const current = /** @type {import('../extension/webview/src/lib/types').BootstrapData} */ (window.__TRAINER_BOOTSTRAP__);
    window.__TRAINER_PREVIEW_APPLY_HOST_MESSAGE__({ type: "bootstrap", payload: {
      ...current,
      sessionHistoryRestored: true,
      conversation: [
        { id: "fr-user", role: "user", author: "你", body: "为什么这里会超时？", timestamp: "" },
        {
          id: "fr-coach",
          role: "assistant",
          author: "Trainer",
          timestamp: "",
          body: "超时出现在 `payments.py:42` 的重试循环里；对照 src/app.py:10-20 的配置就能看到原因。",
          durationMs: 4100,
          parts: [
            {
              type: "tool_call",
              id: "c1",
              name: "project_read",
              status: "completed",
              args: { action: "read", path: "payments.py", start_line: 40, end_line: 92 },
              step: 1,
            },
            { type: "tool_result", callId: "c1", name: "project_read", result: "读取了 53 行", summary: "读取了 53 行" },
            {
              type: "tool_call",
              id: "c2",
              name: "project_read",
              status: "completed",
              args: { action: "read", path: "src/app.py", start_line: 10, end_line: 20 },
              step: 2,
            },
            { type: "tool_result", callId: "c2", name: "project_read", result: "读取了 11 行", summary: "读取了 11 行" },
          ],
        },
      ],
    } });
  });
}

async function recordedJumps(page) {
  return page.evaluate(() => window.__TRAINER_PREVIEW_FILE_OPENS__ ?? []);
}

test("a file the coach names in the reply opens at the line it named", async ({ page }) => {
  await openCoachPreview(page);
  await seedReplyWithFileReferences(page);

  const coach = page.locator('[data-surface="coach"]');
  const inline = coach.locator('[data-file-reference="payments.py:42"]');
  const inProse = coach.locator(".message-markdown__file-ref", { hasText: "src/app.py:10-20" });
  await expect(inline).toBeVisible();
  await expect(inProse).toHaveCount(1);
  await expect(inline).toHaveAttribute("title", "打开 payments.py:42（只读）");

  await inline.click();
  await inProse.click();

  expect(await recordedJumps(page)).toEqual([
    { path: "payments.py", line: 42 },
    { path: "src/app.py", line: 10, endLine: 20 },
  ]);
});

test("words that merely contain a dot stay plain text", async ({ page }) => {
  await openCoachPreview(page);
  await page.evaluate(() => {
    const current = /** @type {import('../extension/webview/src/lib/types').BootstrapData} */ (window.__TRAINER_BOOTSTRAP__);
    window.__TRAINER_PREVIEW_APPLY_HOST_MESSAGE__({ type: "bootstrap", payload: {
      ...current,
      sessionHistoryRestored: true,
      conversation: [
        { id: "fr-user", role: "user", author: "你", body: "Node.js 和 v1.2 有什么关系？", timestamp: "" },
        {
          id: "fr-coach",
          role: "assistant",
          author: "Trainer",
          timestamp: "",
          body: "Node.js 是运行时，v1.2 是版本号；`config.yaml` 才是文件。",
        },
      ],
    } });
  });

  const coach = page.locator('[data-surface="coach"]');
  await expect(coach.locator(".message-markdown__file-ref")).toHaveCount(0);
  await expect(coach.locator('[data-file-reference="config.yaml"]')).toHaveCount(1);
  await expect(coach.locator('[data-file-reference="Node.js"], [data-file-reference="v1.2"]')).toHaveCount(0);
});

test("the tool-trail capsule reads files consulted and time taken, then jumps", async ({ page }) => {
  await openCoachPreview(page);
  await seedReplyWithFileReferences(page);

  const summary = page.getByTestId("coach-work-trail-summary");
  await expect(summary).toContainText("查阅 2 个文件");
  await expect(summary).toContainText("4.1s");
  await expect(summary).toHaveAttribute("aria-expanded", "false");
  // Collapsed by default: the timeline collapse region stays aria-hidden until opened.
  const collapse = page.locator('[data-testid="turn-process-timeline"] .agent-timeline__collapse');
  await expect(collapse).toHaveAttribute("aria-hidden", "true");
  const rows = page.locator('[data-testid="turn-process-timeline"] [data-testid="turn-timeline-tool-row"]');
  await expect(rows).toHaveCount(2);
  await summary.click();
  await expect(summary).toHaveAttribute("aria-expanded", "true");
  await expect(collapse).toHaveAttribute("aria-hidden", "false");
  const firstTarget = rows.first().locator('[data-file-target="payments.py:40-92"]');
  await expect(firstTarget).toBeVisible();

  await firstTarget.click();

  expect(await recordedJumps(page)).toEqual([{ path: "payments.py", line: 40, endLine: 92 }]);
});
