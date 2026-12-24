#!/usr/bin/env node
/**
 * Real-browser acceptance for the standalone sidecar (Chrome + MV3 extension +
 * `python -m app.standalone`, no VS Code involved).
 *
 *   start the standalone sidecar as a real process, on its real port
 *   → read the pairing code it prints
 *   → load the shipped extension in Chromium and type the code into the real
 *     popup, exactly like a learner
 *   → read the study back through the panel's own first request
 *     (`/v1/coach/snapshot?view=bootstrap`) with the credential the extension now holds
 *
 * No page is captured here: that needs the sidecar's controlled fetcher to
 * reach a public address, which `run-browser-capture-e2e.mjs` covers.
 *
 * Exit codes: 0 = green; 1 = failure. Requires `playwright` and its Chromium.
 */

import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

import { chromium } from "playwright";
import { runPersonalContinuityScenario } from "./standalone-personal-continuity-e2e.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "..");
const serverDir = path.join(repoRoot, "server");
const python = path.join(serverDir, ".venv", "bin", "python");
const extensionDir = process.env.TRAINER_BROWSER_E2E_EXTENSION_DIR
  ? path.resolve(process.env.TRAINER_BROWSER_E2E_EXTENSION_DIR)
  : path.join(repoRoot, "browser-extension");

const STUDY_NAME = "Standalone Acceptance";
const checks = [];
function ok(name, detail = "") {
  checks.push({ name, ok: true });
  console.log(`  ok  ${name}${detail ? ` — ${detail}` : ""}`);
}
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
function assert(condition, message) {
  if (!condition) throw new Error(message);
}

async function freePort(preferred) {
  const probe = spawn("node", [
    "-e",
    `const net=require('net');const s=net.createServer();s.once('error',()=>process.exit(1));s.listen(${preferred},'127.0.0.1',()=>s.close(()=>process.exit(0)));`,
  ]);
  const free = await new Promise((resolve) => {
    probe.on("exit", (code) => resolve(code === 0));
    probe.on("error", () => resolve(false));
  });
  return free ? preferred : null;
}

