'use strict';

/**
 * Copy-surface guards for the Trainer Capture browser extension.
 *
 * Two classes of dead copy shipped in this extension are locked down here:
 *
 *   1. COPY keys that exist in all eight language tables but are never read by
 *      any production file. A key nobody renders is eight translations of
 *      nothing; this guard fails as soon as one reappears.
 *
 *   2. Names on the `global.TrainerCapture` export surface that no production
 *      file and no test reads. Exports are a public API of the module; an
 *      unreferenced one is a maintenance liability that survives every rename
 *      of the code behind it.
 *
 * The PDF float bar is a third surface: it is injected into every PDF page, so
 * it cannot import shared.js, and it therefore carries its own eight-language
 * table inline. The last block drives that table through a real VM run of
 * browser-extension/pdf-float.js.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const REPO_ROOT = path.resolve(__dirname, '..', '..');
const BROWSER_EXT_DIR = path.join(REPO_ROOT, 'browser-extension');
const SHARED_PATH = path.join(BROWSER_EXT_DIR, 'shared.js');
const SHARED_SOURCE_PATH = path.join(BROWSER_EXT_DIR, 'src', 'shared', 'index.ts');
const PDF_FLOAT_PATH = path.join(BROWSER_EXT_DIR, 'pdf-float.js');
const TESTS_DIR = path.join(REPO_ROOT, 'extension', 'tests');
const GENERATED_BUNDLES = new Set([
  path.join(BROWSER_EXT_DIR, 'shared.js'),
  path.join(BROWSER_EXT_DIR, 'background.js'),
  path.join(BROWSER_EXT_DIR, 'popup', 'popup.js'),
  path.join(BROWSER_EXT_DIR, 'content-selection.js'),
  path.join(BROWSER_EXT_DIR, 'pdf-float.js'),
]);
const COPY_TABLE_FILES = new Set([
  path.join(BROWSER_EXT_DIR, 'src', 'shared', 'copy', 'enZh.ts'),
  path.join(BROWSER_EXT_DIR, 'src', 'shared', 'copy', 'esFr.ts'),
  path.join(BROWSER_EXT_DIR, 'src', 'shared', 'copy', 'deJa.ts'),
  path.join(BROWSER_EXT_DIR, 'src', 'shared', 'copy', 'koPt.ts'),
]);

const SUPPORTED_LOCALES = ['zh', 'en', 'es', 'fr', 'de', 'ja', 'ko', 'pt'];

// Build artifacts, never source: extension/browser-capture/ is the packaged
// mirror of browser-extension/ and browser-extension/sidepanel/ is the
// compiled webview bundle. Both are gitignored and neither is authoritative.
const GITIGNORED_ARTIFACT_DIRS = new Set(['browser-capture', 'sidepanel']);

// Names that used to sit on the export surface with no reader anywhere.
const RETIRED_EXPORTS = [
  'DOWNLOAD_KINDS',
  'DEEP_LINK_PREFIX',
  'buildDedupVariant',
  'isPdfUrl',
  'createClientId',
  'BOOTSTRAP_PAIR_FILE',
  'requestJson',
  'probeBaseUrl',
];

// The eleven labels browser-extension/pdf-float.js renders.
const PDF_FLOAT_KEYS = [
  'idle',
  'title',
  'ask',
  'askTitle',
  'askFallback',
  'working',
  'done',
  'duplicate',
  'queued',
  'needsPair',
  'failed',
];

// The English strings are pinned: the wave7 convergence suite asserts two of
// them, and every other locale is derived from the English wording.
const PDF_FLOAT_EN = {
  idle: 'Save PDF',
  title: 'Capture this PDF into the paired Trainer library',
  ask: 'Ask Coach',
  askTitle: 'Open Trainer Side Panel for this PDF',
  askFallback: 'Click toolbar icon',
  working: 'Saving…',
  done: 'Saved',
  duplicate: 'In library',
  queued: 'Queued offline',
  needsPair: 'Pair Trainer first',
  failed: 'Retry save',
};

// The most visible labels are pinned per locale so a copy-paste of the
// English block (or of another locale) is caught by exact value.
const PDF_FLOAT_PINNED = {
  zh: { idle: '加入资料库', ask: '问教练', askFallback: '请点扩展图标打开' },
  en: { idle: 'Save PDF', ask: 'Ask Coach', askFallback: 'Click toolbar icon' },
  es: { idle: 'Guardar PDF', ask: 'Preguntar al Coach', askFallback: 'Haz clic en el icono de la barra de herramientas' },
  fr: { idle: 'Enregistrer le PDF', ask: 'Demander au Coach', askFallback: 'Cliquez sur l’icône de la barre d’outils' },
  de: { idle: 'PDF speichern', ask: 'Coach fragen', askFallback: 'Symbol in der Symbolleiste anklicken' },
  ja: { idle: 'PDFを収録', ask: 'Coachに質問', askFallback: 'ツールバーのアイコンをクリックしてください' },
  ko: { idle: 'PDF 수록', ask: 'Coach에게 질문', askFallback: '툴바 아이콘을 클릭하세요' },
  pt: { idle: 'Salvar PDF', ask: 'Perguntar ao Coach', askFallback: 'Clique no ícone da barra de ferramentas' },
};

// The locale tag each locale is reached through, including the regional
// variants that must resolve to the same table.
const PDF_FLOAT_TAGS = {
  zh: ['zh', 'zh-CN', 'zh-TW'],
  en: ['en', 'en-US', 'en-GB'],
  es: ['es', 'es-ES', 'es-419'],
  fr: ['fr', 'fr-FR'],
  de: ['de', 'de-DE'],
  ja: ['ja', 'ja-JP'],
  ko: ['ko', 'ko-KR'],
  pt: ['pt', 'pt-BR', 'pt-PT'],
};

// ---------------------------------------------------------------------------
// helpers
// ---------------------------------------------------------------------------

function collectProductionFiles(dir, acc = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (GITIGNORED_ARTIFACT_DIRS.has(entry.name)) {
        continue;
      }
      collectProductionFiles(full, acc);
    } else if (/\.(ts|js|html)$/.test(entry.name) && !GENERATED_BUNDLES.has(full)) {
      acc.push(full);
    }
  }
  return acc;
}

/**
 * A COPY key counts as referenced when production code reads it as a property
 * (`copy.queueClear`) or names it as a string literal (`data-copy="queueClear"`
 * in popup.html, `t('queueClear')` in popup.js). A bare word match would be
 * satisfied by unrelated identifiers such as `chrome.close`.
 */
