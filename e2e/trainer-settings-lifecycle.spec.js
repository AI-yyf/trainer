const { openSettingsCategory } = require("./template-navigation");
/**
 * Browser-preview coverage for Settings scenarios 32 and 33 in the 50-case matrix.
 *
 * Fixture preview verifies saved connection metadata. Live preview routes only the
 * sidecar responses so the failed test and corrected retry stay deterministic.
 */

const { randomUUID } = require("node:crypto");
const { test, expect } = require("playwright/test");

const PREVIEW_PATH = "/vscode-preview.html";

function buildPreviewUrl({ live = false } = {}) {
  const query = new URLSearchParams({
    view: "settings",
    lang: "en-US",
    connection: "connected",
    run: "settings-lifecycle",
  });
  if (live) {
    query.set("live", "1");
  }
  return `${PREVIEW_PATH}?${query.toString()}`;
}

function jsonResponse(body) {
  return {
    contentType: "application/json",
    headers: {
      "access-control-allow-origin": "*",
    },
    body: JSON.stringify(body),
  };
}

function collectConsoleErrors(page) {
  const errors = [];
  page.on("console", (message) => {
    if (message.type() === "error") {
      errors.push(message.text());
    }
  });
  return errors;
}

async function isDisclosureOpen(locator) {
  return locator.evaluate((element) =>
    element instanceof HTMLDetailsElement
      ? element.open
      : (element.matches(".collapse-section")
          ? element
          : element.querySelector(".collapse-section")
        )?.classList.contains("is-open") ?? false,
  );
}

async function clickDisclosureToggle(locator) {
  const isDetails = await locator.evaluate(
    (element) => element instanceof HTMLDetailsElement,
  );
  if (isDetails) {
    await locator.locator(":scope > summary").first().click();
    return;
  }
  await locator.locator(".collapse-section__header").first().click();
}

async function openProviderDetails(page) {
  await openSettingsCategory(page, "connection");
  // Connected state shows the compact summary card — the "Edit configuration"
  // level exposes the connection form directly (advanced diagnostics live one
  // level deeper and are not needed for field edits).
  const editButton = page.locator('[data-settings-detail="connection"] .settings-sheet__pane').getByRole("button", { name: "Edit configuration", exact: true });
  if (await editButton.count()) {
    await editButton.click();
  }
  const connectionFields = providerConnectionFields(page);
  await expect(connectionFields.getByLabel("Service root")).toBeVisible();
  await openAdvancedSettings(page);
  return page;
}

// The form opens with the three things a connection needs — service address,
// API key, model. Everything else (name, network proxy, protocol, limits,
// diagnostics) sits behind one collapsed disclosure.
async function openAdvancedSettings(page) {
  const disclosure = page.getByTestId("connection-advanced-settings");
  if (!(await disclosure.count())) {
    return;
  }
  // A re-render right after the form opens can re-mount the disclosure
  // closed; open it again until it stays open.
  for (let attempt = 0; attempt < 4; attempt += 1) {
    if (await disclosure.evaluate((node) => node.open)) {
      return;
    }
    await disclosure.locator(":scope > summary").click();
    await page.waitForTimeout(150);
  }
  await expect(disclosure).toHaveAttribute("open", "");
}

async function setProviderConnectionName(page, name) {
  await page.getByLabel("Connection name (optional)", { exact: true }).fill(name);
}

async function openProviderProfiles(page) {
  const profiles = page.locator(".settings-sheet__provider-profiles");
  await expect(profiles).toBeVisible();
  return profiles;
}

function providerConnectionFields(root) {
  return root.locator('[data-settings-section="connection"]');
}

function providerModelPicker(detail) {
  return providerConnectionFields(detail).locator("details.settings-model-picker");
}

function providerTestButton(page) {
  return page.getByRole("button", { name: /^(Test Connection|Test again)$/ }).first();
}

async function expectPreviewHarness(page) {
  const storageKey = await page.evaluate(() => window.__TRAINER_PREVIEW_STORAGE_KEY__);
  const expectedStorageKey = `trainer:webview:preview:${new URL(page.url()).search || "default"}`;
  expect(storageKey, "The browser preview entry must be built before this test runs.").toBe(
    expectedStorageKey,
  );
}

function providerManualModelInput(root) {
  return root.locator('label.settings-field:has(> span:text-is("Model")) > input');
}

