const { test, expect } = require("playwright/test");

/**
 * A draft is the learner's own words. It used to reach persistence only after a
 * 500ms debounce, and the page-exit flush that was meant to cover the window
 * never ran in a closing webview: restarting VS Code restored the practice card
 * and an empty composer. The persisted state must already carry a keystroke, so
 * the assertion reads it in the same task as the input event — no timer can
 * have fired yet.
 */
test("a composer keystroke is persisted without waiting for the debounce", async ({ page }) => {
  await page.goto(
    "/vscode-preview.html?view=coach&scenario=ready&lang=zh-CN&connection=connected&run=draft-persistence",
  );
  await expect(page.locator('#root[data-trainer-app-ready="true"]')).toBeVisible();
  const composer = page.locator("#coach-composer");
  await expect(composer).toBeEditable();

  const typed = "重启后继续检查边界条件";
  const persisted = await page.evaluate((value) => {
    const input = document.querySelector("#coach-composer");
    const setValue = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value").set;
    setValue.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
    const key =
      window.__TRAINER_PREVIEW_STORAGE_KEY__ ??
      `trainer:webview:preview:${window.location.search || "default"}`;
    const raw = window.localStorage.getItem(key);
    return { key, draft: raw ? JSON.parse(raw).composerDraft ?? null : null };
  }, typed);

  expect(persisted.draft, `nothing persisted under ${persisted.key}`).toBe(typed);
});
