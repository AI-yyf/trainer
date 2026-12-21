#!/usr/bin/env node
/**
 * Local full-stack teaching journey verifier.
 *
 * Spins up an isolated OpenAI-compatible HTTP/SSE server on loopback and runs
 * `scripts/run-real-teaching-journey.mjs` unmodified against the real Python
 * sidecar (`server/run_sidecar.py`). Exercises capability probe, streaming
 * turns, plan generation, sidecar kill/restart session restore, workspace
 * isolation, model switching, and memory summary end-to-end.
 *
 * Note: For third-party live LLM evaluation, run `npm run test:real-teaching-journey`
 * directly with PROBE_PROVIDER_BASE_URL and PROBE_PROVIDER_API_KEY.
 */
import { spawn } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const outDir = fs.mkdtempSync(path.join(os.tmpdir(), "trainer-journey-local-"));
const modelPrimary = "local-journey-a";
const modelSwitch = "local-journey-b";
const requestLog = [];

function writeJson(res, status, payload) {
  res.writeHead(status, { "content-type": "application/json" });
  res.end(JSON.stringify(payload));
}

function buildReplyText(model, messages) {
  const userMessages = messages.filter((m) => m?.role === "user");
  const lastUser = String(userMessages[userMessages.length - 1]?.content ?? "");
  if (lastUser.includes("另一个工作区")) {
    return "这是独立工作区的会话，我目前只看到当前工作区的消息。";
  }
  if (lastUser.includes("换一个模型")) {
    return `我在，当前已切换到模型 ${model}。`;
  }
  if (lastUser.includes("JSON") || lastUser.includes("plan") || lastUser.includes("计划")) {
    return JSON.stringify({
      title: "Python 并发入门",
      summary: "掌握 threading 锁与线程安全队列",
      objective: "理解 Lock 互斥访问并完成最小可验证练习",
      stages: [
        {
          id: "stage-1",
          title: "理解互斥锁",
          summary: "明确 Queue 中 Lock 保护的临界区",
          objective: "指出 push/pop 里的共享状态并完成最小测试",
          status: "active",
          deliverable: "补充最小验证步骤",
        },
      ],
    });
  }
  if (lastUser.includes("继续")) {
    return "延续上一步：先给 push 和 pop 加并发线程压测，确认队列长度与弹出元素总数一致。";
  }
  return "这把 Lock 保证同一时刻只有一个线程读写 _items；第一步写一个双线程 push/pop 的最小脚本并断言结果数量一致。";
}

function writeSseCompletion(res, model, text) {
  res.writeHead(200, {
    "content-type": "text/event-stream",
    "cache-control": "no-cache",
    connection: "keep-alive",
  });
  const id = `chatcmpl-${Date.now()}`;
  const chunkSize = 24;
  for (let i = 0; i < text.length; i += chunkSize) {
    const piece = text.slice(i, i + chunkSize);
    const frame = {
      id,
      object: "chat.completion.chunk",
      model,
      choices: [{ index: 0, delta: { role: "assistant", content: piece }, finish_reason: null }],
    };
    res.write(`data: ${JSON.stringify(frame)}\n\n`);
  }
  const doneFrame = {
    id,
    object: "chat.completion.chunk",
    model,
    choices: [{ index: 0, delta: {}, finish_reason: "stop" }],
    usage: { prompt_tokens: 120, completion_tokens: Math.max(12, Math.ceil(text.length / 2)), total_tokens: 150 },
  };
  res.write(`data: ${JSON.stringify(doneFrame)}\n\n`);
  res.write("data: [DONE]\n\n");
  res.end();
}