async function setProviderModel(detail, model) {
  const picker = providerModelPicker(detail);
  if ((await picker.count()) === 0) {
    await providerManualModelInput(providerConnectionFields(detail)).fill(model);
    return;
  }
  await expect(picker).toBeVisible();
  if (!(await picker.evaluate((element) => element.open))) {
    await picker.locator(":scope > summary").click();
  }
  const summary = picker.locator(":scope > summary");
  if (await summary.textContent().then((text) => text?.includes(model) ?? false)) {
    await expect(summary).toContainText(model);
    return;
  }

  const select = picker.getByRole("combobox", { name: "Model", exact: true });
  if (await select.isVisible()) {
    const hasMatchingOption = await select.locator("option").evaluateAll(
      (options, expectedModel) =>
        options.some((option) => option.textContent?.trim() === expectedModel || option.value === expectedModel),
      model,
    );
    if (hasMatchingOption) {
      await select.selectOption({ label: model });
      await expect(picker.locator(":scope > summary")).toContainText(model);
      return;
    }
  }

  let search = picker.getByRole("searchbox", { name: "Filter models", exact: true });
  if (!(await search.isVisible())) {
    const manualEntryButton = picker.getByRole("button", { name: "Enter a full model name", exact: true });
    await expect(manualEntryButton).toBeVisible();
    await manualEntryButton.click();
    search = picker.getByRole("searchbox", { name: "Filter models", exact: true });
  }

  await search.fill(model);
  await picker.getByRole("button", { name: `Use ${model}`, exact: true }).click();
  await expect(picker.locator(":scope > summary")).toContainText(model);
}

async function openProviderAdvanced(page) {
  await expect(page.locator(".settings-advanced-card")).toBeVisible();
}

async function openProviderModelLimits(detail) {
  const catalog = detail.locator("details.settings-sheet__provider-catalog");
  if ((await catalog.count()) > 0) {
    if (!(await catalog.evaluate((element) => element.open))) {
      await catalog.locator(":scope > summary").click();
    }
  }
  const limits = detail.locator("details.settings-sheet__model-limits-panel");
  if (!(await limits.evaluate((element) => element.open))) {
    await limits.locator(":scope > summary").click();
  }
  await expect(limits.locator(":scope > summary")).toBeVisible();
  return limits;
}

function providerContextWindowInput(limits) {
  return limits.locator('input[type="number"]').nth(0);
}

function providerMaxOutputInput(limits) {
  return limits.locator('input[type="number"]').nth(1);
}

async function readPreviewPersistence(page, credential) {
  return page.evaluate((ephemeralCredential) => {
    const storageKey = `trainer:webview:preview:${window.location.search || "default"}`;
    const serialized = window.localStorage.getItem(storageKey) ?? "";
    const parsed = serialized ? JSON.parse(serialized) : {};
    const provider = parsed.previewProviderConfig ?? {};
    return {
      hasStorageKey: Boolean(serialized),
      hasEphemeralCredential: serialized.includes(ephemeralCredential),
      provider: {
        name: provider.name,
        baseUrl: provider.baseUrl,
        model: provider.model,
        protocol: provider.protocol,
        contextWindowTokens: provider.contextWindowTokens,
        maxOutputTokens: provider.maxOutputTokens,
        lastTestOk: provider.lastTestResult?.ok,
        profileNames: Array.isArray(provider.providerProfiles)
          ? provider.providerProfiles.map((profile) => profile?.name)
          : [],
      },
    };
  }, credential);
}

