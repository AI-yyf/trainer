import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "../..");

test("chromeSidePanelTransport wraps global fetch so Window receiver checks never throw Illegal invocation", () => {
  const source = fs.readFileSync(
    path.join(repoRoot, "extension/webview/src/lib/chromeSidePanelTransport.ts"),
    "utf8",
  );
  assert.doesNotMatch(
    source,
    /\bdoFetch\s*:\s*platform\?\.fetchFn\s*\?\?\s*fetch\s*[,}]/,
    "assigning bare global fetch onto services binds `this = services` and throws Illegal invocation in Chromium",
  );
  assert.match(
    source,
    /\bdoFetch\s*:\s*platform\?\.fetchFn\s*\?\?\s*\(\(input,\s*init\)\s*=>\s*fetch\(input,\s*init\)\)/,
    "default doFetch must invoke global fetch with an unbound call",
  );
});

test("browser-extension background entrypoint exposes coachDraft for focus E2E and VM harnesses", () => {
  const source = fs.readFileSync(
    path.join(repoRoot, "browser-extension/src/background/index.ts"),
    "utf8",
  );
  assert.match(source, /import\s*\{[^}]*\bcoachDraft\b[^}]*\}\s*from\s*"\.\/coachDraftsAndPanel"/);
  assert.match(source, /globalScope\.coachDraft\s*=\s*coachDraft\s*;/);
});

test("sidepanel bootstrap controller logs non-secret load errors instead of failing silently", () => {
  const source = fs.readFileSync(
    path.join(repoRoot, "extension/webview/src/lib/sidepanel/bootstrapAndEvents.ts"),
    "utf8",
  );
  assert.match(source, /console\.warn\(\s*"\[trainer-sidepanel\] bootstrap load failed:"/);
});
