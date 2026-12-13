#!/usr/bin/env node
// Remote-SSH E2E (§十) — Layer 1: transport + verification journey over a
// real localhost sshd.
//
// Provisions an ephemeral sshd on 127.0.0.1 with keypair auth, then walks the
// operations Trainer's remote story depends on: exec, remote file read,
// remote search, remote artifact hashing, a verification run that records
// pass/fail only when the process completes, an interrupted run whose outcome
// stays unknown, and a reconnect after the connection drops.
//
// Exit codes: 0 = green (or explicit SKIP on platforms without sshd), 1 =
// failure. Designed for the Linux CI Server job; locally it skips cleanly.
import { execFileSync, spawnSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import Module from "node:module";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "..");

const PORT = Number(process.env.TRAINER_REMOTE_SSH_PORT || 2222);
const login = os.userInfo().username;
const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), "trainer-remote-ssh-e2e-"));
const sshDir = path.join(tempRoot, "ssh");
const workspaceDir = path.join(tempRoot, "workspace");
fs.mkdirSync(sshDir, { recursive: true });
fs.mkdirSync(workspaceDir, { recursive: true });

const pidFile = path.join(sshDir, "sshd.pid");
const failures = [];
const completed = [];

function step(name, fn) {
  try {
    const value = fn();
    completed.push(name);
    console.log(`  ok  ${name}`);
    return value;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    failures.push(`${name}: ${message}`);
    console.error(`  ✖  ${name}: ${message}`);
    return undefined;
  }
}

function platformSupportsSshd() {
  return process.platform === "linux" && fs.existsSync("/usr/sbin/sshd");
}

function runSsh(arguments_, options = {}) {
  return execFileSync(
    "ssh",
    [
      "-p",
      String(PORT),
      "-i",
      path.join(sshDir, "client_key"),
      "-o",
      "StrictHostKeyChecking=no",
      "-o",
      "UserKnownHostsFile=" + path.join(sshDir, "known_hosts"),
      "-o",
      "BatchMode=yes",
      "-o",
      "ConnectTimeout=5",
      `${login}@127.0.0.1`,
      ...arguments_,
    ],
    { encoding: "utf8", ...options },
  );
}

function sshExitCode(arguments_, options = {}) {
  try {
    runSsh(arguments_, options);
    return 0;
  } catch (error) {
    return error.status ?? -1;
  }
}

function waitForPort(port, timeoutMs = 10_000) {
  const deadline = Date.now() + timeoutMs;
  return new Promise((resolve, reject) => {
    const attempt = () => {
      const socket = net.connect(port, "127.0.0.1");
      socket.once("connect", () => {
        socket.destroy();
        resolve();
      });
      socket.once("error", () => {
        socket.destroy();
        if (Date.now() > deadline) {
          reject(new Error(`sshd never opened port ${port}`));
        } else {
          setTimeout(attempt, 200);
        }
      });
    };
    attempt();
  });
}

