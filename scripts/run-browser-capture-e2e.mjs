#!/usr/bin/env node
/**
 * Real browser-capture acceptance (Chrome + MV3 extension + real sidecar).
 *
 * Exercises the shipped extension source, not a stub:
 *   discover sidecar → pair once with a host-issued one-time code
 *   → capture a public page through the background worker → verify the
 *   library through the paired `/v1/browser-bridge/status` → revoke → old credential 401.
 *
 * The first pairing always needs the code (only an origin that already
 * redeemed one may pair without one). The script registers the code on the
 * host boundary with the per-instance token it started the sidecar with, then
 * types it into the popup exactly like a learner would.
 *
 * The capture target is https://example.com/ (a stable public documentation
 * page). The sidecar must be started with TRAINER_ENABLE_NETWORK_FETCH=1; the
 * controlled fetcher pins public addresses and refuses loopback/private hosts.
 *
 * Exit codes: 0 = green; 1 = failure. Requires `playwright` and its Chromium.
 */

import { spawn } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

import { chromium } from "playwright";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const repoRoot = path.resolve(__dirname, "..");
const serverDir = path.join(repoRoot, "server");
const extensionDir = process.env.TRAINER_BROWSER_E2E_EXTENSION_DIR
  ? path.resolve(process.env.TRAINER_BROWSER_E2E_EXTENSION_DIR)
  : path.join(repoRoot, "browser-extension");
const python = path.join(serverDir, ".venv", "bin", "python");
const CAPTURE_URL = "https://example.com/";
const PDF_URL = "https://pdfobject.com/pdf/sample.pdf";
const RETRY_PDF_URL = "https://raw.githubusercontent.com/py-pdf/pypdf/5.0.0/resources/crazyones.pdf";
const MISSING_PDF_URL = "https://pdfobject.com/pdf/does-not-exist.pdf";
const REPO_URL = "https://github.com/octocat/Hello-World";
const DOWNLOAD_DIR = "Trainer Library/Downloads";
const REPO_DIR = "Trainer Library/Repos";
const WORKSPACE_ID = "browser-capture-e2e";
const WORKSPACE_NAME = "Trainer";

const checks = [];
function ok(name, detail = "") {
  checks.push({ name, ok: true, detail });
  console.log(`  ok  ${name}${detail ? ` — ${detail}` : ""}`);
}
function fail(name, detail) {
  checks.push({ name, ok: false, detail });
  console.error(`  ✖  ${name}: ${detail}`);
}
function assert(condition, message) {
  if (!condition) throw new Error(message);
}
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// Host-side calls prove the per-instance token; browser-lane calls (health is
// not one) would otherwise get 401 once the sidecar is started with a token.
let hostToken = "";
function hostFetch(url, init = {}) {
  const headers = { ...(init.headers || {}) };
  if (hostToken) headers["x-trainer-token"] = hostToken;
  return fetch(url, { ...init, headers });
}

/** Chrome derives an unpacked extension's ID from its real absolute path. */
function unpackedExtensionId(directory) {
  const real = fs.realpathSync(directory);
  const hash = crypto.createHash("sha256").update(real).digest("hex").slice(0, 32);
  return hash
    .split("")
    .map((digit) => String.fromCharCode(97 + Number.parseInt(digit, 16)))
    .join("");
}

function offlineEnv(extra = {}) {
  const env = { ...process.env };
  for (const key of [
    "HTTP_PROXY",
    "HTTPS_PROXY",
    "ALL_PROXY",
    "http_proxy",
    "https_proxy",
    "all_proxy",
  ]) {
    delete env[key];
  }
  return { ...env, ...extra };
}

function portFree(port) {
  return new Promise((resolve) => {
    const server = spawn("node", [
      "-e",
      `const net=require('net');const s=net.createServer();s.once('error',()=>process.exit(1));s.listen(${port},'127.0.0.1',()=>s.close(()=>process.exit(0)));`,
    ]);
    server.on("exit", (code) => resolve(code === 0));
    server.on("error", () => resolve(false));
  });
}

async function choosePort() {
  const candidates = [8765];
  for (let port = 34891; port <= 34911; port += 1) candidates.push(port);
  for (const port of candidates) {
    if (await portFree(port)) return port;
  }
  throw new Error("No free Trainer sidecar port (8765 or 34891–34911).");
}

async function waitForHealth(baseUrl, deadlineMs = 30000) {
  const deadline = Date.now() + deadlineMs;
  while (Date.now() < deadline) {
    try {
      const response = await hostFetch(`${baseUrl}/v1/coach/health`);
      if (response.ok) return await response.json();
    } catch {
      // keep polling
    }
    await sleep(250);
  }
  throw new Error(`Sidecar health did not become ready at ${baseUrl}.`);
}

async function startSession(baseUrl, projectDir) {
  const response = await hostFetch(`${baseUrl}/v1/coach/sessions/action`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      op: "start",
      workspace_id: WORKSPACE_ID,
      workspace_name: WORKSPACE_NAME,
      workspace_path: projectDir,
      workspace_trusted: true,
    }),
  });
  if (!response.ok) {
    throw new Error(
      `Session start failed: HTTP ${response.status} ${await response.text()}`,
    );
  }
  return await response.json();
}