const server = http.createServer((req, res) => {
  const url = new URL(req.url || "/", "http://127.0.0.1");
  if (req.method === "GET" && url.pathname === "/v1/models") {
    return writeJson(res, 200, {
      object: "list",
      data: [
        { id: modelPrimary, object: "model" },
        { id: modelSwitch, object: "model" },
      ],
    });
  }
  if (req.method === "POST" && url.pathname === "/v1/chat/completions") {
    const chunks = [];
    req.on("data", (chunk) => chunks.push(chunk));
    req.on("end", () => {
      let body = {};
      try {
        body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
      } catch {
        return writeJson(res, 400, { error: { message: "Invalid JSON body" } });
      }
      const model = String(body.model || modelPrimary);
      const messages = Array.isArray(body.messages) ? body.messages : [];
      requestLog.push({ model, stream: Boolean(body.stream), msgCount: messages.length });
      const text = buildReplyText(model, messages);
      if (body.stream) {
        return writeSseCompletion(res, model, text);
      }
      return writeJson(res, 200, {
        id: `chatcmpl-${Date.now()}`,
        object: "chat.completion",
        model,
        choices: [{ index: 0, message: { role: "assistant", content: text }, finish_reason: "stop" }],
        usage: { prompt_tokens: 120, completion_tokens: 40, total_tokens: 160 },
      });
    });
    return;
  }
  writeJson(res, 404, { error: { message: `Unhandled ${req.method} ${url.pathname}` } });
});

async function main() {
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  const baseUrl = `http://127.0.0.1:${address.port}/v1`;
  const journeyScript = path.join(repoRoot, "scripts/run-real-teaching-journey.mjs");

  const exitCode = await new Promise((resolve) => {
    const child = spawn(process.execPath, [journeyScript], {
      cwd: repoRoot,
      env: {
        ...process.env,
        JOURNEY_OUT_DIR: outDir,
        PROBE_PROVIDER_BASE_URL: baseUrl,
        PROBE_PROVIDER_API_KEY: "local-journey-test-key",
        PROBE_PROVIDER_MODEL: modelPrimary,
        PROBE_PROVIDER_MODEL_SWITCH: modelSwitch,
      },
      stdio: "inherit",
    });
    child.on("exit", (code) => resolve(code ?? 1));
  });

  if (exitCode !== 0) {
    throw new Error(`run-real-teaching-journey.mjs exited with ${exitCode}`);
  }

  const readStep = (name) => JSON.parse(fs.readFileSync(path.join(outDir, `${name}.json`), "utf8"));
  const checks = [
    ["01-session-start", readStep("01-session-start").status === 200],
    ["02-resource-upload", readStep("02-resource-upload").status === 200],
    ["02b-provider-test", readStep("02b-provider-test").ok === true && readStep("02b-provider-test").streaming_ready === true],
    ["03-understand-turn", readStep("03-understand-turn").status === 200 && readStep("03-understand-turn").visible_chars > 0],
    ["04-plan-generate", readStep("04-plan-generate").status === 200],
    ["05-restart-restore", readStep("05-restart-restore").status === 200 && readStep("05-restart-restore").same_session === true],
    ["06-continuity-turn", readStep("06-continuity-turn").status === 200 && readStep("06-continuity-turn").visible_chars > 0],
    ["07-workspace-switch", readStep("07-workspace-switch").status === 200 && readStep("07-workspace-switch").cross_workspace_leak === false],
    ["08a-model-switch-test", readStep("08a-model-switch-test").status === 200 && readStep("08a-model-switch-test").ok === true],
    ["08-model-switch", readStep("08-model-switch").status === 200 && readStep("08-model-switch").visible_chars > 0],
    ["09-memory-summary", readStep("09-memory-summary").status === 200 && readStep("09-memory-summary").has_summary === true],
    ["model-switch-hit-server", requestLog.some((r) => r.model === modelPrimary) && requestLog.some((r) => r.model === modelSwitch)],
  ];
  const failed = checks.filter(([, ok]) => !ok);
  for (const [label, ok] of checks) {
    console.log(`  ${ok ? "ok" : "FAIL"}  ${label}`);
  }
  if (failed.length > 0) {
    throw new Error(`Local teaching journey failed checks: ${failed.map(([name]) => name).join(", ")}`);
  }
  console.log(`\nlocal teaching journey: ${checks.length}/${checks.length} checks passed (${requestLog.length} provider calls)`);
}

try {
  await main();
} finally {
  server.close();
  fs.rmSync(outDir, { recursive: true, force: true });
}
