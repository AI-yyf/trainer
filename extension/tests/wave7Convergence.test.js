'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const {
  React,
  renderToStaticMarkup,
  loadWebviewModule,
  loadWebviewModuleAsync,
  withFakeWindow,
} = require('./helpers/loadWebviewModule');
const { loadWithVscodeMock } = require('./helpers/loadWithVscodeMock');

const repoRoot = process.cwd();
const LOCALES = ['zh-CN', 'en-US', 'es-ES', 'fr-FR', 'de-DE', 'ja-JP', 'ko-KR', 'pt-BR'];

test('Wave 7 browser extension, Markdown code block, readable citations & export contracts', async () => {
  const manifest = JSON.parse(
    fs.readFileSync(path.join(repoRoot, 'browser-extension', 'manifest.json'), 'utf8'),
  );
  const contentScriptFiles = (manifest.content_scripts || []).flatMap((cs) => cs.js || []);
  assert.ok(contentScriptFiles.includes('content-selection.js'));
  assert.equal(
    fs.existsSync(path.join(repoRoot, 'extension', 'browser-capture', 'content-selection.js')),
    true,
  );

  const codeCss = fs.readFileSync(
    path.join(repoRoot, 'extension', 'webview', 'src', 'styles', 'sections', 'code-block-with-copy-button.css'),
    'utf8',
  );
  assert.match(codeCss, /\.code-block-header\s*\{/);
  assert.match(codeCss, /overflow-x:\s*auto/);
  assert.match(codeCss, /white-space:\s*pre\b/);

  let RichCodeBlock;
  let MessageRichContent;
  let loadMarkdownPlugins;
  let resolveCodeBlockCopy;
  let CoachMessageParts;
  let sanitizeCitationDisplay;

  withFakeWindow(() => {
    ({ RichCodeBlock } = loadWebviewModule('components/coach/RichCodeBlock.tsx', { cache: false }));
    ({ MessageRichContent, loadMarkdownPlugins } = loadWebviewModule('components/coach/MessageRichContent.tsx', { cache: false }));
    ({ resolveCodeBlockCopy } = loadWebviewModule('components/coach/codeBlockCopy.ts', { cache: false }));
    ({ CoachMessageParts, sanitizeCitationDisplay } = loadWebviewModule(
      'components/coach/CoachMessageParts.tsx',
      { cache: false },
    ));
  });
  await loadMarkdownPlugins();

  withFakeWindow(() => {
    for (const lang of LOCALES) {
      const c = resolveCodeBlockCopy(lang);
      assert.ok(c.copy && c.copied && c.code && c.collapse && c.expandLines.includes('{n}'));
    }

    const longCode = Array.from({ length: 28 }, (_, i) => `const step_${i + 1} = ${i + 1};`).join('\n');
    const codeHtml = renderToStaticMarkup(
      React.createElement(RichCodeBlock, {
        code: longCode,
        language: 'zh-CN',
        languageId: 'typescript',
      }),
    );
    assert.match(codeHtml, /class="code-block-header"/);
    assert.match(codeHtml, /data-code-expand-toggle="true"/);

    const mdHtml = renderToStaticMarkup(
      React.createElement(MessageRichContent, {
        body: '> [!IMPORTANT] 关键不变量\n> 动量映射在群作用下保持等变。',
        language: 'zh-CN',
      }),
    );
    assert.match(mdHtml, /message-callout--important/);
    assert.match(mdHtml, /data-callout="important"/);
    assert.match(mdHtml, /关键不变量/);

    const clean = sanitizeCitationDisplay({
      type: 'citation',
      resourceId: 'res-1',
      title: 'Arnold Classical Mechanics · chunk-8f9e12ab',
      displayLocation: 'p.24',
      chunkId: 'chunk-8f9e12ab',
      snippet: 'Symplectic manifolds carry a closed non-degenerate 2-form.',
    });
    assert.equal(clean.label, 'Arnold Classical Mechanics');
    assert.equal(clean.lineSuffix, ' · p.24');

    const citeHtml = renderToStaticMarkup(
      React.createElement(CoachMessageParts, {
        language: 'zh-CN',
        parts: [
          {
            type: 'citation',
            resourceId: 'res-1',
            title: 'Arnold Classical Mechanics',
            displayLocation: 'p.24',
            snippet: 'Symplectic manifolds carry a closed non-degenerate 2-form.',
          },
        ],
      }),
    );
    assert.match(citeHtml, /data-testid="citation-hover-preview"/);
  });

  const virtualExportDir = path.join(repoRoot, 'extension', 'tests', 'fixtures');
  const savedWrites = [];
  const vscodeMock = {
    Uri: {
      file: (fsPath) => ({ scheme: 'file', fsPath, path: fsPath }),
    },
    workspace: {
      workspaceFolders: [{ uri: { fsPath: virtualExportDir } }],
      fs: {
        writeFile: async (uri, bytes) => {
          savedWrites.push({ fsPath: uri.fsPath, bytes: Buffer.from(bytes) });
        },
      },
    },
    window: {
      showSaveDialog: async ({ defaultUri }) => defaultUri,
    },
  };

  const cmdPath = path.join(repoRoot, 'extension', 'dist', 'extension', 'src', 'commands', 'session', 'exportChatCommand.js');
  const { exportChatCommand } = loadWithVscodeMock(cmdPath, vscodeMock);
  const getJsonCalls = [];
  const postBytesCalls = [];
  const context = {
    extensionConfig: { language: () => 'zh-CN' },
    getHostState: () => ({
      workspace: { workspaceFolder: virtualExportDir },
      bootstrap: { workspaceId: 'ws-export-1', settings: { uiLanguage: 'zh-CN' } },
    }),
    sidecarManager: {
      ensureRunning: async () => ({ lifecycle: 'ready', host: 'sidecar.local', port: 8765 }),
    },
    sidecarClient: {
      getJson: async (_port, route) => {
        getJsonCalls.push(route);
        return {
          snapshot: {
            messages: [
              { role: 'user', content: '什么是辛几何？' },
              { role: 'assistant', content: '辛几何研究闭的非退化二形式。' },
            ],
          },
        };
      },
      postBytes: async (_port, route, body) => {
        postBytesCalls.push({ route, body });
        return { bytes: Buffer.from('%PDF-1.7 rendered', 'utf8'), contentType: 'application/pdf' };
      },
    },
  };

  const pdfRes = await exportChatCommand(context, {
    title: '辛几何笔记',
    markdown: '# 辛几何笔记\n\n闭的非退化二形式。',
    format: 'pdf',
    language: 'zh-CN',
  });
  assert.equal(pdfRes.ok, true);
  assert.equal(postBytesCalls[0].route, '/resource/export/render');
  assert.ok(savedWrites.at(-1).fsPath.endsWith('辛几何笔记.pdf'));

  const histMdRes = await exportChatCommand(context, {
    sessionId: 'sess-hist-99',
    title: '历史推导会话',
    format: 'markdown',
    language: 'zh-CN',
  });
  assert.equal(histMdRes.ok, true);
  assert.ok(getJsonCalls.some((r) => r.includes('/snapshot?') && r.includes('session_id=sess-hist-99')));
  assert.match(savedWrites.at(-1).bytes.toString('utf8'), /辛几何研究闭的非退化二形式/);

  const { createChromeSidePanelTransport } = await loadWebviewModuleAsync('src/lib/chromeSidePanelTransport.ts');
  assert.equal(typeof createChromeSidePanelTransport, 'function');
});