function referencePattern(key) {
  return new RegExp('(?:\\.' + key + '\\b)|(?:[\'"]' + key + '[\'"])');
}

function buildProductionCorpus() {
  const files = collectProductionFiles(BROWSER_EXT_DIR);
  const parts = [];
  for (const file of files) {
    if (COPY_TABLE_FILES.has(file)) {
      continue;
    }
    parts.push(fs.readFileSync(file, 'utf8'));
  }
  return parts.join('\n');
}

function collectTestCorpus() {
  return fs
    .readdirSync(TESTS_DIR)
    .filter((name) => name.endsWith('.test.js'))
    .map((name) => fs.readFileSync(path.join(TESTS_DIR, name), 'utf8'))
    .join('\n');
}

function readExportedNames() {
  const source = fs.readFileSync(SHARED_SOURCE_PATH, 'utf8');
  const start = source.indexOf('const TrainerCapture: TrainerCaptureApi = {');
  assert.notEqual(start, -1, 'src/shared/index.ts must declare TrainerCapture');
  const end = source.indexOf('\n};', start);
  assert.notEqual(end, -1, 'src/shared/index.ts must close the TrainerCapture export block');
  const block = source.slice(start, end);
  const names = [];
  for (const match of block.matchAll(/^\s{2}([A-Za-z_][A-Za-z0-9_]*),?\s*$/gm)) {
    names.push(match[1]);
  }
  return names;
}

