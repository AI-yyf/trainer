/**
 * Scenario E acceptance helper: default personal standalone mode (NO `--root`)
 * continuity with a VS Code-bound `<LibraryRoot>`, isolated inside a throwaway
 * `TRAINER_HOME_DIR` so `~/.trainer` is never touched.
 */
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
function assert(condition, message) {
  if (!condition) throw new Error(message);
}

async function spawnStandalonePersonal({ serverDir, python, port, homeDir }) {
  const seedPath = path.join(homeDir, "browser-capture", "browser-home.json");
  fs.rmSync(seedPath, { force: true });
  const env = { ...process.env, TRAINER_HOME_DIR: homeDir };
  for (const key of ["HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY", "http_proxy", "https_proxy", "all_proxy", "TRAINER_DATA_DIR"]) {
    delete env[key];
  }
  let log = "";
  // Intentionally omit `--root` to exercise the real default personal launch path.
  const proc = spawn(python, ["-m", "app.standalone", "--port", String(port)], {
    cwd: serverDir,
    env,
    stdio: ["ignore", "pipe", "pipe"],
  });
  proc.stdout.on("data", (chunk) => {
    log += chunk.toString();
  });
  proc.stderr.on("data", (chunk) => {
    log += chunk.toString();
  });
  const baseUrl = `http://127.0.0.1:${port}`;
  const waitForSeedAndHealth = async () => {
    const deadline = Date.now() + 45_000;
    while (Date.now() < deadline) {
      if (proc.exitCode !== null) break;
      if (fs.existsSync(seedPath)) {
        try {
          const seed = JSON.parse(fs.readFileSync(seedPath, "utf8"));
          if (seed?.code && seed?.baseUrl === baseUrl) {
            const health = await fetch(`${baseUrl}/v1/browser-bridge/status`);
            if (health.status === 200) return seed;
          }
        } catch {
          // Wait until sidecar finishes publishing the seed and listening.
        }
      }
      await sleep(200);
    }
    throw new Error(`Personal standalone sidecar did not publish browser-home.json on ${baseUrl}:\n${log.slice(-2000)}`);
  };
  const stop = async () => {
    if (proc.exitCode !== null) return;
    proc.kill("SIGTERM");
    await sleep(800);
    if (proc.exitCode === null) proc.kill("SIGKILL");
  };
  return { proc, getLog: () => log, waitForSeedAndHealth, stop };
}

async function pairWithSeed(baseUrl, seedCode) {
  const res = await fetch(`${baseUrl}/v1/browser-bridge/pair`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ op: "pair", code: seedCode }),
  });
  const body = await res.json().catch(() => null);
  const credential = body?.credential || body?.token || "";
  assert(res.status === 200 && credential, `Personal pairing failed (${res.status}): ${JSON.stringify(body)}`);
  return credential;
}

