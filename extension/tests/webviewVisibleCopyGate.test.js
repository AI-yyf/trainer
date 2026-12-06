'use strict';

/**
 * Copy written straight into a webview component renders in the language it
 * was written in, for every learner. The i18n completeness gate verifies copy
 * tables and guards the host against stray literals, but neither rule reaches a
 * JSX text node, a visible prop with a literal value, or a sentence returned
 * from a helper and rendered through an expression.
 *
 * These tests drive the gate against a throwaway tree so the red cases are
 * real, and they pin the gate into `npm run check`. The DOCX preview assertions
 * cover the defect that motivated the gate: its whole status line and failure
 * hint used to be hardcoded English.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const { loadWebviewModule } = require('./helpers/loadWebviewModule');

const repoRoot = process.cwd();
const gatePath = path.join(repoRoot, 'scripts', 'verify-webview-visible-copy.mjs');
const packageJson = JSON.parse(fs.readFileSync(path.join(repoRoot, 'package.json'), 'utf8'));
const docxPreviewSource = fs.readFileSync(
  path.join(repoRoot, 'extension', 'webview', 'src', 'components', 'preview', 'DocxPreviewContent.tsx'),
  'utf8',
);
const LOCALES = ['zh-CN', 'en-US', 'es-ES', 'fr-FR', 'de-DE', 'ja-JP', 'ko-KR', 'pt-BR'];

function makeFixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'trainer-visible-copy-'));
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

test('the repository has no hardcoded learner-visible copy in the webview', () => {
  const result = runGate();
  assert.equal(result.status, 0, `gate output:\n${result.stdout}${result.stderr}`);
  assert.match(result.stdout, /0 hardcoded learner-visible strings/);
});

test('a JSX text node written as a sentence fails the gate', () => {
  withFixture((root) => {
    write(
      root,
      'extension/webview/src/components/A.tsx',
      'export function A() {\n' +
        '  return (\n' +
        '    <div className="docx-preview__status">\n' +
        '      Open the source file for the native Word editor.\n' +
        '    </div>\n' +
        '  );\n' +
        '}\n',
    );

    const result = runGate(root);
    assert.equal(result.status, 1, 'a sentence written into JSX must not pass');
    assert.match(
      result.stderr,
      /A\.tsx:\d+ \[jsx-text\] "Open the source file for the native Word editor\."/,
    );
  });
});

test('a visible prop with a literal sentence fails the gate', () => {
  withFixture((root) => {
    write(
      root,
      'extension/webview/src/components/B.tsx',
      'export function B() {\n' +
        '  return <button title="Save your changes to continue">ok</button>;\n' +
        '}\n',
    );
    write(
      root,
      'extension/webview/src/components/C.tsx',
      'export function C({ fallbackLabel = "Loading DOCX preview...", ...rest }: { fallbackLabel?: string; rest?: unknown }) {\n' +
        '  return <div {...rest}>{fallbackLabel}</div>;\n' +
        '}\n',
    );

    const result = runGate(root);
    assert.equal(result.status, 1, 'a literal default for a visible prop must not pass');
    assert.match(result.stderr, /B\.tsx:\d+ \[visible-prop\] "Save your changes to continue"/);
    assert.match(result.stderr, /C\.tsx:\d+ \[visible-prop\] "Loading DOCX preview\.\.\."/);
  });
});

test('copy returned from a helper fails the gate', () => {
  withFixture((root) => {
    write(
      root,
      'extension/webview/src/components/D.tsx',
      'export function formatStatus(status: string): string {\n' +
        '  if (status === "loading") {\n' +
        '    return "Rendering DOCX preview...";\n' +
        '  }\n' +
        '  return "Preparing DOCX preview...";\n' +
        '}\n',
    );

    const result = runGate(root);
    assert.equal(result.status, 1, 'a sentence returned from a helper must not pass');
    assert.match(result.stderr, /D\.tsx:\d+ \[returned-literal\] "Rendering DOCX preview\.\.\."/);
    assert.match(result.stderr, /D\.tsx:\d+ \[returned-literal\] "Preparing DOCX preview\.\.\."/);
  });
});

test('identifiers, paths, SVG data and copy-table keys are not findings', () => {
  withFixture((root) => {
    write(
      root,
      'extension/webview/src/components/Guards.tsx',
      'import { useRef } from "react";\n' +
        'export function Guards(props: { title: string }) {\n' +
        '  const ref = useRef<HTMLDivElement | null>(null);\n' +
        '  return (\n' +
        '    <div\n' +
        '      ref={ref}\n' +
        '      className="message-part message-part--file-preview"\n' +
        '      data-testid="message-part"\n' +
        '      title={props.title}\n' +
        '    >\n' +
        '      <span>Trainer</span>\n' +
        '      <code>npm install</code>\n' +
        '      <span>My Document.docx</span>\n' +
        '      <svg d="M3.4 11.8 4 9.4 10.7 2.7a1.2 1.2 0 0 1 1.7 0l.9.9" />\n' +
        '    </div>\n' +
        '  );\n' +
        '}\n',
    );
    write(
      root,
      'extension/webview/src/components/Keys.tsx',
      'declare function copy(language: string, key: string): string;\n' +
        'export function Keys({ language }: { language: string }) {\n' +
        '  return <p>{copy(language, "Open the source file for the native Word editor.")}</p>;\n' +
        '}\n',
    );
    write(
      root,
      'extension/webview/src/components/Table.tsx',
      'export const PAGE_COPY = {\n' +
        '  "en-US": "Open the source file for the native Word editor.",\n' +
        '  "zh-CN": "请打开源文件，使用 Word 原生编辑器查看。",\n' +
        '};\n',
    );

    const result = runGate(root);
    assert.equal(result.status, 0, `gate output:\n${result.stdout}${result.stderr}`);
  });
});

test('a line can opt out with an i18n-exempt comment', () => {
  withFixture((root) => {
    write(
      root,
      'extension/webview/src/components/Exempt.tsx',
      'export function Exempt() {\n' +
        '  return <p>Open the source file for the native Word editor.</p>; // i18n-exempt: fixture only\n' +
        '}\n',
    );

    const result = runGate(root);
    assert.equal(result.status, 0, `gate output:\n${result.stdout}${result.stderr}`);
  });
});

test('a declared source root that disappears fails the gate', () => {
  withFixture((root) => {
    fs.rmSync(path.join(root, 'extension', 'webview', 'src'), { recursive: true, force: true });

    const result = runGate(root);
    assert.equal(result.status, 1, 'coverage that shrank silently must not report green');
    assert.match(result.stderr, /extension\/webview\/src \[missing-scan-root\]/);
  });
});

test('the gate runs as part of npm run check', () => {
  assert.match(
    packageJson.scripts.check,
    /verify-webview-visible-copy\.mjs/,
    'npm run check must run the visible-copy gate, or CI never sees it',
  );
  assert.equal(
    packageJson.scripts['verify:webview-visible-copy'],
    'node ./scripts/verify-webview-visible-copy.mjs',
    'the gate keeps a standalone entry point',
  );
});

test('the DOCX preview status line and failure hint come from the copy segment', () => {
  const copy = loadWebviewModule('lib/i18n/segments/docxPreviewCopy.ts');
  assert.equal(typeof copy.DOCX_PREVIEW_COPY, 'object', 'the segment exports the copy table');
  assert.equal(typeof copy.docxPreviewCopy, 'function', 'the segment exports the accessor');
  assert.equal(typeof copy.docxPreviewFailedCopy, 'function', 'the segment exports the failure helper');

  for (const locale of LOCALES) {
    const entry = copy.DOCX_PREVIEW_COPY[locale];
    assert.ok(entry, `${locale} has DOCX preview copy`);
    for (const key of [
      'preparing',
      'rendering',
      'ready',
      'converted',
      'failed',
      'failedWithDetail',
      'openSourceHint',
    ]) {
      assert.equal(typeof entry[key], 'string', `${locale}.${key} is a string`);
      assert.ok(entry[key].trim().length > 0, `${locale}.${key} is not empty`);
    }
    assert.match(entry.failedWithDetail, /\{detail\}/, `${locale}.failedWithDetail keeps the slot`);
  }

  assert.equal(
    copy.docxPreviewFailedCopy('en-US', 'boom'),
    'DOCX preview failed: boom',
    'the raw renderer error is appended, not translated',
  );
  assert.equal(
    copy.docxPreviewFailedCopy('zh-CN', null),
    copy.DOCX_PREVIEW_COPY['zh-CN'].failed,
    'no detail falls back to the plain failure line',
  );

  assert.doesNotMatch(
    docxPreviewSource,
    /Open the source file for the native Word editor/,
    'the failure hint is no longer written into the component',
  );
  assert.doesNotMatch(
    docxPreviewSource,
    /return\s+"[A-Z][^"]{10,}"/,
    'no status string is returned as a literal any more',
  );
  assert.match(
    docxPreviewSource,
    /language:\s*ComposerLanguage/,
    'the component takes the learner language as a prop',
  );
});
