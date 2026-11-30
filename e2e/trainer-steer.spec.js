const { test, expect } = require("playwright/test");

/**
 * While a reply streams, a message typed into the composer steers that reply:
 * the running turn reads it at its next step instead of queueing it for after.
 *
 * `?steer=1` scripts a steerable reply in the preview harness. It announces
 * that it can be steered — the way a real agent-loop turn does — then leaves a
 * window, as a slow model would, in which an interjection can land.
 */

const STEER_TEXT = "别展开推导，直接看第 42 行";
const REQUEST = "这段为什么会报 KeyError？请从推导讲起。";

async function openSteerablePreview(page, extraQuery = "") {
  await page.goto(
    `/vscode-preview.html?view=coach&lang=zh-CN&connection=connected&scenario=ready&steer=1${extraQuery}`,
  );
  await expect(page.locator('#root[data-trainer-app-ready="true"]')).toBeVisible();
}

function coachSurface(page) {
  return page.locator('[data-surface="coach"]');
}

test("a message sent while a reply streams steers that reply", async ({ page }) => {
  await openSteerablePreview(page);
  const composer = page.locator("#coach-composer");
  await composer.fill(REQUEST);
  await page.locator(".composer__send").click();

  // The reply is running (the button is Stop) and the composer stays usable.
  await expect(page.locator(".composer__send.is-busy")).toBeVisible();
  await composer.fill(STEER_TEXT);
  // Quiet until the learner types against the running reply; then one line
  // says what Enter does now.
  await expect(page.getByTestId("composer-steer-hint")).toContainText("现在发送会直接插入");
  await composer.press("Enter");

  // The interjection shows at once.
  await expect(coachSurface(page).getByText(STEER_TEXT, { exact: true }).first()).toBeVisible();
  // The reply the learner reads carries the turn taken after the interjection.
  await expect(coachSurface(page).locator(".message-bubble__body").last()).toContainText(
    `好的，按你的插话调整：${STEER_TEXT}`,
    { timeout: 20000 },
  );
  // The stream settled; the interjection was confirmed once, not re-sent later.
  await expect(page.locator(".composer__send.is-busy")).toHaveCount(0);
  await expect(coachSurface(page).getByText(STEER_TEXT, { exact: true })).toHaveCount(1);
});

test("the queue button still parks a message for after the reply", async ({ page }) => {
  await openSteerablePreview(page);
  const composer = page.locator("#coach-composer");
  await composer.fill(REQUEST);
  await page.locator(".composer__send").click();
  await expect(page.locator(".composer__send.is-busy")).toBeVisible();

  const parked = "另外，这个函数是谁调用的？";
  await composer.fill(parked);
  // Enter steers; the paper-plane beside Stop is the explicit way to queue.
  await expect(page.locator(".composer__queue-btn")).toHaveAttribute("title", "排队发送");
  await page.locator(".composer__queue-btn").click();
  // The reply keeps running; the parked message has not started a turn.
  await expect(page.locator(".composer__send.is-busy")).toBeVisible();
  await expect(composer).toHaveValue("");

  // The running reply finishes untouched, then the parked message goes out.
  await expect(coachSurface(page).locator(".message-bubble__body").last()).not.toContainText(
    "按你的插话调整",
    { timeout: 20000 },
  );
  await expect(coachSurface(page).getByText(parked, { exact: true }).first()).toBeVisible({ timeout: 20000 });
});