/**
 * Run browser-extension/pdf-float.js in a VM with a minimal PDF document and
 * a fake chrome runtime, and hand back the two buttons plus the recorded
 * sendMessage traffic.
 */
function mountPdfFloat(language) {
  const buttons = [];
  const createdById = new Map();
  const timers = [];
  const sent = [];
  const makeDomNode = (tag) => {
    const listeners = {};
    const attributes = {};
    const node = {
      tagName: tag.toUpperCase(),
      id: '',
      type: '',
      textContent: '',
      title: '',
      disabled: false,
      style: { cssText: '' },
      children: [],
      attributes,
      setAttribute: (name, value) => {
        attributes[name] = value;
      },
      getAttribute: (name) => attributes[name],
      appendChild: (child) => {
        node.children.push(child);
        if (child.id) {
          createdById.set(child.id, child);
        }
        return child;
      },
      addEventListener: (event, fn) => {
        listeners[event] = fn;
      },
      click: () => {
        if (listeners.click) {
          listeners.click();
        }
      },
    };
    if (tag === 'button') {
      buttons.push(node);
    }
    return node;
  };
  const body = makeDomNode('body');
  const chromeStub = {
    runtime: {
      lastError: null,
      sendMessage: (message, callback) => {
        sent.push({ message, callback });
      },
    },
  };
  vm.runInNewContext(
    fs.readFileSync(PDF_FLOAT_PATH, 'utf8'),
    {
      document: {
        contentType: 'application/pdf',
        title: 'Symplectic.pdf',
        body,
        documentElement: body,
        getElementById: (id) => createdById.get(id) || null,
        createElement: makeDomNode,
        addEventListener: () => {},
      },
      navigator: { language },
      location: { href: 'https://arxiv.org/pdf/2409.18869.pdf' },
      setTimeout: (fn) => {
        timers.push(fn);
        return timers.length;
      },
      clearTimeout: () => {},
      chrome: chromeStub,
    },
    { filename: 'browser-extension/pdf-float.js' },
  );
  return { buttons, sent, timers, chrome: chromeStub };
}

/**
 * Mount the float bar, click "save", and settle it with the given response.
 */
function settleSave(language, response, withLastError = false) {
  const mounted = mountPdfFloat(language);
  const [saveBtn] = mounted.buttons;
  saveBtn.click();
  const pending = mounted.sent[mounted.sent.length - 1];
  assert.equal(pending.message.type, 'trainer:pdf-capture');
  if (withLastError) {
    mounted.chrome.runtime.lastError = { message: 'disconnected' };
  }
  pending.callback(response);
  return { saveBtn };
}

/**
 * Drive every one of the eleven labels the float bar can show and return the
 * rendered text per key. Each capture outcome needs its own mount because a
 * settled button is disabled.
 */
function renderLabels(language) {
  const labels = {};
  {
    const mounted = mountPdfFloat(language);
    const [saveBtn, askBtn] = mounted.buttons;
    labels.idle = saveBtn.textContent;
    labels.title = saveBtn.title;
    labels.ask = askBtn.textContent;
    labels.askTitle = askBtn.title;
    askBtn.click();
    mounted.sent[mounted.sent.length - 1].callback({ ok: false, message: 'gesture lost' });
    labels.askFallback = askBtn.textContent;
  }
  {
    const mounted = mountPdfFloat(language);
    const [saveBtn] = mounted.buttons;
    saveBtn.click();
    labels.working = saveBtn.textContent;
    mounted.sent[mounted.sent.length - 1].callback({ status: 'ok' });
    labels.done = saveBtn.textContent;
  }
  {
    const mounted = mountPdfFloat(language);
    const [saveBtn] = mounted.buttons;
    saveBtn.click();
    mounted.sent[mounted.sent.length - 1].callback({ status: 'duplicated' });
    labels.duplicate = saveBtn.textContent;
  }
  {
    const mounted = mountPdfFloat(language);
    const [saveBtn] = mounted.buttons;
    saveBtn.click();
    mounted.sent[mounted.sent.length - 1].callback({ status: 'queued' });
    labels.queued = saveBtn.textContent;
  }
  {
    const mounted = mountPdfFloat(language);
    const [saveBtn] = mounted.buttons;
    saveBtn.click();
    mounted.sent[mounted.sent.length - 1].callback({ status: 'unpaired' });
    labels.needsPair = saveBtn.textContent;
  }
  {
    const mounted = mountPdfFloat(language);
    const [saveBtn] = mounted.buttons;
    saveBtn.click();
    mounted.sent[mounted.sent.length - 1].callback({ status: 'failed' });
    labels.failed = saveBtn.textContent;
  }
  return labels;
}

