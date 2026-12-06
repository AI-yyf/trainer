const { test, expect } = require("playwright/test");

test("streamed coach Markdown keeps its list, references and table layout when the reply finishes", async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 800 });
  await page.goto("/vscode-preview.html?view=coach&lang=zh-CN&connection=connected&scenario=ready");
  await expect(page.locator('#root[data-trainer-app-ready="true"]')).toBeVisible();

  const messageId = "markdown-layout";
  const history = [{ id: "question", role: "user", author: "You", body: "示例", timestamp: "" }];
  await post(page, "state/patch", { conversation: history });
  await expect(page.locator('[data-message-id="question"]')).toBeVisible();
  const body = [
    "## 运行示例", "",
    "第一句在源码中", "换行。  ", "这里才是新行。", "",
    "1. 准备", "", "   - 安装工具", "", "   ```python",
    "   print(42)", "   ```", "", "2. 查看[说明][docs]", "",
    "| 项目 | 说明 |", "| --- | --- |", "| 命令 | 运行 **示例**<br>然后检查 |",
  ].join("\n");
  await page.evaluate(({ messageId, body }) => {
    const send = window.__TRAINER_PREVIEW_APPLY_HOST_MESSAGE__;
    send({ type: "stream/start", payload: { messageId } });
    send({ type: "stream/chunk", payload: { messageId, chunk: body } });
  }, { messageId, body });

  const reply = page.locator(".message-markdown").filter({ has: page.getByRole("heading", { name: "运行示例" }) });
  const list = reply.locator("ol");
  await expect(list.locator(":scope > li")).toHaveCount(2);
  await expect(list.locator("li ul li")).toHaveText("安装工具");
  await expect(list.locator("li pre code")).toHaveText("print(42)");

  await page.evaluate((id) => {
    window.__TRAINER_PREVIEW_APPLY_HOST_MESSAGE__({
      type: "stream/chunk", payload: { messageId: id, chunk: "\n\n[docs]: https://example.com/guide" },
    });
  }, messageId);
  async function checkLayout() {
    await expect(list.locator(":scope > li")).toHaveCount(2);
    await expect(list.getByRole("link", { name: "说明" })).toHaveAttribute("href", "https://example.com/guide");
    await expect(reply.locator("p").filter({ hasText: "第一句" }).locator("br")).toHaveCount(1);
    const table = reply.getByRole("table");
    await expect(table.getByRole("columnheader", { name: "说明" })).toBeInViewport();
    await expect(table.locator("td strong")).toHaveText("示例");
    await expect(table.locator("td br")).toHaveCount(1);
    await expect(table.locator("tr").first()).toHaveCSS("display", "table-row");
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  }
  await checkLayout();
  const originalHeading = await reply.getByRole("heading").elementHandle();
  await page.evaluate((id) => window.__TRAINER_PREVIEW_APPLY_HOST_MESSAGE__({
    type: "stream/complete", payload: { messageId: id },
  }), messageId);
  await expect(reply).not.toHaveClass(/is-streaming/);
  await checkLayout();
  await post(page, "state/patch", {
    conversation: history,
    streamingState: { isStreaming: true, streamMessageId: messageId, streamedContent: "过期的快照" },
  });
  await expect(reply).not.toHaveClass(/is-streaming/);
  await post(page, "state/patch", { conversation: history, streamingState: { isStreaming: false } });
  await expect(reply).toHaveCount(1);
  const final = { id: "saved-layout", author: "Trainer", role: "assistant", timestamp: "", body: "" };
  await post(page, "state/patch", { conversation: [...history, final] });
  await expect(page.locator('[data-message-id="saved-layout"] h2')).toHaveText("运行示例");
  final.body = body + "\n\n[docs]: https://example.com/guide\n\n已保存。";
  await post(page, "state/patch", { conversation: [...history, final] });
  await expect(reply).toContainText("已保存。");
  await checkLayout();
  expect(await originalHeading.evaluate(node => node.isConnected)).toBe(true);
  // Cold open renders the saved transcript without any live stream state.
  await page.reload();
  await expect(page.locator('#root[data-trainer-app-ready="true"]')).toBeVisible();
  await post(page, "state/patch", { conversation: [...history, final] });
  await expect(reply).toContainText("已保存。");
  await checkLayout();
});