test("an interjection the reply cannot take goes out as the next message after it", async ({ page }) => {
  await openSteerablePreview(page);
  const composer = page.locator("#coach-composer");
  await composer.fill(REQUEST);
  await page.locator(".composer__send").click();
  await expect(page.locator(".composer__send.is-busy")).toBeVisible();

  // What the host reports when the sidecar declines an interjection: the
  // reply has no boundary left that would read it.
  await page.evaluate(() => {
    window.__TRAINER_PREVIEW_APPLY_HOST_MESSAGE__({
      type: "stream/steerRejected",
      payload: { text: "这句没能插入", reason: "turn_cannot_take_an_interjection" },
    });
  });

  // The reply finishes first, untouched…
  await expect(page.locator(".composer__send.is-busy")).toHaveCount(0, { timeout: 20000 });
  // …then the parked text goes out as an ordinary message, so nothing typed is lost.
  await expect(coachSurface(page).getByText("这句没能插入", { exact: true }).first()).toBeVisible({
    timeout: 20000,
  });
  await expect(page.locator(".composer__send.is-busy")).toHaveCount(0, { timeout: 20000 });

  // Shown once: its echo above the reply is gone, and the real turn stands below it.
  await expect(coachSurface(page).getByText("这句没能插入", { exact: true })).toHaveCount(1);
  const requests = await page.evaluate(() => window.__TRAINER_PREVIEW_TURN_REQUESTS__ ?? []);
  // The reply was not restarted for it: the first turn, then the parked one.
  expect(requests).toHaveLength(2);
  expect(requests[0].text).toBe(REQUEST);
  expect(requests[1].text).toBe("这句没能插入");
});


test("an interjection stays on screen for a reply that runs longer than an echo's lifetime", async ({ page }) => {
  // Its transcript row only reaches the webview with the snapshot at the end
  // of the reply, and a slow model can spend minutes on the step that follows
  // an interjection — past the 2 minutes an ordinary unsent echo is given.
  await page.clock.install();
  await openSteerablePreview(page, "&steerHoldMs=180000");
  const composer = page.locator("#coach-composer");
  await composer.fill(REQUEST);
  await page.locator(".composer__send").click();
  await expect(page.locator(".composer__send.is-busy")).toBeVisible();
  await composer.fill(STEER_TEXT);
  await composer.press("Enter");
  await expect(coachSurface(page).getByText(STEER_TEXT, { exact: true }).first()).toBeVisible();
  // The scripted reply has taken it and is now on its long next step.
  await page.clock.runFor(200);

  // Two minutes pass and the reply is still running, as far as the learner can see.
  await page.clock.fastForward(125_000);
  await expect(page.locator(".composer__send.is-busy")).toBeVisible();
  await expect(coachSurface(page).getByText(STEER_TEXT, { exact: true })).toHaveCount(1);

  // The reply ends: the snapshot carries the interjection, and the echo gives way to it.
  await page.clock.fastForward(60_000);
  await expect(page.locator(".composer__send.is-busy")).toHaveCount(0);
  await expect(coachSurface(page).getByText(STEER_TEXT, { exact: true })).toHaveCount(1);
  await expect(coachSurface(page).locator(".message-bubble__body").last()).toContainText(
    `好的，按你的插话调整：${STEER_TEXT}`,
  );
});

test("a question asked from the editor is a turn of its own, not an interjection in the running reply", async ({ page }) => {
  await openSteerablePreview(page);
  const composer = page.locator("#coach-composer");
  await composer.fill(REQUEST);
  await page.locator(".composer__send").click();
  await expect(page.locator(".composer__send.is-busy")).toBeVisible();

  // "Explain this selection" in the editor sends at once, code and all.
  const question = "解释一下这段代码：retries = retries - 1";
  await page.evaluate((draft) => {
    window.__TRAINER_PREVIEW_APPLY_HOST_MESSAGE__({
      type: "ui/coachPrompt",
      payload: { draft, source: "commandPalette", submit: true },
    });
  }, question);

  // The running reply keeps its course; the question follows as the next turn.
  await expect
    .poll(async () => (await page.evaluate(() => window.__TRAINER_PREVIEW_TURN_REQUESTS__ ?? [])).length, { timeout: 20000 })
    .toBe(2);
  await expect(page.locator(".composer__send.is-busy")).toHaveCount(0, { timeout: 20000 });
  const requests = await page.evaluate(() => window.__TRAINER_PREVIEW_TURN_REQUESTS__ ?? []);
  expect(requests[0].text).toBe(REQUEST);
  expect(requests[1].text).toBe(question);
  await expect(coachSurface(page).locator(".message-bubble__body").first()).not.toContainText("按你的插话调整");
});