async function runCompiledCompanionLayer0() {
  console.log("== Trainer remote-ssh E2E (Layer 0: compiled remote-extension + RemoteWorkspaceGateway) ==");
  const companionEntry = path.join(repoRoot, "remote-extension", "dist", "remote-extension", "src", "extension.js");
  const gatewayEntry = path.join(repoRoot, "extension", "dist", "extension", "src", "workspace", "remoteWorkspaceGateway.js");
  if (!fs.existsSync(companionEntry) || !fs.existsSync(gatewayEntry)) {
    throw new Error("Compiled remote-extension or extension dist artifacts missing; run `npm run build` first.");
  }

  const expectedVersion = JSON.parse(fs.readFileSync(path.join(repoRoot, "extension", "package.json"), "utf8")).version;
  const layer0Dir = path.join(tempRoot, "companion-workspace");
  fs.mkdirSync(layer0Dir, { recursive: true });
  const encodedFile = path.join(layer0Dir, "notes#1%demo.js");
  fs.writeFileSync(encodedFile, "export const answer = 42;\n", "utf8");

  const makeUri = (fsPath) => {
    const normalized = fsPath.replace(/\\/g, "/");
    const encodedPath = normalized.split("/").map((seg) => encodeURIComponent(seg)).join("/");
    return {
      scheme: "file",
      authority: "",
      path: normalized,
      fsPath,
      query: "",
      fragment: "",
      toString: (skipEncoding = false) => (skipEncoding ? `file://${normalized}` : `file://${encodedPath}`),
    };
  };
  const parseUri = (raw) => {
    const text = String(raw || "");
    if (text.startsWith("file://")) {
      const body = text.slice("file://".length);
      try {
        return makeUri(decodeURIComponent(body));
      } catch {
        return makeUri(body);
      }
    }
    return makeUri(text);
  };

  const registeredCommands = new Map();
  const vscodeMock = {
    env: { remoteName: "ssh-remote" },
    FileType: { Unknown: 0, File: 1, Directory: 2, SymbolicLink: 64 },
    Uri: {
      file: (p) => makeUri(p),
      parse: (raw) => parseUri(raw),
      joinPath: (base, ...segs) => makeUri(path.join(base.fsPath, ...segs)),
    },
    commands: {
      registerCommand: (id, handler) => {
        registeredCommands.set(id, handler);
        return { dispose: () => registeredCommands.delete(id) };
      },
      executeCommand: async (id, ...args) => {
        const fn = registeredCommands.get(id);
        if (!fn) throw new Error(`Command not registered: ${id}`);
        return fn(...args);
      },
    },
    workspace: {
      isTrusted: true,
      workspaceFolders: [{ uri: makeUri(layer0Dir), name: "companion-workspace", index: 0 }],
      fs: {
        stat: async (u) => {
          const st = await fs.promises.stat(u.fsPath);
          return { type: st.isDirectory() ? 2 : 1, size: st.size, ctime: st.ctimeMs, mtime: st.mtimeMs };
        },
        readFile: async (u) => new Uint8Array(await fs.promises.readFile(u.fsPath)),
        readDirectory: async (u) => {
          const entries = await fs.promises.readdir(u.fsPath, { withFileTypes: true });
          return entries.map((e) => [e.name, e.isDirectory() ? 2 : 1]);
        },
      },
      findFiles: async () => [makeUri(encodedFile)],
    },
    languages: { getDiagnostics: () => [] },
    window: { activeTextEditor: undefined },
  };

  const req = Module.createRequire(import.meta.url);
  const origLoad = Module._load;
  Module._load = function patchedLoad(request, parent, isMain) {
    if (request === "vscode") return vscodeMock;
    return origLoad.call(this, request, parent, isMain);
  };
  let companionMod;
  let gatewayMod;
  try {
    delete req.cache[req.resolve(companionEntry)];
    delete req.cache[req.resolve(gatewayEntry)];
    companionMod = req(companionEntry);
    gatewayMod = req(gatewayEntry);
  } finally {
    Module._load = origLoad;
  }

  const subscriptions = [];
  companionMod.activate({ subscriptions });
  const gateway = new gatewayMod.RemoteWorkspaceGateway("ssh-remote");

  try {
    await stepAsync("Layer 0: RemoteWorkspaceGateway negotiates companion capabilities & synced version", async () => {
      const caps = await gateway.capabilities();
      if (!caps.companionAvailable || caps.protocolVersion !== 2 || !caps.verify) {
        throw new Error(`Unexpected capabilities: ${JSON.stringify(caps)}`);
      }
      if (caps.companionVersion !== expectedVersion) {
        throw new Error(`Expected companionVersion=${expectedVersion}, got ${caps.companionVersion}`);
      }
    });

    await stepAsync("Layer 0: encoded #/% URI read & sha256 hash round-trip via companion", async () => {
      const targetUri = makeUri(encodedFile);
      const text = await gateway.readText(targetUri);
      if (!text.includes("answer = 42")) {
        throw new Error(`Unexpected file content: ${text}`);
      }
      const digest = await gateway.hashArtifact(targetUri);
      const expectedHash = crypto.createHash("sha256").update("export const answer = 42;\n").digest("hex");
      if (digest !== expectedHash) {
        throw new Error(`Hash mismatch: ${digest} !== ${expectedHash}`);
      }
    });

    await stepAsync("Layer 0: allowlisted read-only JS verification runs through companion", async () => {
      const result = await gateway.runVerification({
        executable: "node",
        args: ["--check", encodedFile],
        cwd: makeUri(layer0Dir).toString(),
        timeout_ms: 15_000,
      });
      if (result.state !== "completed" || result.result !== "passed" || result.exit_code !== 0) {
        throw new Error(`Expected passed node --check, got ${JSON.stringify(result)}`);
      }
    });

    await stepAsync("Layer 0: non-allowlisted build runner (cargo build) is rejected by companion", async () => {
      const response = await registeredCommands.get("trainer.remote.request")({
        op: "verify_start",
        spec: { executable: "cargo", args: ["build"], cwd: makeUri(layer0Dir).toString() },
      });
      if (response.ok) {
        throw new Error("Expected cargo build to be denied by companion allowlist.");
      }
    });
  } finally {
    companionMod.deactivate();
    for (const sub of subscriptions) sub.dispose?.();
  }
}

