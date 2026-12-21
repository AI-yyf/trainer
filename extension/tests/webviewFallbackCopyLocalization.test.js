'use strict';

/**
 * A hardcoded fallback is the last thing a learner reads when the server sent
 * nothing. Five of them shipped in English: four restored training-card titles
 * (`appHelpers.tsx`), the local-usage failure and timeout lines (`lib/vscode.ts`,
 * rendered straight into the settings sheet), and two side-panel stream errors
 * (`lib/chromeSidePanelTransport.ts`, rendered as `streamError`).
 *
 * The visible-copy gate could not catch them: its sentence test wants three
 * words, and a card title is routinely two. These tests pin both halves — the
 * new `coalesce-fallback` rule, and the source itself.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const repoRoot = process.cwd();
const gatePath = path.join(repoRoot, 'scripts', 'verify-webview-visible-copy.mjs');

function readSource(relativePath) {
  return fs.readFileSync(path.join(repoRoot, relativePath), 'utf8');
}

function makeFixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'trainer-fallback-copy-'));
  fs.mkdirSync(path.join(root, 'extension', 'webview', 'src'), { recursive: true });
  return root;
}

function write(root, relativePath, contents) {
  const target = path.join(root, relativePath);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, contents);
}

function runGate(root) {
  const args = root ? [gatePath, '--root', root] : [gatePath];
  const result = spawnSync(process.execPath, args, { encoding: 'utf8' });
  return { status: result.status, stdout: result.stdout ?? '', stderr: result.stderr ?? '' };
}

function withFixture(body) {
  const root = makeFixture();
  try {
    return body(root);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}

test('a two-word English fallback after ?? fails the gate', () => {
  withFixture((root) => {
    write(
      root,
      'extension/webview/src/app/Titles.tsx',
      'export function Titles(props: { title?: string }) {\n' +
        '  return <h3>{props.title ?? "Theory drill"}</h3>;\n' +
        '}\n',
    );

    const result = runGate(root);
    assert.equal(result.status, 1, 'a two-word hardcoded fallback title must not pass');
    assert.match(result.stderr, /Titles\.tsx:\d+ \[coalesce-fallback\] "Theory drill"/);
  });
});

test('every restored training-card fallback shape is caught by the gate', () => {
  withFixture((root) => {
    write(
      root,
      'extension/webview/src/app/Cards.tsx',
      'declare function appUiCopy(language: string, key: string): string;\n' +
        'export function Cards(props: { language: string; a?: string; b?: string; c?: string; d?: string }) {\n' +
        '  return (\n' +
        '    <ul>\n' +
        '      <li>{props.a ?? "Scenario practice"}</li>\n' +
        '      <li>{props.b ?? "Theory drill"}</li>\n' +
        '      <li>{props.c ?? "Review recovery"}</li>\n' +
        '      <li>{props.d ?? "Next training step"}</li>\n' +
        '    </ul>\n' +
        '  );\n' +
        '}\n',
    );

    const result = runGate(root);
    assert.equal(result.status, 1, 'the four shipped fallbacks must all be reported');
    for (const text of ['Scenario practice', 'Theory drill', 'Review recovery', 'Next training step']) {
      assert.match(result.stderr, new RegExp(`\\[coalesce-fallback\\] "${text}"`));
    }
  });
});

test('a localized fallback and non-copy ?? defaults are not findings', () => {
  withFixture((root) => {
    write(
      root,
      'extension/webview/src/app/Guards.tsx',
      'declare function appUiCopy(language: string, key: string): string;\n' +
        'export function Guards(props: { language: string; a?: string; b?: string; c?: string; d?: string; e?: string }) {\n' +
        '  return (\n' +
        '    <ul>\n' +
        '      <li>{props.a ?? appUiCopy(props.language, "理论练习")}</li>\n' +
        '      <li>{props.b ?? "loading"}</li>\n' +
        '      <li>{props.c ?? "message-part--file-preview"}</li>\n' +
        '      <li>{props.d ?? "text/plain"}</li>\n' +
        '      <li>{props.e ?? "D:\\\\TrainerWorkspace"}</li>\n' +
        '    </ul>\n' +
        '  );\n' +
        '}\n',
    );

    const result = runGate(root);
    assert.equal(result.status, 0, `gate output:\n${result.stdout}${result.stderr}`);
  });
});

test('a ?? fallback line can opt out with an i18n-exempt comment', () => {
  withFixture((root) => {
    write(
      root,
      'extension/webview/src/app/Exempt.tsx',
      'export function Exempt(props: { title?: string }) {\n' +
        '  return <h3>{props.title ?? "Theory drill"}</h3>; // i18n-exempt: fixture only\n' +
        '}\n',
    );

    const result = runGate(root);
    assert.equal(result.status, 0, `gate output:\n${result.stdout}${result.stderr}`);
  });
});

test('the repository still passes the gate with the new rule', () => {
  const result = runGate();
  assert.equal(result.status, 0, `gate output:\n${result.stdout}${result.stderr}`);
  assert.match(result.stdout, /0 hardcoded learner-visible strings/);
});

test('restored training cards resolve their fallback titles from the learner language', () => {
  const source = readSource('extension/webview/src/app/helpers/trainingCardsAndText.ts');

  for (const english of ['Scenario practice', 'Theory drill', 'Review recovery', 'Next training step']) {
    assert.doesNotMatch(
      source,
      new RegExp(`"${english}"`),
      `${english} must not be hardcoded into the restored card`,
    );
  }
  assert.match(
    source,
    /export function restoredTrainingCard\(\s*trainingState: WorkspaceTrainingState \| undefined,\s*restoreContext: TrainingRestoreContext \| undefined,\s*language: ComposerLanguage,\s*\)/,
    'the restored card takes the learner language',
  );
  assert.match(
    source,
    /localizeTrainingNextHopLabel\(language, "target_kind", "next_hop"\)/,
    'the next-hop fallback reuses the typed next-hop copy',
  );

  const derived = readSource('extension/webview/src/app/useTrainingWorkbenchDerivedState.ts');
  const callSites = derived.match(/restoredTrainingCard\(/g) ?? [];
  assert.equal(callSites.length, 1, 'the single call site stays accounted for');
  assert.doesNotMatch(
    derived,
    /restoredTrainingCard\(trainingState, trainingRestoreContext\)/,
    'no call site may drop the language argument',
  );
  assert.match(derived, /restoredTrainingCard\(trainingState, trainingRestoreContext, layout\.composerLanguage\)/);
});

test('the local-usage failure lines are localized and rendered safely', () => {
  const source = readSource('extension/webview/src/lib/vscode.ts');

  assert.doesNotMatch(source, /"Local usage data is unavailable right now\."/);
  assert.doesNotMatch(source, /"Local usage insights timed out\. Please retry\."/);
  assert.match(
    source,
    /requestLocalUsageInsights\(windowDays: number, language: ComposerLanguage\)/,
    'the bridge takes the learner language',
  );
  assert.match(source, /appUiCopy\(language, "本地用量数据暂时不可用。"\)/);
  assert.match(source, /appUiCopy\(language, "本地用量统计超时，请重试。"\)/);

  const controller = readSource('extension/webview/src/components/settings/sheetController/useSettingsNavigationAndInsights.ts');
  assert.match(
    controller,
    /requestLocalUsageInsights\(windowDays, language\)/,
    'the settings sheet passes its own language into the bridge',
  );
});

test('the side-panel stream errors come from the eight-language bridge copy', () => {
  const copySource = readSource('extension/webview/src/lib/sidepanel/bridgeCopy.ts');
  const source = [
    readSource('extension/webview/src/lib/sidepanel/streamRunner.ts'),
    readSource('extension/webview/src/lib/sidepanel/streamFrameDispatcher.ts'),
  ].join('\n');

  // The English text legitimately lives in the eight-language table; what must
  // be gone is the hardcoded use site.
  assert.doesNotMatch(source, /\?\?\s*"Stream failed\."/, 'the error-frame fallback resolves through the bridge copy');
  assert.doesNotMatch(
    source,
    /error:\s*"Stream interrupted before completion\."/,
    'the interrupted-stream error resolves through the bridge copy',
  );
  assert.match(source, /activeBridgeCopy\(\)\.streamFailed/);
  assert.match(source, /activeBridgeCopy\(\)\.streamInterrupted/);

  const failed = copySource.match(/^ {4}streamFailed: "/gm) ?? [];
  const interrupted = copySource.match(/^ {4}streamInterrupted: "/gm) ?? [];
  assert.equal(failed.length, 8, 'every locale carries streamFailed');
  assert.equal(interrupted.length, 8, 'every locale carries streamInterrupted');
});
