// Restored behavioral regression test. Original file: extension/tests/webviewNonce.test.js at df0a3e2a^
// (removed in df0a3e2a; restored against the current compiled extension/dist build).
//
// Coverage: Webview nonce generation via CSPRNG.
//
// Restoration: whole - all 2 original test definitions, code and assertions unchanged.
// Target: extension host (extension/dist) with the vscode mock.

'use strict';

/**
 * The webview CSP nonce is the only thing that separates injected markup from
 * script execution, so it has to be unpredictable per build of the HTML.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');

const { loadWithVscodeMock } = require('./helpers/loadWithVscodeMock');

const webviewContentModulePath = path.resolve(
  __dirname,
  '..',
  'dist',
  'extension',
  'src',
  'core',
  'webviewContent.js',
);

function loadWebviewContent() {
  return loadWithVscodeMock(webviewContentModulePath, {});
}

test('the webview nonce is a fresh 32-character CSPRNG value on every build', () => {
  const { createNonce } = loadWebviewContent();

  const seen = new Set();
  for (let index = 0; index < 2000; index += 1) {
    const nonce = createNonce();
    assert.match(nonce, /^[A-Za-z0-9_-]{32}$/);
    seen.add(nonce);
  }

  assert.equal(seen.size, 2000);
});

test('the webview nonce does not come from Math.random', () => {
  // Math.random is made constant: a nonce derived from it would repeat.
  const originalRandom = Math.random;
  Math.random = () => 0.42;
  try {
    const { createNonce } = loadWebviewContent();
    assert.notEqual(createNonce(), createNonce());
  } finally {
    Math.random = originalRandom;
  }
});

test('buildWorkbenchHtml preserves $, $`, $\', $&, $$, $1, </script>, and line separators in bootstrap JSON', async () => {
  const { buildWorkbenchHtml } = loadWithVscodeMock(webviewContentModulePath, {
    Uri: { file: (fsPath) => ({ fsPath, path: fsPath }) },
  });
  const extensionRoot = path.resolve(__dirname, '..');
  const trickyReasoning =
    "Note formatting: no `\\(...\\)`. Use `$... $`.\nDisplay: $$E = mc^2$$\nPatterns: $& $' $1 $$ </script><!-- -->\u2028\u2029";
  const fakeContext = { extensionPath: extensionRoot };
  const fakeWebview = {
    cspSource: 'https://file+.vscode-resource.vscode-cdn.net',
    asWebviewUri: (uri) => ({ toString: () => `https://file+.vscode-resource.vscode-cdn.net${uri.fsPath || uri.path || ''}` }),
  };
  const fakeState = {
    bootstrap: {
      conversation: [
        {
          id: 'assistant-rope',
          role: 'assistant',
          author: 'Trainer',
          body: 'Use `$... $` and $$\\theta_i = 10000^{-2i/d}$$.',
          parts: [
            {
              type: 'reasoning',
              text: trickyReasoning,
              summary: 'RoPE summary',
              durationMs: 33057,
              segments: [{ step: 0, text: trickyReasoning, durationMs: 14205 }],
            },
            { type: 'process_note', text: '先查原始论文。', step: 0 },
          ],
        },
      ],
    },
  };

  const html = await buildWorkbenchHtml(fakeContext, fakeWebview, fakeState, { surface: 'sidebar' });

  // Head must never be duplicated into body via $` expansion.
  assert.equal((html.match(/<head>/gi) || []).length, 1);
  assert.equal((html.match(/<\/head>/gi) || []).length, 1);

  const match = html.match(
    /window\.__TRAINER_BOOTSTRAP__\s*=\s*([^\n]+);\n\s*window\.__TRAINER_SURFACE__\s*=\s*"sidebar";/,
  );
  assert.ok(match, 'bootstrap script assignment must stay intact on a single valid JS line');
  assert.ok(!match[1].includes('</script>'), 'bootstrap JSON must escape < to prevent </script> breakout');
  assert.ok(!match[1].includes('\u2028') && !match[1].includes('\u2029'), 'bootstrap JSON must escape JS line separators');

  const parsed = JSON.parse(match[1]);
  assert.equal(parsed.conversation[0].body, 'Use `$... $` and $$\\theta_i = 10000^{-2i/d}$$.');
  assert.equal(parsed.conversation[0].parts[0].text, trickyReasoning);
  assert.equal(parsed.conversation[0].parts[0].segments[0].text, trickyReasoning);
});
