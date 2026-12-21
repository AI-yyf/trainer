'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const Module = require('node:module');

const { createDomWorld, React } = require('./helpers/webviewDomWorld');
const { loadWebviewModule } = require('./helpers/loadWebviewModule');

/**
 * Two settings surfaces that looked finished and were not.
 *
 * The quick setup carried a whole connected branch: a summary line, a
 * "change" button that opened it again, a "collapse" button that closed it.
 * None of it could ever be seen. The panel only shows the quick setup while
 * the provider is *not* configured, and a provider that is not configured is
 * exactly the provider the coach cannot send to — so the branch was told
 * "not connected" every time, and the branch it guarded was never taken.
 * Twenty-five lines and three copy keys in eight languages guarded a door
 * that had no other key.
 *
 * The daily activity grid painted its cells from an inline style object:
 * a corner, a box and a gap written as bare numbers, beside colours that
 * did come from tokens. Inline paint cannot be taken over by the
 * forced-colors rules, so the edge that keeps an active day apart from an
 * idle one was painted where the system could not reach it.
 *
 * The tests below check both: the dead branch is gone (the props that fed
 * it, the code that used them and the copy they printed), and the grid is
 * painted by the stylesheet, with the edge the system keeps named in the
 * forced-colors block.
 */

const h = React.createElement;

const repoRoot = path.resolve(__dirname, '..', '..');
const webviewRoot = path.join(repoRoot, 'extension', 'webview');
const webviewRequire = Module.createRequire(path.join(webviewRoot, 'package.json'));
const ts = webviewRequire('typescript');

const QUICK_SETUP_FILE = path.join(
  webviewRoot,
  'src',
  'components',
  'settings',
  'ProviderQuickSetup.tsx',
);
const CONNECTION_SECTION_FILE = path.join(
  webviewRoot,
  'src',
  'components',
  'settings',
  'sections',
  'ConnectionSettingsSection.tsx',
);
const ADVANCED_SECTION_FILE = path.join(
  webviewRoot,
  'src',
  'components',
  'settings',
  'sections',
  'AdvancedSettingsSection.tsx',
);
const SETTINGS_SECTION_CSS = path.join(
  webviewRoot,
  'src',
  'styles',
  'features',
  'settings',
  'settings-sections.css',
);
const FORCED_COLORS_CSS = path.join(
  webviewRoot,
  'src',
  'styles',
  'tokens',
  'forced-colors.css',
);

/** The copy the removed branch printed. */
const DEAD_COPY_KEYS = ['connectedLine', 'change', 'collapse'];
/** The props the removed branch read. */
const DEAD_PROPS = ['savedBaseUrl', 'savedModel', 'connected'];

function world(t) {
  const created = createDomWorld();
  t.after(async () => {
    await created.flush();
    created.restore();
  });
  return created;
}

function parseTsx(file) {
  const text = fs.readFileSync(file, 'utf8');
  return ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
}

/** Every name a variable declaration binds, anywhere in the file. */
function declaredNames(sourceFile) {
  const names = new Set();
  const visit = (node) => {
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name)) {
      names.add(node.name.text);
    }
    if (ts.isParameter(node) && ts.isIdentifier(node.name)) {
      names.add(node.name.text);
    }
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
  return names;
}