function sha256File(filePath) {
  return crypto.createHash("sha256").update(fs.readFileSync(filePath)).digest("hex");
}

async function browserStatus(baseUrl, credential) {
  const response = await fetch(`${baseUrl}/v1/browser-bridge/status`, {
    headers: { authorization: `Bearer ${credential}` },
  });
  return { status: response.status, body: await response.json().catch(() => null) };
}

async function main() {
  if (!fs.existsSync(python)) {
    throw new Error(`Server venv python is missing: ${python}. Run npm run bootstrap.`);
  }
  const fixture = fs.mkdtempSync(path.join(os.tmpdir(), "trainer-browser-e2e-"));
  const profileDir = path.join(fixture, "profile");
  const projectDir = path.join(fixture, "project");
  const libraryDir = path.join(fixture, "library");
  const dataDir = path.join(libraryDir, ".trainer", "runtime");
  fs.mkdirSync(projectDir);
  fs.mkdirSync(dataDir, { recursive: true });
  // The host holds this token; the browser extension never does.
  const instanceToken = crypto.randomBytes(24).toString("base64url");
  hostToken = instanceToken;
  const port = await choosePort();
  const baseUrl = `http://127.0.0.1:${port}`;
  let sidecar = null;
  let context = null;
  let sidecarLog = "";
  const spawnSidecar = () => {
    sidecarLog = "";
    const proc = spawn(
      python,
      ["run_sidecar.py", "--host", "127.0.0.1", "--port", String(port)],
      {
        cwd: serverDir,
        env: offlineEnv({
          TRAINER_DATA_DIR: dataDir,
          TRAINER_ENABLE_NETWORK_FETCH: "1",
          // Host boundary for /v1/browser-bridge/action (op="pair_code"): only the host holds this.
          TRAINER_SIDECAR_TOKEN: instanceToken,
        }),
        stdio: ["ignore", "pipe", "pipe"],
      },
    );
    proc.stdout.on("data", (chunk) => {
      sidecarLog += chunk.toString();
    });
    proc.stderr.on("data", (chunk) => {
      sidecarLog += chunk.toString();
    });
    proc.on("exit", (code) => {
      if (code !== null && code !== 0) {
        console.error(`[sidecar] exited with ${code}\n${sidecarLog.slice(-4000)}`);
      }
    });
    return proc;
  };
  const stopSidecar = async () => {
    if (!sidecar || sidecar.exitCode !== null) return;
    sidecar.kill("SIGTERM");
    await sleep(1000);
    if (sidecar.exitCode === null) sidecar.kill("SIGKILL");
    await sleep(500);
  };

  try {
    sidecar = spawnSidecar();

    await waitForHealth(baseUrl);
    ok("sidecar-health", baseUrl);

    const session = await startSession(baseUrl, projectDir);
    assert(session.contextId === WORKSPACE_ID, `Unexpected session context: ${session.contextId}`);
    ok("workspace-session", projectDir);

    // Isolate this run from any other Trainer window on the machine: the
    // extension ranks auto-pair by host focus, so make this sidecar the most
    // recently focused one before the popup starts discovering.
    const focusResponse = await hostFetch(`${baseUrl}/v1/browser-bridge/action`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ op: "host_focus", workspace_id: session.contextId }),
    });
    assert(focusResponse.ok, `Host focus failed: HTTP ${focusResponse.status}`);
    ok("host-focus", session.contextId);

    const headless = process.env.TRAINER_BROWSER_E2E_HEADLESS === "1";
    context = await chromium.launchPersistentContext(profileDir, {
      headless,
      channel: process.env.TRAINER_BROWSER_E2E_CHANNEL || (headless ? "chromium" : undefined),
      args: [
        `--disable-extensions-except=${extensionDir}`,
        `--load-extension=${extensionDir}`,
      ],
    });

    let extensionId = unpackedExtensionId(extensionDir);
    const popup = await context.newPage();
    try {
      await popup.goto(`chrome-extension://${extensionId}/popup/popup.html`, {
        timeout: 15000,
      });
    } catch {
      let [worker] = context.serviceWorkers();
      if (!worker) {
        worker = await context.waitForEvent("serviceworker", { timeout: 30000 });
      }
      extensionId = new URL(worker.url()).host;
      await popup.goto(`chrome-extension://${extensionId}/popup/popup.html`);
    }
    ok("extension-worker", extensionId);

    // The side panel shares the workbench with VS Code: a draft belongs to
    // the conversation it was typed in, and a new conversation must not
    // inherit it.
    //
    // The probe runs against a PAIRED panel. Only a paired panel owns a
    // conversation identity; an offline panel has no session to scope a draft
    // by, so probing before the pairing proved nothing about the defect.
    const panel = await context.newPage();
    await panel.goto(`chrome-extension://${extensionId}/sidepanel/sidepanel.html`, { timeout: 20000 });
    await panel.locator("#coach-composer").waitFor({ state: "visible", timeout: 30000 });

    /**
     * The panel persists its layout under the workspace-scoped key
     * (`trainer:sidepanel:webviewState:<workspaceId>`); the flat key only
     * holds what was written before a workspace was known.
     */
    const dumpState = (page) => page.evaluate(async () => {
      const stored = chrome && chrome.storage && chrome.storage.local
        ? await chrome.storage.local.get(null)
        : {};
      const workspaceId = String(stored["trainerCapture.workspaceId"] || "").trim();
      const scopedKey = workspaceId
        ? `trainer:sidepanel:webviewState:${workspaceId}`
        : "trainer:sidepanel:webviewState";
      const raw = stored[scopedKey] ?? stored["trainer:sidepanel:webviewState"];
      let layout = {};
      try {
        layout = JSON.parse(typeof raw === "string" ? raw : JSON.stringify(raw || {}));
      } catch (error) {
        layout = {};
      }
      return {
        storageKey: scopedKey,
        composerDraft: layout.composerDraft,
        composerDraftScope: layout.composerDraftScope,
        draftScopeKeys: Object.keys(layout.composerDrafts || {}),
        layoutKeys: Object.keys(layout).sort(),
      };
    });

    /**
     * Every keystroke is persisted now, but the storage write is still async, so
     * the probe waits for the stored copy instead of reading the layout one tick
     * after the keystroke.
     */
    const waitForPersistedDraft = async (page, expected, deadlineMs = 5000) => {
      const deadline = Date.now() + deadlineMs;
      let state = await dumpState(page);
      while (Date.now() < deadline) {
        if (String(state.composerDraft || "").includes(expected)) return state;
        await sleep(150);
        state = await dumpState(page);
      }
      return state;
    };

    const panelConsole = [];
    panel.on("console", (message) => {
      panelConsole.push(`${message.type()}: ${message.text()}`);
    });
    const panelBootstrapIdentity = (page) =>
      page.evaluate(() => ({
        sessionLabel: window.__TRAINER_BOOTSTRAP__?.sessionLabel ?? null,
        contextId: window.__TRAINER_BOOTSTRAP__?.contextId ?? null,
      }));

    const runDraftScopeProbe = async (page) => {
      await page.locator("#coach-composer").waitFor({ state: "visible", timeout: 30000 });
      const bootstrapDeadline = Date.now() + 15000;
      while (Date.now() < bootstrapDeadline) {
        const id = await panelBootstrapIdentity(page);
        if (id.sessionLabel) break;
        await sleep(150);
      }
      await page.locator("#coach-composer").fill("这一轮还没写完的想法");
      const beforeState = await waitForPersistedDraft(page, "这一轮还没写完的想法");
      if (!String(beforeState.composerDraft || "").includes("这一轮还没写完的想法")) {
        throw new Error(
          `the draft was never persisted, so the probe would pass vacuously: ${JSON.stringify(beforeState)}`,
        );
      }
      const beforeIdentity = await panelBootstrapIdentity(page);
      // The toggle's accessible name follows the panel's composer language, which a
      // fresh Chrome profile resolves from `navigator.language`, so an English runner
      // renders "History" instead of the Chinese label. Select the locale-independent
      // test id so the draft-scope probe asserts scoping, not translation.
      const historyButton = page.getByTestId("trainer-history-toggle");
      console.log("[draft-probe] history buttons:", await historyButton.count());
      await historyButton.first().click();
      await page.waitForTimeout(500);
      const newChatButton = page.locator(".composer-history-new");
      const newChatCount = await newChatButton.count();
      console.log("[draft-probe] new-chat buttons:", newChatCount);
      console.log("[draft-probe] bootstrap before:", JSON.stringify(beforeIdentity));
      if (newChatCount === 0) throw new Error("The history drawer offered no new-chat button");
      await newChatButton.first().click();
      await page.waitForTimeout(3000);
      const afterState = await dumpState(page);
      const after = await page.locator("#coach-composer").inputValue();
      const afterIdentity = await panelBootstrapIdentity(page);
      console.log("[draft-probe] bootstrap after :", JSON.stringify(afterIdentity));
      console.log(
        "[draft-probe] panel console:",
        JSON.stringify(panelConsole.slice(-12)),
      );
      console.log("[draft-probe] before:", JSON.stringify(beforeState).slice(0, 1500));
      console.log("[draft-probe] after :", JSON.stringify(afterState).slice(0, 1500));
      return { beforeState, afterState, after, beforeIdentity, afterIdentity };
    };

    // First pairing needs the one-time host code. The popup's zero-code probe
    // is refused for an origin this sidecar has not trusted yet, so it shows
    // the code form; register a code on the host boundary and type it in.
    const pairCode = String(crypto.randomInt(100000, 1000000));
    const registeredCode = await hostFetch(`${baseUrl}/v1/browser-bridge/action`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
      },
      body: JSON.stringify({
        op: "pair_code",
        code: pairCode,
        workspace_id: session.contextId,
        workspace_name: WORKSPACE_NAME,
        expires_in: 300,
      }),
    });
    assert(
      registeredCode.ok,
      `Pair-code registration failed: HTTP ${registeredCode.status}`,
    );
    ok("pair-code-registered");

    // Another Trainer window may already be running on this machine, so the
    // popup's first load can auto-pair it. Let that probe settle first (it
    // writes storage), then pin this run to the isolated sidecar and disable
    // zero-code pairing: the code form is then the only path, exactly like a
    // first-time learner.
    const settleDeadline = Date.now() + 5000;
    while (Date.now() < settleDeadline) {
      const settled = await popup.evaluate(
        () =>
          new Promise((resolve) => {
            chrome.storage.local.get(["trainerCapture.credential"], resolve);
          }),
      );
      if (settled["trainerCapture.credential"]) break;
      await sleep(200);
    }
    await popup.evaluate(
      (isolatedBaseUrl) =>
        new Promise((resolve) => {
          chrome.storage.local.remove(
            ["trainerCapture.credential", "trainerCapture.workspaceId"],
            () => {
              chrome.storage.local.set(
                {
                  "trainerCapture.baseUrl": isolatedBaseUrl,
                  "trainerCapture.autoPairDisabled": true,
                },
                resolve,
              );
            },
          );
        }),
      baseUrl,
    );
    await popup.reload();

    await popup.locator("#pair-panel").waitFor({ state: "visible", timeout: 30000 });
    await popup.fill("#pair-code", pairCode);
    await popup.locator("#pair-submit").click();
    const pairDeadline = Date.now() + 15000;
    let pairedState = {};
    while (Date.now() < pairDeadline) {
      pairedState = await popup.evaluate(
        () =>
          new Promise((resolve) => {
            chrome.storage.local.get(["trainerCapture.credential"], resolve);
          }),
      );
      if (pairedState["trainerCapture.credential"]) break;
      await sleep(250);
    }
    assert(
      pairedState["trainerCapture.credential"],
      "The popup did not pair with the one-time code.",
    );
    await popup.locator("#capture-panel").waitFor({ state: "visible", timeout: 30000 });
    ok("paired-with-code");

    // Now that the extension owns a credential, the side panel can own a
    // conversation. Reload it so it bootstraps against the real sidecar, then
    // probe the draft scope across a new conversation.
    const sessionNewRequests = [];
    panel.on("request", (request) => {
      if (request.url().includes("/v1/coach/sessions/action")) sessionNewRequests.push(request.url());
    });
    const panelBootstrap = panel
      .waitForResponse(
        (response) => response.url().includes("/v1/coach/snapshot") && response.url().includes("view=bootstrap") && response.status() === 200,
        { timeout: 30000 },
      )
      .catch(() => null);
    await panel.reload({ timeout: 20000 });
    await panelBootstrap;
    await panel.locator("#coach-composer").waitFor({ state: "visible", timeout: 30000 });
    try {
      const probe = await runDraftScopeProbe(panel);
      console.log("[draft-probe] session/new requests:", sessionNewRequests.length);
      const beforeScope = String(probe.beforeState.composerDraftScope || "");
      const afterScope = String(probe.afterState.composerDraftScope || "");
      // The scope must carry the conversation identity: a scope without one
      // cannot tell two conversations apart, so a draft would follow.
      const scopeHasSession = beforeScope.split("\u0000").pop().trim().length > 0;
      const scopeChanged = Boolean(beforeScope) && beforeScope !== afterScope;
      if (!scopeHasSession) {
        fail(
          "new-chat-does-not-inherit-draft",
          `the draft scope carries no conversation identity: ${JSON.stringify(beforeScope)}`,
        );
      } else if (!scopeChanged) {
        fail(
          "new-chat-does-not-inherit-draft",
          `a new conversation kept the same draft scope: ${JSON.stringify(afterScope)} ` +
            `(sessionRequests=${sessionNewRequests.length})`,
        );
      } else if (probe.after.trim() !== "") {
        fail(
          "new-chat-does-not-inherit-draft",
          `a new conversation kept the previous draft ${JSON.stringify(probe.after)} ` +
            `(scope=${JSON.stringify(afterScope)})`,
        );
      } else {
        ok(
          "new-chat-does-not-inherit-draft",
          `scope ${JSON.stringify(beforeScope)} → ${JSON.stringify(afterScope)}`,
        );
      }
    } catch (error) {
      fail("new-chat-does-not-inherit-draft", String(error && error.message ? error.message : error));
    }
    // The panel's job here is done. It also self-heals a stale credential, and
    // that recovery races the popup's own queue check further down: close it
    // so the remaining steps measure the popup alone.
    await panel.close();

    // Check the visible controls in both disclosure states, using the popup
    // that just paired with the real sidecar.
    const measurePopup = () => popup.evaluate(() => {
      const visible = (element) => Boolean(element.getClientRects().length);
      const rows = [...document.querySelectorAll(".row--action")].filter(visible);
      const buttons = [...document.querySelectorAll("button")].filter(visible);
      return {
        width: document.body.getBoundingClientRect().width,
        overflow: document.body.scrollWidth > document.body.clientWidth,
        openIconHeight: document.querySelector("#open-trainer .icon").getBoundingClientRect().height,
        openTarget: document.querySelector("#open-trainer").getBoundingClientRect().height,
        actions: rows.map((row) => row.id),
        unlabeled: buttons.filter((button) => !(button.getAttribute("aria-label") || button.textContent.trim())).length,
      };
    });
    const compact = await measurePopup();
    assert(compact.width <= 280 && !compact.overflow, `Unexpected popup geometry: ${JSON.stringify(compact)}`);
    assert(compact.actions.join(",") === "open-trainer,capture-page", `Unexpected default actions: ${compact.actions}`);
    assert(compact.openIconHeight === 16 && compact.openTarget >= 30, "Narrowing the popup must preserve the Open Trainer icon and button heights");
    assert(compact.unlabeled === 0, "The collapsed popup has an unlabeled button");
    const more = popup.locator("#more-toggle");
    await more.focus();
    await more.press("Enter");
    await popup.locator("#panel-action-toggle").waitFor({ state: "visible" });
    const expanded = await measurePopup();
    assert(!expanded.overflow && expanded.unlabeled === 0, "Expanded options are inaccessible");
    assert(await popup.locator("#revoke").isVisible(), "A paired browser must offer revocation in More options");
    await more.press("Escape");
    assert(await more.getAttribute("aria-expanded") === "false" && !await popup.locator("#more-options").isVisible(), "Escape must collapse More options");
    ok("popup-compact", JSON.stringify(compact));

    let auth = {};
    const authDeadline = Date.now() + 15000;
    while (Date.now() < authDeadline) {
      auth = await popup.evaluate(
        () =>
          new Promise((resolve) => {
            chrome.storage.local.get(
              ["trainerCapture.credential", "trainerCapture.baseUrl"],
              resolve,
            );
          }),
      );
      if (auth["trainerCapture.credential"]) break;
      await sleep(250);
    }
    assert(
      auth["trainerCapture.credential"],
      "The extension did not auto-pair.",
    );
    assert(
      String(auth["trainerCapture.baseUrl"]).includes(`:${port}`),
      `Extension paired with an unexpected base URL: ${auth["trainerCapture.baseUrl"]}`,
    );
    let credential = auth["trainerCapture.credential"];
    ok("credential-stored");

    const capture = await popup.evaluate(
      (url) =>
        new Promise((resolve) => {
          chrome.runtime.sendMessage(
            { type: "trainer:capture", url, kind: "web", title: "Example Domain" },
            resolve,
          );
        }),
      CAPTURE_URL,
    );
    if (!capture || (capture.status !== "ok" && capture.status !== "duplicated")) {
      const debug = await popup.evaluate(
        () =>
          new Promise((resolve) => {
            chrome.storage.local.get(
              [
                "trainerCapture.queue",
                "trainerCapture.baseUrl",
              ],
              resolve,
            );
          }),
      );
      console.error("[capture-debug]", JSON.stringify(debug));
    }
    assert(
      capture && (capture.status === "ok" || capture.status === "duplicated"),
      `Capture failed: ${JSON.stringify(capture)}`,
    );
    assert(
      typeof capture.deepLink === "string" &&
        capture.deepLink.startsWith("vscode://local.trainer-extension/library/"),
      `Capture returned an unexpected deepLink: ${JSON.stringify(capture.deepLink)}`,
    );
    ok("capture-indexed", capture.status);

    const status = await browserStatus(baseUrl, credential);
    assert(status.status === 200, `Paired status failed: HTTP ${status.status}`);
    assert(
      Number(status.body?.library_count) >= 1,
      `Library count did not increase: ${JSON.stringify(status.body)}`,
    );
    ok("library-status", `count=${status.body.library_count}`);

    const refreshHostFocus = () =>
      hostFetch(`${baseUrl}/v1/browser-bridge/action`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ op: "host_focus", workspace_id: session.contextId }),
      }).catch(() => undefined);
    const sendCapture = async (payload) => {
      // Every capture re-checks the focused Trainer window. Keep this run's
      // sidecar ahead of any other VS Code window on the machine.
      await refreshHostFocus();
      return popup.evaluate(
        (body) =>
          new Promise((resolve) => {
            chrome.runtime.sendMessage(
              { type: "trainer:capture", ...body },
              resolve,
            );
          }),
        payload,
      );
    };

    const captureLane = async (url, kind, title) => {
      const result = await sendCapture({ url, kind, title });
      assert(
        result && (result.status === "ok" || result.status === "duplicated"),
        `${kind} capture failed: ${JSON.stringify(result)}`,
      );
      return result;
    };
    await captureLane(
      "https://github.com/AI-yyf/trainer",
      "github_repo",
      "AI-yyf/trainer",
    );
    ok("github-readme-captured");
    await captureLane(
      "https://pdfobject.com/pdf/sample.pdf",
      "pdf",
      "Sample PDF",
    );
    ok("pdf-captured");
    const multiStatus = await browserStatus(baseUrl, credential);
    assert(
      Number(multiStatus.body?.library_count) >= 3,
      `Multi-kind captures are missing: ${JSON.stringify(multiStatus.body)}`,
    );
    ok("multi-kind-library-status", `count=${multiStatus.body.library_count}`);

    // Downloaded materials belong to the bound library.
    const pdfDownload = await sendCapture({
      url: PDF_URL,
      kind: "pdf",
      title: "Sample PDF",
      download: true,
      targetDir: DOWNLOAD_DIR,
    });
    assert(
      pdfDownload &&
        (pdfDownload.status === "ok" || pdfDownload.status === "duplicated"),
      `PDF download failed: ${JSON.stringify(pdfDownload)}`,
    );
    assert(
      typeof pdfDownload.savedPath === "string" &&
        pdfDownload.savedPath.startsWith(`${DOWNLOAD_DIR}/`),
      `PDF saved outside the requested folder: ${JSON.stringify(pdfDownload.savedPath)}`,
    );
    const pdfPath = path.join(libraryDir, pdfDownload.savedPath);
    assert(fs.existsSync(pdfPath) && fs.statSync(pdfPath).isFile(), `PDF is missing: ${pdfPath}`);
    assert(
      fs.readFileSync(pdfPath).subarray(0, 4).toString("latin1") === "%PDF",
      "Downloaded PDF does not start with %PDF",
    );
    const pdfHash = sha256File(pdfPath);
    ok("pdf-downloaded", pdfDownload.savedPath);

    const pdfAgain = await sendCapture({
      url: PDF_URL,
      kind: "pdf",
      title: "Sample PDF",
      download: true,
      targetDir: DOWNLOAD_DIR,
    });
    assert(
      pdfAgain &&
        (pdfAgain.status === "ok" ||
          pdfAgain.status === "duplicated" ||
          pdfAgain.status === "duplicate-local"),
      `PDF re-download failed: ${JSON.stringify(pdfAgain)}`,
    );
    assert(
      String(pdfAgain.message || "").includes(pdfDownload.savedPath),
      `PDF re-download did not report the existing path: ${JSON.stringify(pdfAgain.message)}`,
    );
    const pdfFiles = fs
      .readdirSync(path.dirname(pdfPath))
      .filter((name) => name.toLowerCase().endsWith(".pdf"));
    assert(pdfFiles.length === 1, `PDF overwrite created duplicates: ${pdfFiles.join(", ")}`);
    assert(sha256File(pdfPath) === pdfHash, "PDF re-download overwrote existing bytes");
    ok("pdf-not-overwritten", `${pdfFiles[0]}`);

    const repo = await sendCapture({
      url: REPO_URL,
      kind: "github_repo",
      title: "octocat/Hello-World",
      download: true,
      targetDir: REPO_DIR,
    });
    assert(
      repo && (repo.status === "ok" || repo.status === "duplicated"),
      `GitHub repo download failed: ${JSON.stringify(repo)}`,
    );
    assert(
      typeof repo.savedPath === "string" && repo.savedPath.startsWith(`${REPO_DIR}/`),
      `Repo saved outside the requested folder: ${JSON.stringify(repo.savedPath)}`,
    );
    const repoPath = path.join(libraryDir, repo.savedPath);
    assert(fs.existsSync(repoPath) && fs.statSync(repoPath).isDirectory(), "Repo folder is missing");
    const readme = fs.readdirSync(repoPath).find((name) => /^readme/i.test(name));
    assert(Boolean(readme), `Repo folder has no README: ${fs.readdirSync(repoPath).join(", ")}`);
    ok("github-repo-downloaded", repo.savedPath);

    const repoAgain = await sendCapture({
      url: REPO_URL,
      kind: "github_repo",
      title: "octocat/Hello-World",
      download: true,
      targetDir: REPO_DIR,
    });
    assert(
      repoAgain &&
        (repoAgain.status === "duplicated" ||
          repoAgain.status === "duplicate-local" ||
          repoAgain.status === "ok"),
      `Repo re-download failed: ${JSON.stringify(repoAgain)}`,
    );
    assert(
      String(repoAgain.message || "").includes(repo.savedPath),
      `Repo re-download did not report the existing folder: ${JSON.stringify(repoAgain.message)}`,
    );
    assert(fs.existsSync(path.join(repoPath, readme)), "Repo re-download damaged the first folder");
    ok("github-repo-not-overwritten", repo.savedPath);
    assert(!fs.existsSync(path.join(projectDir, "Trainer Library")), "Download wrote into the learner project");

    const missing = await sendCapture({
      url: MISSING_PDF_URL,
      kind: "pdf",
      title: "Missing PDF",
      download: true,
      targetDir: DOWNLOAD_DIR,
    });
    assert(
      missing && missing.status === "failed",
      `404 download was not a non-retryable failure: ${JSON.stringify(missing)}`,
    );
    assert(
      !fs.existsSync(path.join(libraryDir, DOWNLOAD_DIR, "Missing PDF.pdf")),
      "404 download left a file behind",
    );
    ok("download-404-not-retried");

    const traversal = await fetch(`${baseUrl}/v1/library/resources/action`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${credential}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({
        op: "capture",
        url: `${PDF_URL}?trav=1`,
        kind: "pdf",
        title: "Traversal",
        download: true,
        target_dir: "../outside",
      }),
    });
    assert(traversal.status === 422, `Traversal target_dir was not refused: HTTP ${traversal.status}`);
    assert(
      !fs.existsSync(path.join(fixture, "outside")),
      "Traversal wrote outside the workspace",
    );
    ok("download-path-traversal-refused");

    // Offline queue: with the sidecar down the extension must persist the
    // capture, and a later flush must deliver it to the same library.
    await stopSidecar();
    ok("sidecar-stopped-for-offline");
    const queued = await popup.evaluate(
      (url) =>
        new Promise((resolve) => {
          chrome.runtime.sendMessage(
            { type: "trainer:capture", url, kind: "web", title: "Example Domain Offline" },
            resolve,
          );
        }),
      `${CAPTURE_URL}?offline=1`,
    );
    assert(
      queued && queued.status === "queued",
      `Offline capture was not queued: ${JSON.stringify(queued)}`,
    );
    const queuedPdf = await sendCapture({
      url: RETRY_PDF_URL,
      kind: "pdf",
      title: "Retry PDF",
      download: true,
      targetDir: DOWNLOAD_DIR,
    });
    assert(
      queuedPdf && queuedPdf.status === "queued",
      `Offline PDF download was not queued: ${JSON.stringify(queuedPdf)}`,
    );
    ok("offline-queued", "web + pdf download");

    sidecar = spawnSidecar();
    await waitForHealth(baseUrl);
    // A restarted sidecar must re-register the host workspace before a queued
    // download can resolve its target folder.
    await startSession(baseUrl, projectDir);
    // The retry PDF is an external host; a transient upstream timeout is a
    // retryable queue outcome, so give the flush a bounded second chance.
    let flush = null;
    for (let attempt = 0; attempt < 3; attempt += 1) {
      flush = await popup.evaluate(
        () =>
          new Promise((resolve) => {
            chrome.runtime.sendMessage({ type: "trainer:flush-queue" }, resolve);
          }),
      );
      if (flush && Number(flush.remaining) === 0) break;
      await sleep(3000);
    }
    assert(
      flush && flush.ok === true && Number(flush.remaining) === 0,
      `Offline flush did not drain the queue: ${JSON.stringify(flush)}`,
    );
    ok("offline-flushed", `remaining=${flush.remaining}`);
    const retryPdfPath = path.join(libraryDir, DOWNLOAD_DIR, "Retry PDF.pdf");
    assert(
      fs.existsSync(retryPdfPath) && fs.statSync(retryPdfPath).isFile(),
      `Queued PDF download did not land: ${retryPdfPath}`,
    );
    ok("offline-pdf-retried", "Retry PDF.pdf");
    const flushedStatus = await browserStatus(baseUrl, credential);
    assert(
      flushedStatus.status === 200 && Number(flushedStatus.body?.library_count) >= 5,
      `Flushed capture is missing from the library: ${JSON.stringify(flushedStatus.body)}`,
    );
    ok("offline-library-status", `count=${flushedStatus.body.library_count}`);

    // Stale credential self-healing: a sidecar reset invalidates the stored
    // token. The capture must queue (not fail), the next flush must auto-pair
    // again, and the queued item must still land in the same workspace.
    await popup.evaluate(
      () =>
        new Promise((resolve) => {
          chrome.storage.local.set({ "trainerCapture.credential": "trcb_stale_token" }, resolve);
        }),
    );
    const staleCapture = await sendCapture({
      url: `${CAPTURE_URL}?stale=1`,
      kind: "web",
      title: "Stale credential capture",
    });
    assert(
      staleCapture && staleCapture.status === "queued",
      `A stale credential must queue the capture: ${JSON.stringify(staleCapture)}`,
    );
    ok("stale-credential-queued");
    let staleFlush = null;
    for (let attempt = 0; attempt < 3; attempt += 1) {
      staleFlush = await popup.evaluate(
        () =>
          new Promise((resolve) => {
            chrome.runtime.sendMessage({ type: "trainer:flush-queue" }, resolve);
          }),
      );
      if (staleFlush && Number(staleFlush.remaining) === 0) break;
      await sleep(3000);
    }
    assert(
      staleFlush && staleFlush.ok === true && Number(staleFlush.remaining) === 0,
      `Stale-credential flush did not recover: ${JSON.stringify(staleFlush)}`,
    );
    const recoveredAuth = await popup.evaluate(
      () =>
        new Promise((resolve) => {
          chrome.storage.local.get(["trainerCapture.credential"], resolve);
        }),
    );
    assert(
      recoveredAuth["trainerCapture.credential"] &&
        recoveredAuth["trainerCapture.credential"] !== "trcb_stale_token",
      "The extension did not auto-pair again after the stale credential.",
    );
    // Revoke now targets the credential the extension actually holds.
    credential = recoveredAuth["trainerCapture.credential"];
    ok("stale-credential-recovered");

    // Head-of-line recovery: a permanently failing DNS item must yield its
    // turn so the next queued capture still lands in the library.
    const beforeHeadBypass = await browserStatus(baseUrl, credential);
    const liveHeadUrl = `${CAPTURE_URL}?head-bypass=1`;
    const seeded = await popup.evaluate(
      ({ liveUrl, workspaceId }) =>
        new Promise((resolve) => {
          const Trainer = self.TrainerCapture;
          const dead = Trainer.createQueueItem({
            url: "https://trainer-dead.invalid/never",
            kind: "web",
            title: "Dead head item",
            clientCaptureId: "head-dead",
            workspaceId,
          });
          const live = Trainer.createQueueItem({
            url: liveUrl,
            kind: "web",
            title: "Head bypass capture",
            clientCaptureId: "head-live",
            workspaceId,
          });
          chrome.storage.local.set({ "trainerCapture.queue": [dead, live] }, () => resolve(true));
        }),
      { liveUrl: liveHeadUrl, workspaceId: session.contextId },
    );
    assert(seeded === true, "Could not seed the head-of-line queue.");
    let headFlush = null;
    for (let attempt = 0; attempt < 3; attempt += 1) {
      headFlush = await popup.evaluate(
        () =>
          new Promise((resolve) => {
            chrome.runtime.sendMessage({ type: "trainer:flush-queue" }, resolve);
          }),
      );
      if (headFlush && Number(headFlush.flushed) >= 1) break;
      await sleep(2000);
    }
    assert(
      headFlush && headFlush.ok === true && Number(headFlush.flushed) >= 1,
      `The dead head item blocked later work: ${JSON.stringify(headFlush)}`,
    );
    const afterHeadBypass = await browserStatus(baseUrl, credential);
    assert(
      Number(afterHeadBypass.body?.library_count) >
        Number(beforeHeadBypass.body?.library_count),
      "The live item behind the dead head item did not reach the library.",
    );
    const remainingQueue = await popup.evaluate(
      () =>
        new Promise((resolve) => {
          chrome.storage.local.get(["trainerCapture.queue"], resolve);
        }),
    );
    const remainingIds = (remainingQueue["trainerCapture.queue"] || []).map(
      (item) => item.clientCaptureId,
    );
    assert(
      remainingIds.includes("head-dead") && !remainingIds.includes("head-live"),
      `Head-of-line rotation lost the wrong item: ${JSON.stringify(remainingIds)}`,
    );
    ok("head-of-line-yields", "dead item retained, live item delivered");

    const revoke = await popup.evaluate(
      () =>
        new Promise((resolve) => {
          chrome.runtime.sendMessage({ type: "trainer:revoke" }, resolve);
        }),
    );
    assert(revoke && revoke.ok !== false, `Revoke failed: ${JSON.stringify(revoke)}`);

    const revokedStatus = await browserStatus(baseUrl, credential);
    assert(revokedStatus.status === 401, `Revoked credential still works: HTTP ${revokedStatus.status}`);
    ok("revoked-credential-rejected");
  } catch (error) {
    console.error("[sidecar-log-on-error]", sidecarLog.slice(-12000));
    throw error;
  } finally {
    if (checks.some((check) => !check.ok)) {
      console.error("[sidecar-log]", sidecarLog.slice(-6000));
    }
    if (context) {
      await context.close().catch(() => {});
    }
    if (sidecar && sidecar.exitCode === null) {
      sidecar.kill("SIGTERM");
      await sleep(1000);
      if (sidecar.exitCode === null) sidecar.kill("SIGKILL");
    }
    fs.rmSync(fixture, { recursive: true, force: true });
  }

  const failed = checks.filter((check) => !check.ok);
  const report = {
    ok: failed.length === 0,
    browser: process.env.TRAINER_BROWSER_E2E_CHANNEL || "playwright-chromium",
    extensionDir,
    target: CAPTURE_URL,
    checks,
    generatedAt: new Date().toISOString(),
  };
  const reportPath = String(process.env.TRAINER_BROWSER_E2E_REPORT || "").trim();
  if (reportPath) {
    fs.writeFileSync(path.resolve(reportPath), `${JSON.stringify(report, null, 1)}\n`, "utf8");
  }
  console.log(
    `\n[${failed.length === 0 ? "PASS" : "FAIL"}] ${checks.length - failed.length}/${checks.length} browser-capture checks`,
  );
  if (failed.length > 0) {
    for (const check of failed) console.error(`  - ${check.name}: ${check.detail}`);
    process.exitCode = 1;
  }
}

main().catch((error) => {
  console.error(`[browser-capture-e2e] ${error instanceof Error ? error.stack : String(error)}`);
  process.exitCode = 1;
});