// ---------------------------------------------------------------------------
// COPY key surface
// ---------------------------------------------------------------------------

test('all eight COPY tables declare the same key set', () => {
  const TrainerCapture = require(SHARED_PATH);
  const expected = Object.keys(TrainerCapture.COPY.en).sort();
  assert.ok(expected.length > 0, 'the COPY table must not be empty');
  for (const locale of SUPPORTED_LOCALES) {
    assert.deepEqual(
      Object.keys(TrainerCapture.COPY[locale]).sort(),
      expected,
      `${locale} must declare exactly the English key set`,
    );
  }
});

test('every COPY key is referenced by browser-extension production code', () => {
  const TrainerCapture = require(SHARED_PATH);
  const corpus = buildProductionCorpus();
  const unreferenced = Object.keys(TrainerCapture.COPY.en).filter(
    (key) => !referencePattern(key).test(corpus),
  );
  assert.deepEqual(
    unreferenced,
    [],
    'these COPY keys are translated into eight languages but read by nobody',
  );
});

test('the COPY table scan ignores the gitignored build mirrors', () => {
  const files = collectProductionFiles(BROWSER_EXT_DIR).map((file) =>
    path.relative(REPO_ROOT, file),
  );
  assert.ok(
    !files.some((file) => file.split(path.sep).includes('browser-capture')),
    'the packaged browser-capture mirror must not be scanned',
  );
  assert.ok(
    !files.some((file) => file.split(path.sep).includes('sidepanel')),
    'the compiled sidepanel bundle must not be scanned',
  );
  assert.ok(files.length >= 5, `expected the real extension sources, got ${files.length} files`);
});

// ---------------------------------------------------------------------------
// Export surface
// ---------------------------------------------------------------------------

test('retired names are no longer on the export surface', () => {
  const TrainerCapture = require(SHARED_PATH);
  for (const name of RETIRED_EXPORTS) {
    assert.equal(
      name in TrainerCapture,
      false,
      `${name} has no reader and must not stay exported`,
    );
  }
});

test('every exported name is read by production code or by the test suite', () => {
  const names = readExportedNames();
  assert.ok(names.length > 50, `expected the full export block, got ${names.length}`);
  const corpus = `${buildProductionCorpus()}\n${collectTestCorpus()}`;
  const unreferenced = names.filter((name) => !referencePattern(name).test(corpus));
  assert.deepEqual(unreferenced, [], 'these exports are read by nobody');
});

// ---------------------------------------------------------------------------
// PDF float bar (its own inline eight-language table)
// ---------------------------------------------------------------------------

test('the PDF float bar renders the locale that matches the browser language', () => {
  for (const locale of SUPPORTED_LOCALES) {
    for (const tag of PDF_FLOAT_TAGS[locale]) {
      const mounted = mountPdfFloat(tag);
      assert.equal(mounted.buttons.length, 3, `${tag} must mount Save, Ask, and Screenshot buttons`);
      const [saveBtn, askBtn, snapBtn] = mounted.buttons;
      assert.equal(saveBtn.textContent, PDF_FLOAT_PINNED[locale].idle, `${tag} idle label`);
      assert.equal(askBtn.textContent, PDF_FLOAT_PINNED[locale].ask, `${tag} ask label`);
      assert.ok(snapBtn.textContent, `${tag} screenshot label`);
    }
  }
});