function post(page, type, payload) {
  return page.evaluate(message => window.__TRAINER_PREVIEW_APPLY_HOST_MESSAGE__(message), { type, payload });
}

test("a transcript arriving before completion keeps one reply and the reader's place", async ({ page }) => {
  await page.goto("/vscode-preview.html?view=coach&lang=zh-CN&connection=connected&sidepanel=1&scenario=ready");
  await expect(page.locator('#root[data-trainer-app-ready="true"]')).toBeVisible();
  const body = Array.from({ length: 75 }, (_, index) => `第 ${index + 1} 段正文`).join("\n\n");
  const history = [{ id: "question", role: "user", author: "You", body: "演示长回复", timestamp: "" }];
  const final = { id: "saved-long", role: "assistant", author: "Trainer", body, timestamp: "" };
  const messageId = "stream-long";
  await post(page, "state/patch", { conversation: history });
  await post(page, "stream/start", { messageId });
  await post(page, "stream/chunk", { messageId, chunk: body });
  const paragraph = page.getByText("第 35 段正文", { exact: true });
  await paragraph.scrollIntoViewIfNeeded();
  await expect(page.getByTestId("coach-scroll-to-bottom")).toHaveAttribute("aria-hidden", "false");
  const node = await paragraph.elementHandle();
  const position = await node.evaluate(el => el.getBoundingClientRect().top);
  await post(page, "state/patch", { conversation: [...history, final] });
  await expect(paragraph).toHaveCount(1);
  await post(page, "stream/complete", { messageId, stopReason: "completed" });
  await expect(page.locator('[data-message-id="saved-long"]')).toContainText("第 75 段正文");
  await expect(paragraph).toHaveCount(1);
  await expect(page.getByTestId("coach-scroll-to-bottom")).toHaveAttribute("aria-hidden", "false");
  expect(await node.evaluate(el => el.isConnected)).toBe(true);
  expect(Math.abs((await paragraph.boundingBox()).y - position)).toBeLessThan(4);
});

test("identical answers stay separate until saved and stay in their own session", async ({ page }) => {
  await page.goto("/vscode-preview.html?view=coach&lang=zh-CN&connection=connected&scenario=ready");
  await expect(page.locator('#root[data-trainer-app-ready="true"]')).toBeVisible();
  const body = "结果相同";
  const history = [
    { id: "previous", role: "assistant", author: "Trainer", body, timestamp: "" },
    { id: "question", role: "user", author: "You", body: "再做一次", timestamp: "" },
  ];
  await post(page, "state/patch", { conversation: history, sessionLabel: "first-chat" });
  await post(page, "stream/start", { messageId: "repeat" });
  await post(page, "stream/chunk", { messageId: "repeat", chunk: body });
  await post(page, "stream/complete", { messageId: "repeat" });
  await expect(page.getByText(body, { exact: true })).toHaveCount(2);
  await post(page, "state/patch", { sessionLabel: "second-chat", conversation: [] });
  await expect(page.getByText(body, { exact: true })).toHaveCount(0);
});

test("right-aligned message actions keep the narrow conversation within its width", async ({ page }) => {
  await page.goto("/vscode-preview.html?view=coach&lang=zh-CN&connection=connected&scenario=ready");
  await expect(page.locator('#root[data-trainer-app-ready="true"]')).toBeVisible();
  const conversation = [
    { id: "question", role: "user", author: "You", body: "浏览器连接验收。请只回复「连接正常」。", timestamp: "" },
    { id: "answer", role: "assistant", author: "Trainer", body: "连接正常", timestamp: "" },
  ];
  await post(page, "state/patch", { conversation });
  const thread = page.locator(".coach-conversation-view__list:visible");
  const edit = thread.getByTestId("message-edit-action");
  for (const width of [270, 320, 360, 426, 480]) {
    await page.setViewportSize({ width, height: 720 });
    await expect(edit).toBeVisible();
    for (const hover of [false, true]) {
      if (hover) await edit.hover();
      else await page.mouse.move(0, 0);
      expect(await thread.evaluate((list) => {
        list.scrollLeft = 100;
        return { overflow: list.scrollWidth - list.clientWidth, offset: list.scrollLeft };
      })).toEqual({ overflow: 0, offset: 0 });
    }
  }
});