async function stepAsync(name, fn) {
  try {
    const value = await fn();
    completed.push(name);
    console.log(`  ok  ${name}`);
    return value;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    failures.push(`${name}: ${message}`);
    console.error(`  ✖  ${name}: ${message}`);
    return undefined;
  }
}

async function main() {
  await runCompiledCompanionLayer0();

  console.log("== Trainer remote-ssh E2E (§十 layer 1) ==");
  if (!platformSupportsSshd()) {
    console.log("SKIP (Layer 1): sshd is unavailable on this platform (expected outside Linux CI).");
    reportAndCleanup();
    return;
  }

  // 1. Provision an ephemeral keypair + sshd bound to loopback only.
  step("provision keypair", () => {
    execFileSync("ssh-keygen", [
      "-t",
      "ed25519",
      "-N",
      "",
      "-f",
      path.join(sshDir, "client_key"),
      "-q",
    ]);
  });

  step("start localhost sshd", () => {
    // The test owns its host key, client key and authorization file. Run as
    // the current user so a real development host needs no account changes.
    const hostKey = path.join(sshDir, "host_key");
    execFileSync("ssh-keygen", ["-t", "ed25519", "-N", "", "-f", hostKey, "-q"]);
    const sshdConfig = [
      "Port " + PORT,
      "ListenAddress 127.0.0.1",
      "PasswordAuthentication no",
      "PubkeyAuthentication yes",
      "PermitRootLogin prohibit-password",
      "KbdInteractiveAuthentication no",
      "StrictModes no",
      "AllowUsers " + login,
      "HostKey " + hostKey,
      "UsePAM no",
      `PidFile ${pidFile}`,
      `AuthorizedKeysFile ${path.join(sshDir, "client_key.pub")}`,
      "Subsystem sftp internal-sftp",
    ].join("\n");
    const configPath = path.join(sshDir, "sshd_config");
    fs.writeFileSync(configPath, sshdConfig);
    execFileSync("/usr/sbin/sshd", [ "-f", configPath, "-E", path.join(sshDir, "sshd.log")]);
  });

  try {
    await waitForPort(PORT);
  } catch (error) {
    failures.push(String(error.message ?? error));
    reportAndCleanup();
    return;
  }

  // 2. Seed a remote workspace through the newly established trust.
  step("ssh exec reaches the remote shell", () => {
    const out = runSsh(["echo", "trainer-e2e-ok"]).trim();
    if (out !== "trainer-e2e-ok") {
      throw new Error(`unexpected exec output: ${out}`);
    }
  });

  const practiceFile = path.join(workspaceDir, "practice_check.py");
  step("seed remote workspace", () => {
    fs.writeFileSync(
      practiceFile,
      [
        "import sys",
        "",
        "checks = [int(part) for part in sys.argv[1:]]",
        "if all(check > 0 for check in checks):",
        '    print("ALL CHECKS PASSED")',
        "    sys.exit(0)",
        '    print("CHECKS FAILED")',
        "sys.exit(1)",
        "",
      ].join("\n"),
    );
    fs.writeFileSync(path.join(workspaceDir, "notes.md"), "# practice notes\n\nThe quiet fix works.\n");
    // Verify that the file is readable through the SSH session.
    const probe = sshExitCode([`cat ${workspaceDir}/practice_check.py > /dev/null`]);
    if (probe !== 0) {
      throw new Error(`e2e cannot read the seeded practice file (exit ${probe})`);
    }
  });

  // 3. Remote file read — bytes must survive the transport untouched.
  step("read remote file byte-exact", () => {
    const remote = runSsh(["cat", practiceFile]);
    const local = fs.readFileSync(practiceFile, "utf8");
    if (remote !== local) {
      throw new Error("remote bytes differ from local source");
    }
  });

  // 4. Remote search — the resources story depends on grep-grade matching.
  step("search remote workspace", () => {
    const out = runSsh(["grep", "-rn", "'quiet fix'", workspaceDir]);
    if (!out.includes("notes.md") || !out.includes("The quiet fix works.")) {
      throw new Error(`search did not find the expected match: ${out}`);
    }
  });

  // 5. Remote artifact hash — evidence identity comes from the remote bytes.
  step("hash remote artifact (sha256 matches local)", () => {
    const remoteHash = runSsh(["sha256sum", practiceFile]).split(/\s+/)[0].trim();
    const localHash = crypto.createHash("sha256").update(fs.readFileSync(practiceFile)).digest("hex");
    if (remoteHash !== localHash) {
      throw new Error(`hash mismatch: remote=${remoteHash} local=${localHash}`);
    }
  });

  // 6. Verification run: completed → honest pass with exit code.
  step("verification completes and passes", () => {
    const code = sshExitCode([`python3 ${workspaceDir}/practice_check.py 1 2`]);
    if (code !== 0) {
      throw new Error(`expected exit 0, got ${code}`);
    }
  });

  // 7. Artifact changes → the same verification honestly fails.
  step("artifact change makes the same verification fail", () => {
    fs.writeFileSync(practiceFile, fs.readFileSync(practiceFile, "utf8").replace("check > 0", "check > 99"));

    const code = sshExitCode([`python3 ${workspaceDir}/practice_check.py 1 2`]);
    if (code !== 1) {
      throw new Error(`expected exit 1 after artifact change, got ${code}`);
    }
  });

  // 8. Interrupted run: kill the client mid-flight; the outcome must stay
  //    unknown — never a fabricated pass/fail.
  step("interrupted run leaves the outcome unknown", () => {
    const result = spawnSync(
      "ssh",
      [
        "-p",
        String(PORT),
        "-i",
        path.join(sshDir, "client_key"),
        "-o",
        "StrictHostKeyChecking=no",
        "-o",
        "UserKnownHostsFile=" + path.join(sshDir, "known_hosts"),
        "-o",
        "BatchMode=yes",
        `${login}@127.0.0.1`,
        "sleep",
        "30",
      ],
      { timeout: 500, killSignal: "SIGKILL", stdio: "ignore" },
    );
    if (result.signal !== "SIGKILL") {
      throw new Error(`expected the interrupted run to end via SIGKILL, got ${result.signal}`);
    }
    // The host-side honesty contract: an interrupted run produces no result.
    if (result.status !== null) throw new Error("Interrupted SSH unexpectedly returned an exit status");
  });

  // 9. Disconnect + reconnect: the session still answers after the drop.
  step("reconnect after disconnect", () => {
    const out = runSsh(["echo", "reconnected"]).trim();
    if (out !== "reconnected") {
      throw new Error(`reconnect failed: ${out}`);
    }
  });

  reportAndCleanup();
}

function reportAndCleanup() {
  try {
    if (fs.existsSync(pidFile)) {
      const pid = fs.readFileSync(pidFile, "utf8").trim();
      if (pid) {
        process.kill(Number(pid), "SIGTERM");
      }
    }
  } catch {
    // best-effort cleanup; the ephemeral sshd dies with the runner anyway
  }
  fs.rmSync(tempRoot, { recursive: true, force: true });
  console.log(`== ${completed.length} steps passed, ${failures.length} failed ==`);
  if (failures.length > 0) {
    for (const failure of failures) {
      console.error(`FAIL: ${failure}`);
    }
    process.exit(1);
  }
}

main()
  .catch((error) => {
    failures.push(error instanceof Error ? error.message : String(error));
    reportAndCleanup();
  })
  .then(() => {
    fs.rmSync(tempRoot, { recursive: true, force: true });
  });
