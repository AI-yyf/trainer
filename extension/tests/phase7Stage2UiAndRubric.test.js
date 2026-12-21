import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "../..");

const read = (rel) => fs.readFileSync(path.join(repoRoot, rel), "utf8");

test("Stage 2.1: inline practice slot and due preview avoid nested box-in-box borders", () => {
  const templatesCss = read("extension/webview/src/styles/features/shell/templates-3.css");
  assert.match(templatesCss, /\.inline-practice-slot\s+\.training-pane\s*\{[^}]*border:\s*0;/);
  assert.match(templatesCss, /\.inline-practice-slot\s+\.inline-progress-card\s*\{[^}]*border:\s*0;[^}]*border-top:\s*1px solid/);

  const panelCss = read("extension/webview/src/styles/features/shell/panel-and-surfaces.css");
  assert.match(panelCss, /\.learning-drawer__due-preview\s*\{[^}]*border:\s*0;/);
  const previewTsx = read("extension/webview/src/components/learning/LearningDrawerNavAndPreview.tsx");
  assert.match(previewTsx, /className="learning-drawer__due-preview-btn learning-drawer__due-preview-title"/);
});

test("Stage 2.2: destructive learning resets stay collapsed behind 8-locale Manage button (no <details>)", () => {
  const resetTsx = read("extension/webview/src/components/learning/LearningResetControls.tsx");
  assert.doesNotMatch(resetTsx, /<details\b/, "goal/practice manage disclosure must not use <details>");
  assert.match(resetTsx, /data-learning-manage-toggle=\{scope\}/);
  assert.match(resetTsx, /aria-expanded=\{open\}/);
  for (const locale of ["zh-CN", "en-US", "es-ES", "fr-FR", "de-DE", "ja-JP", "ko-KR", "pt-BR"]) {
    assert.match(resetTsx, new RegExp(`"${locale}":\\s*\\{[\\s\\S]*?manage:`));
  }
});

test("Stage 2.3: ResourcesStageQuickList is wired and registered in CSS manifest before forced-colors", () => {
  const quickList = read("extension/webview/src/components/resources/ResourcesStageQuickList.tsx");
  assert.match(quickList, /data-resources-quick-list="true"/);
  assert.match(quickList, /\[data-resources-shelf-toggle\]/);

  const manifest = JSON.parse(read("extension/webview/src/styles/manifest.json"));
  const files = manifest.map((entry) => entry.file);
  const quickIdx = files.indexOf("styles/features/library/library-quick-list.css");
  const rubricIdx = files.indexOf("styles/features/plan-and-training/rubric-panel.css");
  const fcIdx = files.indexOf("styles/tokens/forced-colors.css");
  assert.ok(quickIdx > 0 && quickIdx < fcIdx, "library-quick-list.css must load before forced-colors.css");
  assert.ok(rubricIdx > 0 && rubricIdx < fcIdx, "rubric-panel.css must load before forced-colors.css");
});

test("Stage 2.4: NonCodeRubricSubmissionPanel never renders anchor spoilers and clears draft on card switch", () => {
  const panel = read("extension/webview/src/components/training/NonCodeRubricSubmissionPanel.tsx");
  const panelCode = panel.replace(/\/\/[^\n]*/g, "");
  assert.doesNotMatch(panelCode, /item\.anchor\b/);
  assert.doesNotMatch(panelCode, /rubric\??\.anchorText\b/);
  assert.match(panel, /useEffect\(\(\)\s*=>\s*\{\s*setDraft\(""\);\s*setError\(undefined\);\s*\},\s*\[cardId\]\)/);

  const routing = read("shared/src/snapshotMapper/trainingRouting.ts");
  assert.match(routing, /extractCardRubricPayload\(record\)/);
  assert.match(routing, /rubricItems:\s*rubric\.rubricItems/);

  const evalCmd = read("extension/src/commands/evaluationCommands.ts");
  assert.match(evalCmd, /evaluateNonCodeSubmissionCommand\(context,\s*payload\)/);
  const nonCodeEval = read("extension/src/commands/nonCodeEvaluation.ts");
  assert.match(nonCodeEval, /'\/v1\/verify\/evaluate'/);
  assert.match(nonCodeEval, /rubric_items:\s*rubric\.rubricItems/);
});