export async function runPersonalContinuityScenario({ serverDir, python, freePort, ok }) {
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), "trainer-scenario-e-"));
  const homeDir = path.join(tempRoot, "home");
  const vscodeLibrary = path.join(tempRoot, "vscode-library");
  fs.mkdirSync(homeDir, { recursive: true });
  fs.mkdirSync(vscodeLibrary, { recursive: true });
  let handle = null;
  try {
    const port1 = (await freePort(34901)) ?? (await freePort(34905));
    assert(port1, "No free port for personal standalone continuity run 1.");
    const base1 = `http://127.0.0.1:${port1}`;

    // 1. First launch: NO `--root`, unbound `TRAINER_HOME_DIR`.
    handle = await spawnStandalonePersonal({ serverDir, python, port: port1, homeDir });
    const seed1 = await handle.waitForSeedAndHealth();
    const token1 = await pairWithSeed(base1, seed1.code);

    const boot1Res = await fetch(`${base1}/v1/coach/snapshot?view=bootstrap`, {
      headers: { authorization: `Bearer ${token1}` },
    });
    assert(boot1Res.status === 200, `Personal bootstrap 1 returned ${boot1Res.status}`);
    const boot1 = await boot1Res.json();
    assert(boot1?.memory?.workspace?.workspace_id === "trainer-browser-personal", "Expected personal workspace id");
    assert(boot1?.workspace_trusted !== true, "Personal browser mode must not grant workspace trust");
    const sessionId1 = boot1.session_id;
    const learnerId1 = boot1?.memory?.user_profile?.learner_id || boot1?.memory?.identity?.learner_id || "";

    // Record an explicit global preference in default personal browser mode.
    const memCreate = await fetch(`${base1}/v1/learning/user/action`, {
      method: "POST",
      headers: { authorization: `Bearer ${token1}`, "content-type": "application/json" },
      body: JSON.stringify({
        op: "memory_create",
        kind: "preference",
        scope: "global",
        title: "Scenario E Derivation First",
        content: "Always derive first principles before showing code snippets.",
        provenance: "explicit_user",
        confidence: 0.95,
      }),
    });
    assert(memCreate.status === 200, `Personal memory create returned ${memCreate.status}`);
    const memCreated = await memCreate.json();
    assert(memCreated?.item?.id, `Missing created memory id: ${JSON.stringify(memCreated)}`);
    await handle.stop();
    handle = null;
    ok("scenario-e-personal-no-root-launch", base1);

    // 2. Simulate VS Code binding an authoritative `<LibraryRoot>` via library-root.json
    // and restarting standalone personal mode WITHOUT `--root` (auto-merge legacy browser/study).
    fs.writeFileSync(
      path.join(homeDir, "library-root.json"),
      JSON.stringify({
        schemaVersion: 1,
        libraryRootPath: vscodeLibrary,
        updatedAt: new Date().toISOString(),
        updatedBy: "vscode",
      }),
      "utf8",
    );

    const port2 = (await freePort(34902)) ?? (await freePort(34906));
    assert(port2, "No free port for personal standalone continuity run 2.");
    const base2 = `http://127.0.0.1:${port2}`;
    handle = await spawnStandalonePersonal({ serverDir, python, port: port2, homeDir });
    const seed2 = await handle.waitForSeedAndHealth();
    const token2 = await pairWithSeed(base2, seed2.code);

    const boot2Res = await fetch(`${base2}/v1/coach/snapshot?view=bootstrap`, {
      headers: { authorization: `Bearer ${token2}` },
    });
    assert(boot2Res.status === 200, `Personal bootstrap 2 returned ${boot2Res.status}`);
    const boot2 = await boot2Res.json();
    assert(boot2?.workspace_trusted !== true, "Bound personal mode must keep workspace_trusted=false");
    const learnerId2 = boot2?.memory?.user_profile?.learner_id || boot2?.memory?.identity?.learner_id || "";
    if (learnerId1) {
      assert(learnerId2 === learnerId1, `Learner identity drifted: ${learnerId1} vs ${learnerId2}`);
    }

    const memListRes = await fetch(`${base2}/v1/learning/user?section=memory`, {
      headers: { authorization: `Bearer ${token2}` },
    });
    assert(memListRes.status === 200, `Memory list after merge returned ${memListRes.status}`);
    const memList = await memListRes.json();
    assert(
      (memList?.items ?? []).some((item) => item.title === "Scenario E Derivation First"),
      "Explicit preference from default browser/study was not merged into VS Code LibraryRoot",
    );

    const sessionsRes = await fetch(`${base2}/v1/coach/sessions`, {
      headers: { authorization: `Bearer ${token2}` },
    });
    const sessionsBody = await sessionsRes.json();
    const listed = Array.isArray(sessionsBody) ? sessionsBody : (sessionsBody?.sessions ?? []);
    assert(
      listed.some((s) => s.session_id === sessionId1),
      `Session ${sessionId1} did not survive default->bound migration`,
    );
    assert(
      fs.existsSync(path.join(vscodeLibrary, ".trainer", "runtime", "trainer.sqlite3")),
      "Bound LibraryRoot runtime SQLite DB was not created",
    );
    await handle.stop();
    handle = null;
    ok("scenario-e-bound-automerge-and-restart", path.basename(vscodeLibrary));

    // 3. Re-check idempotency after full restart (no duplicate memory entries).
    const port3 = (await freePort(34903)) ?? (await freePort(34907));
    const base3 = `http://127.0.0.1:${port3}`;
    handle = await spawnStandalonePersonal({ serverDir, python, port: port3, homeDir });
    const seed3 = await handle.waitForSeedAndHealth();
    const token3 = await pairWithSeed(base3, seed3.code);
    const memList3 = await (await fetch(`${base3}/v1/learning/user?section=memory`, {
      headers: { authorization: `Bearer ${token3}` },
    })).json();
    const dupCount = (memList3?.items ?? []).filter((i) => i.title === "Scenario E Derivation First").length;
    assert(dupCount === 1, `Expected exactly 1 merged preference after restart, got ${dupCount}`);
    await handle.stop();
    handle = null;
    ok("scenario-e-idempotent-restart", `preference_count=${dupCount}`);

    // 4. Verify fail-closed 503 when bound `<LibraryRoot>` is unavailable (no blank DB created).
    const missingRoot = path.join(tempRoot, "missing-drive-root");
    fs.writeFileSync(
      path.join(homeDir, "library-root.json"),
      JSON.stringify({ schemaVersion: 1, libraryRootPath: missingRoot, updatedAt: new Date().toISOString(), updatedBy: "vscode" }),
      "utf8",
    );
    const port4 = (await freePort(34904)) ?? (await freePort(34908));
    const base4 = `http://127.0.0.1:${port4}`;
    handle = await spawnStandalonePersonal({ serverDir, python, port: port4, homeDir });
    const deadline = Date.now() + 30_000;
    let healthStatus = 0;
    let healthBody = null;
    while (Date.now() < deadline) {
      try {
        const res = await fetch(`${base4}/v1/coach/health`);
        healthStatus = res.status;
        healthBody = await res.json().catch(() => null);
        if (healthStatus === 503) break;
      } catch {
        // Wait for uvicorn bind.
      }
      await sleep(250);
    }
    assert(healthStatus === 503 && healthBody?.code === "library_root_unavailable",
      `Expected 503 library_root_unavailable, got ${healthStatus} ${JSON.stringify(healthBody)}`);
    assert(!fs.existsSync(missingRoot), "Unavailable bound root must never be auto-created as a blank DB");
    await handle.stop();
    handle = null;
    ok("scenario-e-unavailable-root-fail-closed-503", healthBody.code);
  } finally {
    await handle?.stop().catch(() => {});
    fs.rmSync(tempRoot, { recursive: true, force: true });
  }
}