test('the PDF float bar falls back to English for an unknown language', () => {
  for (const tag of ['sv-SE', 'it', 'xx-YY', '']) {
    const mounted = mountPdfFloat(tag);
    const [saveBtn, askBtn] = mounted.buttons;
    assert.equal(saveBtn.textContent, PDF_FLOAT_EN.idle, `${tag} must fall back to English`);
    assert.equal(askBtn.textContent, PDF_FLOAT_EN.ask, `${tag} must fall back to English`);
  }
});

test('the PDF float bar tooltips and fallback follow the resolved locale', () => {
  for (const locale of SUPPORTED_LOCALES) {
    const mounted = mountPdfFloat(PDF_FLOAT_TAGS[locale][0]);
    const [saveBtn, askBtn] = mounted.buttons;
    assert.ok(saveBtn.title.length > 0, `${locale} needs a save tooltip`);
    assert.ok(askBtn.title.length > 0, `${locale} needs an ask tooltip`);
    assert.equal(saveBtn.getAttribute('aria-label'), saveBtn.title);

    askBtn.click();
    const pending = mounted.sent[mounted.sent.length - 1];
    assert.equal(pending.message.type, 'trainer:open-ask-panel');
    pending.callback({ ok: false, message: 'gesture lost' });
    assert.equal(askBtn.textContent, PDF_FLOAT_PINNED[locale].askFallback, `${locale} fallback label`);
    mounted.timers[mounted.timers.length - 1]();
    assert.equal(askBtn.textContent, PDF_FLOAT_PINNED[locale].ask, `${locale} ask label resets`);
  }
});

test('the PDF float bar shows all eleven labels of the resolved locale', () => {
  const english = renderLabels('en-US');
  assert.deepEqual(english, PDF_FLOAT_EN, 'the English table must stay pinned');
  for (const locale of SUPPORTED_LOCALES) {
    const labels = renderLabels(PDF_FLOAT_TAGS[locale][0]);
    assert.deepEqual(Object.keys(labels).sort(), PDF_FLOAT_KEYS.slice().sort());
    for (const key of PDF_FLOAT_KEYS) {
      assert.ok(
        typeof labels[key] === 'string' && labels[key].trim().length > 0,
        `${locale}.${key} must render a non-empty label`,
      );
      if (locale !== 'en') {
        assert.notEqual(
          labels[key],
          english[key],
          `${locale}.${key} must be translated, not the English label`,
        );
      }
    }
  }
});

test('the PDF float bar reports every capture outcome in the resolved locale', () => {
  for (const locale of SUPPORTED_LOCALES) {
    const tag = PDF_FLOAT_TAGS[locale][0];
    const ok = settleSave(tag, { status: 'ok' });
    assert.equal(ok.saveBtn.disabled, true, `${locale} ok must lock the button`);

    const duplicated = settleSave(tag, { status: 'duplicated' });
    assert.equal(duplicated.saveBtn.disabled, true, `${locale} duplicated must lock the button`);

    const queued = settleSave(tag, { status: 'queued' });
    assert.equal(queued.saveBtn.disabled, false, `${locale} queued must stay retryable`);

    const unpaired = settleSave(tag, { status: 'unpaired' });
    assert.equal(unpaired.saveBtn.disabled, false, `${locale} unpaired must stay retryable`);

    const failed = settleSave(tag, { status: 'failed' });
    assert.equal(failed.saveBtn.disabled, false, `${locale} failed must stay retryable`);

    const broken = settleSave(tag, null, true);
    assert.equal(broken.saveBtn.disabled, false, `${locale} transport failure must stay retryable`);
  }
});

test('the PDF float bar shows a pending label while the capture is in flight', () => {
  for (const locale of SUPPORTED_LOCALES) {
    const mounted = mountPdfFloat(PDF_FLOAT_TAGS[locale][0]);
    const [saveBtn] = mounted.buttons;
    saveBtn.click();
    assert.ok(
      saveBtn.textContent.length > 0 && saveBtn.textContent !== PDF_FLOAT_PINNED[locale].idle,
      `${locale} must show a pending label while saving`,
    );
    mounted.sent[mounted.sent.length - 1].callback({ status: 'ok' });
  }
});