async function main() {
  assert(fs.existsSync(python), `Server venv python is missing: ${python}. Run npm run bootstrap.`);
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "trainer-standalone-e2e-"));
  const profileDir = fs.mkdtempSync(path.join(os.tmpdir(), "trainer-standalone-e2e-profile-"));
  // 8765 is the standalone default, and the first port the extension probes.
  const port = (await freePort(8765)) ?? (await freePort(34891));
  assert(port, "No free port for the standalone sidecar (8765 or 34891).");
  const baseUrl = `http://127.0.0.1:${port}`;

  const env = { ...process.env };
  for (const key of ["HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY", "http_proxy", "https_proxy", "all_proxy"]) {
    delete env[key];
  }
  let sidecarLog = "";
  const sidecar = spawn(python, ["-m", "app.standalone", "--root", root, "--name", STUDY_NAME, "--port", String(port)], {
    cwd: serverDir,
    env,
    stdio: ["ignore", "pipe", "pipe"],
  });
  sidecar.stdout.on("data", (chunk) => {
    sidecarLog += chunk.toString();
  });
  sidecar.stderr.on("data", (chunk) => {
    sidecarLog += chunk.toString();
  });

  let context = null;
  try {
    // The launcher prints the pairing code once it is listening.
    const deadline = Date.now() + 40_000;
    let pairCode = "";
    while (Date.now() < deadline && !pairCode) {
      pairCode = sidecarLog.match(/pairing code (\d{6})/)?.[1] ?? "";
      if (!pairCode) await sleep(200);
    }
    assert(pairCode, `The standalone sidecar printed no pairing code:\n${sidecarLog.slice(-2000)}`);
    ok("standalone-started", baseUrl);
    assert(sidecarLog.includes(`http://127.0.0.1:${port}`), "The sidecar is not on the port it was asked for.");
    assert(sidecarLog.includes(root), "The sidecar did not bind the study folder it was given.");

    context = await chromium.launchPersistentContext(profileDir, {
      headless: true,
      channel: "chromium",
      args: [`--disable-extensions-except=${extensionDir}`, `--load-extension=${extensionDir}`],
    });

    let extensionId = "";
    const popup = await context.newPage();
    try {
      extensionId = cryptoExtensionId(extensionDir);
      await popup.goto(`chrome-extension://${extensionId}/popup/popup.html`, { timeout: 15_000 });
    } catch {
      const [worker] = context.serviceWorkers();
      extensionId = new URL(worker.url()).host;
      await popup.goto(`chrome-extension://${extensionId}/popup/popup.html`);
    }
    ok("extension-loaded", extensionId);

    // Another Trainer (an editor's sidecar) may be running on this machine.
    // Let the popup's first probe settle, then point the extension at the
    // standalone sidecar alone and switch zero-code pairing off, so the code
    // is the only way in — a first-time learner's path.
    const settleBy = Date.now() + 5000;
    while (Date.now() < settleBy) {
      const stored = await popup.evaluate(
        () => new Promise((resolve) => chrome.storage.local.get(["trainerCapture.credential"], resolve)),
      );
      if (stored["trainerCapture.credential"]) break;
      await sleep(200);
    }
    await popup.evaluate(
      (isolatedBaseUrl) =>
        new Promise((resolve) => {
          chrome.storage.local.remove(["trainerCapture.credential", "trainerCapture.workspaceId"], () => {
            chrome.storage.local.set(
              { "trainerCapture.baseUrl": isolatedBaseUrl, "trainerCapture.autoPairDisabled": true },
              resolve,
            );
          });
        }),
      baseUrl,
    );
    await popup.reload();
    await popup.locator("#pair-panel").waitFor({ state: "visible", timeout: 30_000 });
    await popup.fill("#pair-code", pairCode);
    await popup.locator("#pair-submit").click();

    let auth = {};
    const pairBy = Date.now() + 15_000;
    while (Date.now() < pairBy) {
      auth = await popup.evaluate(
        () =>
          new Promise((resolve) =>
            chrome.storage.local.get(["trainerCapture.credential", "trainerCapture.baseUrl"], resolve)),
      );
      if (auth["trainerCapture.credential"]) break;
      await sleep(250);
    }
    assert(auth["trainerCapture.credential"], "The popup did not pair with the printed code.");
    assert(String(auth["trainerCapture.baseUrl"]).includes(`:${port}`), "Paired with an unexpected sidecar.");
    ok("paired-with-printed-code", "typed into the real popup");

    await popup.locator("#capture-panel").waitFor({ state: "visible", timeout: 30_000 });
    const destination = await popup.locator("#capture-destination").innerText();
    assert(destination.includes(STUDY_NAME), `The popup does not name the study: ${destination}`);
    ok("popup-names-the-study", destination.trim());

    const state = await popup.evaluate(
      () => new Promise((resolve) => chrome.runtime.sendMessage({ type: "trainer:state" }, resolve)),
    );
    assert(state?.paired === true, `The extension does not consider itself paired: ${JSON.stringify(state)}`);
    assert(state?.workspaceName === STUDY_NAME, `Unexpected workspace name: ${state?.workspaceName}`);
    ok("extension-state", JSON.stringify({ paired: state.paired, workspaceName: state.workspaceName }));

    // The browser side panel's first request, made from inside the extension
    // with the credential it now holds.
    const bootstrap = await popup.evaluate(
      async ([base, credential]) => {
        const response = await fetch(`${base}/v1/coach/snapshot?view=bootstrap`, {
          headers: { authorization: `Bearer ${credential}` },
        });
        return { status: response.status, body: await response.json().catch(() => null) };
      },
      [baseUrl, auth["trainerCapture.credential"]],
    );
    assert(bootstrap.status === 200, `Bootstrap answered ${bootstrap.status}.`);
    const workspace = bootstrap.body?.memory?.workspace ?? {};
    assert(workspace.workspace_id === fs.realpathSync(root), `Bootstrap is for another folder: ${workspace.workspace_id}`);
    ok("side-panel-bootstrap", JSON.stringify({ session_id: bootstrap.body?.session_id, provider: bootstrap.body?.workspace_provider }));

    // A second run on the same folder is the same study: the launcher resumes
    // it rather than starting over, which is what "open it in VS Code later" relies on.
    const sessions = await popup.evaluate(
      async ([base, credential]) => {
        const response = await fetch(`${base}/v1/coach/sessions`, {
          headers: { authorization: `Bearer ${credential}` },
        });
        return { status: response.status, body: await response.json().catch(() => null) };
      },
      [baseUrl, auth["trainerCapture.credential"]],
    );
    assert(sessions.status === 200, `Sessions answered ${sessions.status}.`);
    const listed = Array.isArray(sessions.body) ? sessions.body : (sessions.body?.sessions ?? []);
    assert(
      listed.some((session) => session.session_id === bootstrap.body?.session_id),
      `The study's session is not listed: ${JSON.stringify(listed).slice(0, 300)}`,
    );
    ok("study-session-listed", `${listed.length} session(s)`);
  } finally {
    await context?.close().catch(() => {});
    if (sidecar.exitCode === null) {
      sidecar.kill("SIGTERM");
      await sleep(1000);
      if (sidecar.exitCode === null) sidecar.kill("SIGKILL");
    }
  }
}

/** Chrome derives an unpacked extension's ID from its real absolute path. */
function cryptoExtensionId(directory) {
  const real = fs.realpathSync(directory);
  const hash = createHash("sha256").update(real).digest("hex").slice(0, 32);
  return hash
    .split("")
    .map((digit) => String.fromCharCode(97 + Number.parseInt(digit, 16)))
    .join("");
}

try {
  await main();
  await runPersonalContinuityScenario({ serverDir, python, freePort, ok });
  console.log(`\nstandalone browser acceptance: ${checks.length} checks passed`);
  process.exit(0);
} catch (error) {
  console.error(`\nstandalone browser acceptance FAILED after ${checks.length} checks: ${error?.message ?? error}`);
  process.exit(1);
}