test.describe("Trainer Settings provider lifecycle", () => {
  test.setTimeout(60_000);

  test("32/33: saves reusable metadata, shows a failed test, then clears it after a corrected retry", async ({
    page,
  }) => {
    const consoleErrors = collectConsoleErrors(page);
    const ephemeralCredential = `preview-run-${randomUUID()}`;
    const providerName = "Lifecycle preview provider";
    const providerBaseUrl = "https://provider.invalid/v1";
    const rejectedModel = "lifecycle-rejected-model";
    const correctedModel = "lifecycle-corrected-model";
    const failedDetail = "The selected model is unavailable in this test transport.";
    const providerTestPayloads = [];

    await page.addInitScript(() => {
      const initializationKey = "trainer-settings-lifecycle-storage-cleared";
      if (window.sessionStorage.getItem(initializationKey)) {
        return;
      }
      window.localStorage.clear();
      window.sessionStorage.setItem(initializationKey, "true");
    });
    await page.route("**/v1/coach/health", async (route) => {
      await route.fulfill(jsonResponse({ status: "ok" }));
    });
    await page.route("**/v1/coach/sessions/action", async (route) => {
      await route.fulfill(
        jsonResponse({
          session_id: "settings-lifecycle-preview-session",
        }),
      );
    });
    await page.route("**/v1/learning/memory/action", async (route) => {
      await route.fulfill(jsonResponse({}));
    });
    await page.route("**/v1/learning/memory**", async (route) => {
      await route.fulfill(jsonResponse({}));
    });
    await page.route("**/v1/providers/action", async (route) => {
      const payload = JSON.parse(route.request().postData() || "{}");
      providerTestPayloads.push(payload);
      const failed = providerTestPayloads.length === 1;
      await page.evaluate(() => window.__TRAINER_PREVIEW_APPLY_HOST_MESSAGE__?.({
        type: 'operation/status',
        payload: { tone: 'info', message: 'Trainer backend is ready.' },
      }));

      await route.fulfill(
        jsonResponse(
          failed
            ? {
                ok: false,
                status: "model_not_found",
                detail: failedDetail,
                error_category: "model_not_found",
                retryable: true,
                status_code: 404,
              }
            : {
                ok: true,
                status: "connected",
                error_category: null,
                status_code: null,
                retryable: null,
                diagnostics: ["Mock transport accepted the corrected model."],
                capability_evidence: [
                  { name: "tools", declared: true, observed: true, state: "verified" },
                  { name: "streaming", declared: true, observed: true, state: "verified" },
                ],
                tools_ready: true,
                streaming_ready: true,
              },
        ),
      );
    });

    await page.goto(buildPreviewUrl());
    await page.waitForLoadState("networkidle");
    await expectPreviewHarness(page);

    // Connected state shows the compact summary card; the details fold only
    // exists once the edit form is opened.
    await openSettingsCategory(page, "connection");
    const editButton = page.getByRole("button", { name: "Edit configuration", exact: true });
    await expect(editButton).toBeVisible();
    await editButton.click();
    // The advanced card now sits behind the collapsed "Advanced settings"
    // disclosure; openProviderDetails opens it.
    await expect(page.locator(".settings-advanced-card")).toBeHidden();

    const detail = await openProviderDetails(page);
    await expect(page.locator(".settings-advanced-card")).toBeVisible();
    await setProviderConnectionName(page, providerName);
    await providerConnectionFields(detail).getByLabel("Service root").fill(providerBaseUrl);
    await setProviderModel(detail, rejectedModel);
    await providerConnectionFields(detail).getByLabel("API Key", { exact: true }).fill(ephemeralCredential);
    // Model limits live in the advanced "Connection details" level.
    await openProviderAdvanced(page);
    const modelLimits = await openProviderModelLimits(detail);
    await providerContextWindowInput(modelLimits).fill("24000");
    await providerMaxOutputInput(modelLimits).fill("2048");

    const profiles = await openProviderProfiles(page);
    await profiles.getByRole("button", { name: "Save as connection", exact: true }).click();
    await expect(page.locator(".template-global-state [data-system-state=success]")).toContainText("Saved");
    await expect(
      profiles.locator(".settings-provider-profile").filter({ hasText: providerName }),
    ).toBeVisible();

    const savedPersistence = await readPreviewPersistence(page, ephemeralCredential);
    expect(savedPersistence).toMatchObject({
      hasStorageKey: true,
      hasEphemeralCredential: false,
      provider: {
        name: providerName,
        baseUrl: providerBaseUrl,
        model: rejectedModel,
        protocol: "openai_chat_completions_compatible",
        contextWindowTokens: 24000,
        maxOutputTokens: 2048,
      },
    });
    expect(savedPersistence.provider.profileNames).toContain(providerName);

    await page.reload();
    await page.waitForLoadState("networkidle");
    const reloadedDetail = await openProviderDetails(page);
    await openProviderAdvanced(page);
    await expect(page.getByLabel("Connection name (optional)", { exact: true })).toHaveValue(providerName);
    await expect(
      providerConnectionFields(reloadedDetail).getByLabel("Service root"),
    ).toHaveValue(providerBaseUrl);
    if ((await providerModelPicker(reloadedDetail).count()) === 0) {
      await expect(
        providerManualModelInput(providerConnectionFields(reloadedDetail)),
      ).toHaveValue(rejectedModel);
    } else {
      await expect(
        providerModelPicker(reloadedDetail).locator(":scope > summary"),
      ).toContainText(rejectedModel);
    }
    await openProviderAdvanced(page);
    const reloadedModelLimits = await openProviderModelLimits(reloadedDetail);
    await expect(providerContextWindowInput(reloadedModelLimits)).toHaveValue("24000");
    await expect(providerMaxOutputInput(reloadedModelLimits)).toHaveValue("2048");
    await expect(providerConnectionFields(reloadedDetail).getByLabel("API Key", { exact: true })).toHaveValue("");

    await page.goto(buildPreviewUrl({ live: true }));
    await page.waitForLoadState("networkidle");
    await expectPreviewHarness(page);
    // Live mode starts unconfigured: the first level is the paste card plus
    // the template-directory entry; applying a template lands in edit mode.
    await openSettingsCategory(page, "connection");
    const templateEntry = page.locator('[data-settings-template-entry="true"]');
    if (await templateEntry.count()) {
      await templateEntry.click();
      await page
        .locator(".settings-provider-directory__item")
        .filter({ hasText: "Custom (OpenAI-compatible)" })
        .click();
    }
    const liveDetail = await openProviderDetails(page);
    await setProviderConnectionName(page, providerName);
    await providerConnectionFields(liveDetail).getByLabel("Service root").fill(providerBaseUrl);
    await setProviderModel(liveDetail, rejectedModel);
    await providerConnectionFields(liveDetail)
      .getByLabel("API Key", { exact: true })
      .fill(ephemeralCredential);
    const liveProfiles = await openProviderProfiles(page);
    await liveProfiles.getByRole("button", { name: "Save as connection", exact: true }).click();
    await expect(
      liveProfiles.locator(".settings-provider-profile").filter({ hasText: providerName }),
    ).toBeVisible();

    const firstTestButton = providerTestButton(page);
    await expect(firstTestButton).toBeEnabled();
    const firstTestRequest = page.waitForRequest(
      (request) => new URL(request.url()).pathname === "/v1/providers/action",
    );
    await firstTestButton.click();
    await firstTestRequest;
    await expect(page.locator("[data-system-state=recoverable-error]")).toBeVisible();
    await expect(page.locator("[data-system-state=recoverable-error]")).not.toContainText(failedDetail);
    await expect(page.locator("[data-settings-availability=true]")).toContainText(
      "No model is available right now",
    );

    const failedPayload = providerTestPayloads[0];
    expect(failedPayload).toMatchObject({
      provider: {
        name: providerName,
        baseUrl: providerBaseUrl,
        model: rejectedModel,
        protocol: "openai_chat_completions_compatible",
      },
      response_language: "en-US",
    });
    expect(typeof failedPayload.api_key).toBe("string");
    expect(failedPayload.api_key.length).toBeGreaterThan(0);
    expect(failedPayload.provider).not.toHaveProperty("apiKey");

    // The failed-test host update returns the view to the summary card;
    // re-enter edit mode before adjusting the model.
    await openProviderDetails(page);
    await setProviderModel(liveDetail, correctedModel);
    await page
      .getByRole("button", { name: "Save and use this connection", exact: true })
      .click();
    await expect(page.locator(".template-global-state [data-system-state=success]")).toBeVisible();
    const secondTestButton = providerTestButton(page);
    await expect(secondTestButton).toBeEnabled();
    const secondTestRequest = page.waitForRequest(
      (request) => new URL(request.url()).pathname === "/v1/providers/action",
    );
    await secondTestButton.click();
    await secondTestRequest;
    await expect(page.locator(".template-global-state [data-system-state=success]")).toBeVisible();
    await expect(page.locator(".settings-model-editor")).toBeVisible();
    await expect(page.locator(".settings-model-editor")).not.toContainText(
      "No model is available right now",
    );

    // A second success has the same outcome text; it must still end its busy state.
    await expect(providerTestButton(page)).toBeEnabled();
    const repeatedTestRequest = page.waitForRequest(
      (request) => new URL(request.url()).pathname === "/v1/providers/action",
    );
    await providerTestButton(page).click();
    await repeatedTestRequest;
    await expect(providerTestButton(page)).toBeEnabled();
    await expect(page.locator(".settings-model-editor")).toBeVisible();
    expect(providerTestPayloads).toHaveLength(3);

    const correctedPayload = providerTestPayloads[1];
    expect(correctedPayload).toMatchObject({
      provider: {
        name: providerName,
        baseUrl: providerBaseUrl,
        model: correctedModel,
        protocol: "openai_chat_completions_compatible",
      },
      response_language: "en-US",
    });
    expect(typeof correctedPayload.api_key).toBe("string");
    expect(correctedPayload.api_key.length).toBeGreaterThan(0);
    expect(correctedPayload.provider).not.toHaveProperty("apiKey");

    const correctedPersistence = await readPreviewPersistence(page, ephemeralCredential);
    expect(correctedPersistence).toMatchObject({
      hasEphemeralCredential: false,
      provider: {
        name: providerName,
        baseUrl: providerBaseUrl,
        model: correctedModel,
        lastTestOk: true,
      },
    });
    expect(consoleErrors).toEqual([]);
  });

  test("network proxy direct-connect toggle renders in connection settings and forwards ignoreSystemProxy", async ({ page }) => {
    const consoleErrors = collectConsoleErrors(page);
    const providerTestPayloads = [];

    await page.route("**/v1/coach/health", async (route) => {
      await route.fulfill(jsonResponse({ status: "ok" }));
    });
    await page.route("**/v1/coach/sessions/action", async (route) => {
      await route.fulfill(jsonResponse({ session_id: "settings-proxy-toggle-session" }));
    });
    await page.route("**/v1/learning/memory/action", async (route) => {
      await route.fulfill(jsonResponse({}));
    });
    await page.route("**/v1/learning/memory**", async (route) => {
      await route.fulfill(jsonResponse({}));
    });
    await page.route("**/v1/providers/action", async (route) => {
      providerTestPayloads.push(JSON.parse(route.request().postData() || "{}"));
      await route.fulfill(
        jsonResponse({
          ok: true,
          status: "connected",
          error_category: null,
          status_code: null,
          retryable: null,
          diagnostics: ["Direct transport accepted."],
          capability_evidence: [
            { name: "tools", declared: true, observed: true, state: "verified" },
            { name: "streaming", declared: true, observed: true, state: "verified" },
          ],
          tools_ready: true,
          streaming_ready: true,
        }),
      );
    });

    await page.goto(buildPreviewUrl({ live: true }));
    await page.waitForLoadState("networkidle");
    await expectPreviewHarness(page);
    await openSettingsCategory(page, "connection");
    const templateEntry = page.locator('[data-settings-template-entry="true"]');
    if (await templateEntry.count()) {
      await templateEntry.click();
      await page
        .locator(".settings-provider-directory__item")
        .filter({ hasText: "Custom (OpenAI-compatible)" })
        .click();
    }
    const detail = await openProviderDetails(page);

    const proxyToggle = page.locator('[data-ignore-system-proxy-toggle="true"]');
    await expect(proxyToggle).toBeVisible();
    await proxyToggle.getByRole("button").first().click();
    await page.getByRole("option", { name: /Ignore system proxy/i }).click();

    await providerConnectionFields(detail).getByLabel("Service root").fill("https://provider.invalid/v1");
    await setProviderModel(detail, "gpt-4.1-mini");
    await providerConnectionFields(detail).getByLabel("API Key", { exact: true }).fill(`sk-proxy-toggle-${randomUUID()}`);
    await page.getByRole("button", { name: "Save and use this connection", exact: true }).click();

    const testRequest = page.waitForRequest(
      (request) => new URL(request.url()).pathname === "/v1/providers/action",
    );
    await providerTestButton(page).click();
    await testRequest;
    // The request event can resolve before the route handler has pushed its
    // body under load; poll the captured payload instead of racing the push.
    await expect.poll(() => providerTestPayloads.length).toBe(1);

    expect(providerTestPayloads).toHaveLength(1);
    expect(providerTestPayloads[0].provider.ignoreSystemProxy).toBe(true);
    expect(consoleErrors).toEqual([]);
  });
});