/** The members of the one interface the file declares. */
function interfaceMembers(sourceFile, name) {
  const found = [];
  const visit = (node) => {
    if (ts.isInterfaceDeclaration(node) && node.name.text === name) {
      for (const member of node.members) {
        if (ts.isPropertySignature(member) && member.name) {
          found.push(member.name.getText(sourceFile));
        }
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
  return found;
}

/** `<Foo />` and `<Foo></Foo>` are two node kinds in the TypeScript AST. */
function isJsxElementLike(node) {
  return ts.isJsxElement(node) || ts.isJsxSelfClosingElement(node);
}

/** The tag name of either kind of JSX element. */
function jsxTagOf(node) {
  return ts.isJsxSelfClosingElement(node) ? node.tagName : node.openingElement.tagName;
}

/** The attribute nodes of either kind of JSX element. */
function jsxAttributesOf(node) {
  return ts.isJsxSelfClosingElement(node) ? node.attributes : node.openingElement.attributes;
}

/** The attribute names given to one JSX element, e.g. `savedBaseUrl`. */
function jsxAttributeNames(sourceFile, tagName) {
  const found = [];
  const visit = (node) => {
    if (isJsxElementLike(node)) {
      const tag = jsxTagOf(node).getText(sourceFile);
      if (tag === tagName) {
        for (const property of jsxAttributesOf(node).properties) {
          if (ts.isJsxAttribute(property)) {
            found.push(property.name.getText(sourceFile));
          }
        }
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
  return found;
}

/** The attribute names of every element that carries one named attribute. */
function jsxAttributesOfElementWith(sourceFile, markerAttribute) {
  const found = [];
  const visit = (node) => {
    if (isJsxElementLike(node)) {
      const names = jsxAttributesOf(node).properties
        .filter((property) => ts.isJsxAttribute(property))
        .map((property) => property.name.getText(sourceFile));
      if (names.includes(markerAttribute)) {
        found.push(names);
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
  return found;
}

/** Every class name a JSX element is given, as written in the source. */
function jsxClassNames(sourceFile) {
  const found = [];
  const visit = (node) => {
    if (ts.isJsxAttribute(node) && node.name.text === 'className' && node.initializer) {
      const text = node.initializer.getText(sourceFile);
      const match = text.match(/["'`]([^"'`]*)["'`]/);
      if (match) found.push(match[1]);
    }
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
  return found;
}

/** The rules of a stylesheet, at any nesting depth. */
function cssRules(css) {
  const cleaned = css.replace(/\/\*[\s\S]*?\*\//g, ' ');
  const found = [];
  const stack = [];
  let start = 0;
  for (let index = 0; index < cleaned.length; index += 1) {
    const character = cleaned[index];
    if (character === '{') {
      stack.push({ selector: cleaned.slice(start, index).trim(), bodyStart: index + 1 });
      start = index + 1;
    } else if (character === '}') {
      const frame = stack.pop();
      if (frame) {
        found.push({ selector: frame.selector, body: cleaned.slice(frame.bodyStart, index) });
      }
      start = index + 1;
    }
  }
  return found;
}

function ruleFor(css, selector) {
  return cssRules(css).find((rule) => rule.selector === selector) ?? null;
}

/* ------------------------------------------------------------------ *
 * S5 — the quick setup's connected branch
 * ------------------------------------------------------------------ */

test('the quick setup never shows a connected summary it cannot reach', (t) => {
  const dom = world(t);
  const { ProviderQuickSetup } = loadWebviewModule('components/settings/ProviderQuickSetup.tsx');

  // The props the connected branch used to read are passed on purpose: the
  // component does not take them any more, so nothing can be reached through
  // them.
  dom.mount(
    h(ProviderQuickSetup, {
      language: 'en-US',
      draft: { name: 'local', baseUrl: '', model: '', apiKey: '' },
      savedBaseUrl: 'https://api.example.com',
      savedModel: 'trainer-mock',
      connected: true,
      hasStoredApiKey: false,
      trusted: false,
      busy: false,
      onDraftChange: () => {},
      onSave: () => {},
    }),
  );

  assert.ok(
    dom.document.querySelector('form.settings-quick-setup'),
    'the quick setup is still the form the learner fills in',
  );
  assert.equal(
    dom.document.querySelector('.settings-quick-setup--connected'),
    null,
    'and it is never the collapsed summary the provider state can never produce',
  );

  const buttons = Array.from(dom.document.querySelectorAll('button'));
  const labels = buttons.map((button) => (button.textContent ?? '').trim().toLowerCase());
  for (const key of DEAD_COPY_KEYS) {
    assert.ok(
      !labels.includes(key),
      `the panel prints no "${key}" button: a copy key that no surface can print is dead copy`,
    );
  }
});

test('the quick setup copy table has no key no surface prints', () => {
  const { QUICK_SETUP_COPY } = loadWebviewModule('lib/i18n/segments/settingsInlineText.ts');

  const languages = Object.keys(QUICK_SETUP_COPY);
  assert.equal(languages.length, 8, 'the table still covers eight languages');
  for (const language of languages) {
    for (const key of DEAD_COPY_KEYS) {
      assert.equal(
        QUICK_SETUP_COPY[language][key],
        undefined,
        `${language} still carries the "${key}" string, which nothing prints any more`,
      );
    }
  }
});

test('the quick setup takes no prop it can never be given', () => {
  const sourceFile = parseTsx(QUICK_SETUP_FILE);
  const members = interfaceMembers(sourceFile, 'ProviderQuickSetupProps');

  for (const dead of DEAD_PROPS) {
    assert.ok(
      !members.includes(dead),
      `the props interface still declares "${dead}": the panel only renders while the provider is unconfigured, so it never arrives`,
    );
  }
  assert.deepEqual(
    members.sort(),
    [
      'busy',
      'draft',
      'hasStoredApiKey',
      'language',
      'onDraftChange',
      'onSave',
      'onTrustWindow',
      'trusted',
    ],
    'and the props the panel does use are the ones it is given',
  );
});

test('the quick setup holds no state it can never reach', () => {
  const sourceFile = parseTsx(QUICK_SETUP_FILE);
  const names = declaredNames(sourceFile);

  for (const dead of ['collapsed', 'connectedSummary', 'open', 'savedBaseUrl', 'savedModel', 'connected']) {
    assert.ok(
      !names.has(dead),
      `"${dead}" is still bound in the quick setup: the branch that used it could never be taken`,
    );
  }

  const classes = jsxClassNames(sourceFile);
  assert.ok(
    !classes.includes('settings-quick-setup--connected'),
    'the collapsed summary class is gone with the markup that used it',
  );
});

test('the connection panel calls the quick setup without the dead props', () => {
  const sourceFile = parseTsx(CONNECTION_SECTION_FILE);
  const attributes = jsxAttributeNames(sourceFile, 'ProviderQuickSetup');

  for (const dead of DEAD_PROPS) {
    assert.ok(
      !attributes.includes(dead),
      `the call site still passes "${dead}" to a prop the panel no longer declares`,
    );
  }
});

/* ------------------------------------------------------------------ *
 * S13 — the daily activity grid
 * ------------------------------------------------------------------ */

test('the daily activity cell is painted by the stylesheet, not inline', (t) => {
  const dom = world(t);
  const { UsageActivityGrid } = loadWebviewModule(
    'components/settings/sections/AdvancedSettingsSection.tsx',
  );

  dom.mount(
    h(UsageActivityGrid, {
      language: 'en-US',
      days: [
        { date: '2026-03-04', any_activity: true },
        { date: '2026-03-05', any_activity: false },
      ],
    }),
  );

  const cells = Array.from(dom.document.querySelectorAll('.settings-usage-activity__day'));
  assert.equal(cells.length, 2, 'each day has a cell');
  assert.equal(
    cells[0].getAttribute('data-usage-activity'),
    'active',
    'an active day is marked, so the stylesheet can give it an edge',
  );
  assert.equal(
    cells[1].getAttribute('data-usage-activity'),
    'idle',
    'and an idle day is marked as idle',
  );
  for (const cell of cells) {
    assert.equal(
      cell.getAttribute('style'),
      null,
      'the cell paints nothing inline: an inline style cannot be taken over by the forced-colors rules',
    );
  }
});

test('the daily activity cell takes its size and its corner from tokens', () => {
  const css = fs.readFileSync(SETTINGS_SECTION_CSS, 'utf8');
  const base = ruleFor(css, '.settings-usage-activity__day');
  assert.ok(base, 'the stylesheet paints the day cell');

  assert.match(base.body, /width:\s*var\(--space-2\)/, 'the box is a token wide');
  assert.match(base.body, /height:\s*var\(--space-2\)/, 'and a token high');
  assert.match(base.body, /border-radius:\s*var\(--radius-sm\)/, 'and its corner is a token');
  // The gap is a *half* step, not a whole one. Thirty days at a full
  // `--space-1` gap is 356px and the usage-insights pane is 323px wide in the
  // 420px viewport, so a whole step wraps the strip onto a second row. The
  // geometry gate measures that; this assertion only keeps the value derived
  // from the spacing scale instead of a raw pixel count.
  assert.match(
    base.body,
    /margin-right:\s*calc\(var\(--space-1\)\s*\/\s*2\)/,
    'and the gap between days is half a token step, so a whole month stays one timeline',
  );
  assert.match(base.body, /border:\s*1px solid transparent/, 'an idle day carries no edge');
  assert.match(base.body, /background:\s*var\(--line/, 'and only the line colour');

  const active = ruleFor(css, '.settings-usage-activity__day[data-usage-activity="active"]');
  assert.ok(active, 'the stylesheet paints an active day apart from an idle one');
  assert.match(active.body, /background:\s*var\(--accent\)/, 'an active day is filled');
  assert.match(active.body, /border-color:\s*var\(--fg-1\)/, 'and carries an edge as well');
});

test('the edge the daily activity grid keeps is named in the forced-colors block', () => {
  const css = fs.readFileSync(FORCED_COLORS_CSS, 'utf8');
  const rules = cssRules(css);

  const idle = rules.find((rule) => rule.selector === '.settings-usage-activity__day');
  assert.ok(idle, 'the forced-colors block names the idle edge');
  assert.match(
    idle.body,
    /border-color:\s*transparent/,
    'the idle edge stays invisible, so a system that forced "transparent" to its border colour cannot flatten the two states',
  );

  const active = rules.find(
    (rule) => rule.selector === '.settings-usage-activity__day[data-usage-activity="active"]',
  );
  assert.ok(active, 'the forced-colors block names the active edge');
  assert.match(
    active.body,
    /border-color:\s*CanvasText/,
    'the active edge is one the system keeps, so an active day is still an active day',
  );
});

test('the daily activity cell writes no geometry of its own', () => {
  const sourceFile = parseTsx(ADVANCED_SECTION_FILE);
  const cells = jsxAttributesOfElementWith(sourceFile, 'data-usage-activity');

  assert.equal(cells.length, 1, 'the day cell is one element');
  assert.ok(
    !cells[0].includes('style'),
    'the day cell paints no inline style: the corner, the box and the gap come from the stylesheet',
  );
});
