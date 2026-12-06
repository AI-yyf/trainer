'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const Module = require('node:module');

const { createDomWorld, React } = require('./helpers/webviewDomWorld');
const { loadWebviewModule } = require('./helpers/loadWebviewModule');

/**
 * Accessibility and correctness semantics for the settings surfaces.
 *
 * Each of these defects is invisible in the rendered pixels: a button that
 * claims to be a list item, a disclosure that unmounts the control holding
 * focus, a "+" with no name, a label on a box that cannot carry one, a list
 * that reports no items, a count that is hidden from the reader, a dirty
 * marker that reads as "middle dot", a tick that is only a picture, and a
 * status request that goes out again on every unrelated re-render.
 *
 * The tests drive the real components with real events wherever a component
 * can stand on its own. The provider bar is built from the whole settings
 * sheet state, so its structure is checked against the source instead — with
 * the TypeScript parser, not with a regular expression.
 */

const h = React.createElement;

const repoRoot = path.resolve(__dirname, '..', '..');
const webviewRoot = path.join(repoRoot, 'extension', 'webview');
const webviewRequire = Module.createRequire(path.join(webviewRoot, 'package.json'));
const ts = webviewRequire('typescript');

const SPEED_TEST_FILE = path.join(
  webviewRoot,
  'src',
  'components',
  'settings',
  'ProviderEndpointSpeedTest.tsx',
);
// The phrase lookup itself lives in the copy segment, not in the panel.
const SPEED_TEST_COPY_FILE = path.join(
  webviewRoot,
  'src',
  'lib',
  'i18n',
  'segments',
  'speedTestCopy.ts',
);
const CONNECTION_NODES_FILE = path.join(
  webviewRoot,
  'src',
  'components',
  'settings',
  'useCoachSettingsConnectionNodes.tsx',
);
const PROVIDER_DIRECTORY_FILE = path.join(
  webviewRoot,
  'src',
  'components',
  'settings',
  'ProviderTemplateDirectory.tsx',
);

function world(t, options) {
  const created = createDomWorld(options);
  t.after(async () => {
    await created.flush();
    created.restore();
  });
  return created;
}

/* ------------------------------------------------------------------ *
 * Source inspection (TypeScript AST, not regular expressions)
 * ------------------------------------------------------------------ */

function parseTsx(file) {
  const text = fs.readFileSync(file, 'utf8');
  return ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
}

function jsxElements(sourceFile) {
  const elements = [];
  const visit = (node) => {
    if (ts.isJsxElement(node)) {
      elements.push(node);
    }
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
  return elements;
}

function tagNameOf(element, sourceFile) {
  return element.openingElement.tagName.getText(sourceFile);
}

/** Attribute name → initializer text (`"list"`, `{profile.isActive}`, null). */
function attributesOf(element, sourceFile) {
  const attributes = new Map();
  for (const property of element.openingElement.attributes.properties) {
    if (!ts.isJsxAttribute(property)) {
      continue;
    }
    const initializer = property.initializer;
    attributes.set(
      property.name.getText(sourceFile),
      initializer ? initializer.getText(sourceFile) : null,
    );
  }
  return attributes;
}

/** The literal value of an attribute, with JSX quotes stripped. */
function literalValue(attributes, name) {
  const raw = attributes.get(name);
  if (raw === null || raw === undefined) {
    return null;
  }
  const trimmed = raw.trim();
  if (trimmed.startsWith('"') && trimmed.endsWith('"')) {
    return trimmed.slice(1, -1);
  }
  if (trimmed.startsWith("'") && trimmed.endsWith("'")) {
    return trimmed.slice(1, -1);
  }
  return trimmed;
}

function hasAttribute(attributes, name) {
  return attributes.has(name);
}

/** The elements a JSX element holds directly, through expression containers. */
function directChildElements(element) {
  const found = [];
  const descend = (node) => {
    if (!node) {
      return;
    }
    if (ts.isJsxElement(node)) {
      found.push(node);
      return;
    }
    if (ts.isParenthesizedExpression(node)) {
      descend(node.expression);
      return;
    }
    if (ts.isArrowFunction(node)) {
      descend(node.body);
      return;
    }
    if (ts.isBlock(node)) {
      node.statements.forEach(descend);
      return;
    }
    if (ts.isCallExpression(node)) {
      node.arguments.forEach(descend);
      return;
    }
    if (ts.isConditionalExpression(node)) {
      descend(node.whenTrue);
      descend(node.whenFalse);
      return;
    }
    if (ts.isBinaryExpression(node)) {
      descend(node.left);
      descend(node.right);
      return;
    }
  };
  for (const child of element.children) {
    if (ts.isJsxElement(child)) {
      found.push(child);
      continue;
    }
    if (ts.isJsxExpression(child)) {
      descend(child.expression);
    }
  }
  return found;
}

function isComponentTag(tag) {
  return /^[A-Z]/.test(tag);
}

/* ------------------------------------------------------------------ *
 * S1 — the provider profile buttons
 * ------------------------------------------------------------------ */

test('a provider profile is a list item, and the button inside it keeps its own state', () => {
  const sourceFile = parseTsx(CONNECTION_NODES_FILE);
  const elements = jsxElements(sourceFile);

  // ARIA in HTML: `listitem` is not an allowed role on <button>, and a
  // browser drops the role — together with the aria-pressed that hangs on
  // it. Which profile is live has to survive that.
  const buttons = elements.filter((element) => tagNameOf(element, sourceFile) === 'button');
  for (const button of buttons) {
    const attributes = attributesOf(button, sourceFile);
    assert.notEqual(
      literalValue(attributes, 'role'),
      'listitem',
      'a button may not claim the listitem role',
    );
  }

  const profileButtons = buttons.filter((button) => {
    const className = literalValue(attributesOf(button, sourceFile), 'className') ?? '';
    return className.includes('settings-provider-profile');
  });
  assert.ok(profileButtons.length > 0, 'the provider bar renders profile buttons');
  for (const button of profileButtons) {
    const attributes = attributesOf(button, sourceFile);
    assert.ok(
      hasAttribute(attributes, 'aria-pressed'),
      'the button says whether its profile is the live one',
    );
    assert.equal(
      literalValue(attributes, 'role'),
      null,
      'the role belongs to the wrapper, not to the button',
    );
  }

  // The list that holds them must hold list items.
  const lists = elements.filter(
    (element) => literalValue(attributesOf(element, sourceFile), 'role') === 'list',
  );
  assert.ok(lists.length > 0, 'the provider bar renders a list');
  for (const list of lists) {
    for (const child of directChildElements(list)) {
      const tag = tagNameOf(child, sourceFile);
      if (isComponentTag(tag)) {
        // A component child is trusted to render its own role.
        continue;
      }
      assert.equal(
        literalValue(attributesOf(child, sourceFile), 'role'),
        'listitem',
        `a list holds list items, not bare <${tag}>`,
      );
    }
  }
});

/* ------------------------------------------------------------------ *
 * S4 — a label on a box that cannot carry one
 * ------------------------------------------------------------------ */

test('every container that names itself has a role that can hold the name', () => {
  const sourceFile = parseTsx(CONNECTION_NODES_FILE);
  const elements = jsxElements(sourceFile);

  const named = elements.filter((element) => {
    const attributes = attributesOf(element, sourceFile);
    if (!hasAttribute(attributes, 'aria-label')) {
      return false;
    }
    // A generic box cannot be named: the browser drops the label.
    const role = literalValue(attributes, 'role');
    if (role !== null && role !== 'generic') {
      return false;
    }
    // A button or a field carries a role of its own already.
    const tag = tagNameOf(element, sourceFile);
    return tag === 'div' || tag === 'span';
  });
  assert.deepEqual(
    named.map((element) => literalValue(attributesOf(element, sourceFile), 'className')),
    [],
    'a named container needs a role that can carry the name',
  );

  for (const className of ['settings-provider-bar__content', 'settings-setup-checks']) {
    const container = elements.find((element) => {
      const value = literalValue(attributesOf(element, sourceFile), 'className') ?? '';
      return value.includes(className);
    });
    assert.ok(container, `the ${className} container is rendered`);
    assert.equal(
      literalValue(attributesOf(container, sourceFile), 'role'),
      'group',
      `${className} names itself, so it needs a role that can carry the name`,
    );
  }
});

/* ------------------------------------------------------------------ *
 * S8 — the template directory list
 * ------------------------------------------------------------------ */

test('the template directory reports its templates as items of a list', () => {
  const sourceFile = parseTsx(PROVIDER_DIRECTORY_FILE);
  const elements = jsxElements(sourceFile);

  const directory = elements.find((element) => {
    const value = literalValue(attributesOf(element, sourceFile), 'className') ?? '';
    return value.includes('settings-provider-directory__group');
  });
  assert.ok(directory, 'the provider directory renders its groups');

  const lists = directChildElements(directory).filter(
    (element) => literalValue(attributesOf(element, sourceFile), 'role') === 'list',
  );
  assert.ok(lists.length > 0, 'a group holds a list of templates');

  for (const list of lists) {
    const items = directChildElements(list);
    assert.ok(items.length > 0, 'the list holds the templates of its group');
    for (const item of items) {
      assert.equal(
        literalValue(attributesOf(item, sourceFile), 'role'),
        'listitem',
        'a template is an item of the list, not a bare button inside it',
      );
      const buttons = directChildElements(item).filter(
        (element) => tagNameOf(element, sourceFile) === 'button',
      );
      assert.equal(buttons.length, 1, 'the item holds the template button');
    }
  }
});

/* ------------------------------------------------------------------ *
 * S9 — the count in the directory heading
 * ------------------------------------------------------------------ */

test('the count of templates in a group heading is read out', () => {
  const sourceFile = parseTsx(PROVIDER_DIRECTORY_FILE);
  const elements = jsxElements(sourceFile);

  const heading = elements.find((element) => {
    const value = literalValue(attributesOf(element, sourceFile), 'className') ?? '';
    return value.includes('settings-provider-directory__heading');
  });
  assert.ok(heading, 'the directory renders a heading per group');

  const counts = directChildElements(heading).filter((element) => {
    const value = literalValue(attributesOf(element, sourceFile), 'className') ?? '';
    return value.includes('settings-section-count');
  });
  assert.equal(counts.length, 1, 'the heading carries the number of templates');
  assert.equal(
    literalValue(attributesOf(counts[0], sourceFile), 'aria-hidden'),
    null,
    'the count is part of what the group heading says',
  );
});

/* ------------------------------------------------------------------ *
 * S2 — the speed test disclosure keeps the focus
 * ------------------------------------------------------------------ */

function speedTestProps(overrides = {}) {
  return {
    language: 'en-US',
    baseUrl: 'https://api.example.com',
    results: [],
    pending: false,
    onRun: () => {},
    onAdopt: () => {},
    ...overrides,
  };
}

test('opening the speed test keeps the focus on the control that opened it', (t) => {
  const dom = world(t);
  const { ProviderEndpointSpeedTest } = loadWebviewModule(
    'components/settings/ProviderEndpointSpeedTest.tsx',
  );

  dom.mount(h(ProviderEndpointSpeedTest, speedTestProps()));

  const trigger = dom.document.querySelector('.settings-endpoint-speed button');
  assert.ok(trigger, 'the speed test starts folded away');
  assert.equal(
    trigger.getAttribute('aria-expanded'),
    'false',
    'the trigger says the panel is closed',
  );

  trigger.focus();
  assert.equal(dom.activeElement(), trigger, 'the trigger holds the focus');

  dom.click(trigger);

  const openTrigger = dom.document.querySelector('.settings-endpoint-speed button');
  assert.ok(openTrigger, 'the panel is open');
  assert.equal(
    openTrigger.getAttribute('aria-expanded'),
    'true',
    'the trigger says the panel is open',
  );
  assert.equal(
    dom.activeElement(),
    openTrigger,
    'the control that opened the panel is still the one holding the focus',
  );
  assert.ok(
    dom.activeElement().isConnected,
    'the focused control is still in the document',
  );
});

test('the speed test panel still offers exactly one named field', (t) => {
  const dom = world(t);
  const { ProviderEndpointSpeedTest } = loadWebviewModule(
    'components/settings/ProviderEndpointSpeedTest.tsx',
  );

  dom.mount(h(ProviderEndpointSpeedTest, speedTestProps()));
  dom.click(dom.document.querySelector('.settings-endpoint-speed button'));

  const fields = Array.from(dom.document.querySelectorAll('input, textarea, select'));
  assert.equal(fields.length, 1, 'the panel offers one field: another endpoint to time');
  assert.ok(
    fields[0].getAttribute('aria-label'),
    'the field carries a name of its own',
  );
});

/* ------------------------------------------------------------------ *
 * S3 — the "+" button
 * ------------------------------------------------------------------ */

test('the speed test add button is named, and not with the name of the field beside it', (t) => {
  const dom = world(t);
  const { ProviderEndpointSpeedTest } = loadWebviewModule(
    'components/settings/ProviderEndpointSpeedTest.tsx',
  );

  dom.mount(h(ProviderEndpointSpeedTest, speedTestProps()));
  dom.click(dom.document.querySelector('.settings-endpoint-speed button'));

  const field = dom.document.querySelector('.settings-endpoint-speed__actions input');
  assert.ok(field, 'the panel offers a field for another endpoint');

  const addButton = Array.from(
    dom.document.querySelectorAll('.settings-endpoint-speed__actions button'),
  ).find((button) => button.textContent.trim() === '+');
  assert.ok(addButton, 'the panel offers an add button');

  const name = addButton.getAttribute('aria-label');
  assert.ok(name && name.trim(), 'the add button carries a name');
  assert.notEqual(
    name,
    field.getAttribute('aria-label'),
    'two controls beside each other must not answer to the same name',
  );
});

/* ------------------------------------------------------------------ *
 * S6 — the speed test copy table
 * ------------------------------------------------------------------ */

test('every speed test phrase exists in all eight languages', () => {
  const { SPEED_TEST_TEXT } = loadWebviewModule('lib/i18n/segments/speedTestCopy.ts');
  const locales = ['zh-CN', 'en-US', 'es-ES', 'fr-FR', 'de-DE', 'ja-JP', 'ko-KR', 'pt-BR'];

  const entries = Object.entries(SPEED_TEST_TEXT);
  assert.ok(entries.length > 0, 'the speed test has phrases');
  for (const [sourceKey, table] of entries) {
    for (const locale of locales) {
      assert.ok(
        typeof table[locale] === 'string' && table[locale].trim(),
        `"${sourceKey}" is missing its ${locale} text`,
      );
    }
  }
});

test('a speed test phrase is found by its role, not by its position in the table', () => {
  const { SPEED_TEST_SOURCE_KEYS, SPEED_TEST_TEXT, speedTestCopy } = loadWebviewModule(
    'lib/i18n/segments/speedTestCopy.ts',
  );

  const roles = Object.keys(SPEED_TEST_SOURCE_KEYS);
  assert.ok(roles.length > 0, 'the roles of the phrases are named');

  const sourceKeys = roles.map((role) => SPEED_TEST_SOURCE_KEYS[role]);
  assert.equal(
    new Set(sourceKeys).size,
    sourceKeys.length,
    'two roles may not share one phrase',
  );
  for (const sourceKey of sourceKeys) {
    assert.ok(
      SPEED_TEST_TEXT[sourceKey],
      `"${sourceKey}" is a phrase the table holds`,
    );
  }

  // The mapping is pinned: a phrase is what its role says it is.
  assert.equal(speedTestCopy('zh-CN', 'label'), '⚡ 端点测速');
  assert.equal(speedTestCopy('zh-CN', 'detail'), '对服务地址做一次轻量测速(不消耗模型额度)。点结果行直接采用该地址。');
  assert.equal(speedTestCopy('zh-CN', 'addPlaceholder'), '再添加一个端点地址(可选)');
  assert.equal(speedTestCopy('zh-CN', 'add'), '添加端点');
  assert.equal(speedTestCopy('zh-CN', 'run'), '开始测速');
  assert.equal(speedTestCopy('zh-CN', 'running'), '测速中…');
  assert.equal(speedTestCopy('zh-CN', 'adoptFastest'), '采用最快端点');
  assert.equal(speedTestCopy('zh-CN', 'selected'), '当前');
  assert.equal(speedTestCopy('zh-CN', 'collapse'), '收起');
  assert.equal(speedTestCopy('en-US', 'collapse'), 'Collapse');
  assert.equal(speedTestCopy('en-US', 'run'), 'Run speed test');

  // The new phrase reads as the add button's name in every language.
  for (const locale of ['zh-CN', 'en-US', 'es-ES', 'fr-FR', 'de-DE', 'ja-JP', 'ko-KR', 'pt-BR']) {
    assert.equal(
      speedTestCopy(locale, 'add'),
      SPEED_TEST_TEXT[SPEED_TEST_SOURCE_KEYS.add][locale],
      'the add phrase resolves through the table in every language',
    );
  }
});

test('the speed test panel does not read its phrases by their position in the table', () => {
  // The lookup moved out of the panel into the copy segment, so the guard has
  // to read both files: a positional lookup anywhere in the chain is the bug.
  const sources = [
    fs.readFileSync(SPEED_TEST_COPY_FILE, 'utf8'),
    fs.readFileSync(SPEED_TEST_FILE, 'utf8'),
  ];
  for (const source of sources) {
    assert.doesNotMatch(
      source,
      /Object\.keys\(SPEED_TEST_TEXT\)/,
      'reading the table by its key order makes a new phrase shift every other one',
    );
    assert.doesNotMatch(
      source,
      /zhByIndex/,
      'a second copy of the Chinese phrases can drift away from the table',
    );
  }
  assert.match(
    sources[0],
    /speedTestCopy/,
    'the panel asks for a phrase by its role',
  );
});

/* ------------------------------------------------------------------ *
 * S10 — the dirty marker in the settings index
 * ------------------------------------------------------------------ */

test('a section with unsaved changes says so in words', (t) => {
  const dom = world(t);
  const { SettingsIndex } = loadWebviewModule('components/settings/SettingsLayout.tsx');

  const items = [
    { id: 'connection', label: 'Connection', dirty: true, dirtyLabel: 'Unsaved changes' },
    { id: 'teaching', label: 'Teaching', dirty: false },
  ];

  dom.mount(h(SettingsIndex, { title: 'Settings', items, onSelect: () => {} }));

  const connection = dom.document.querySelector('[data-settings-category="connection"]');
  assert.ok(connection, 'the index lists the connection section');
  assert.match(
    connection.textContent,
    /Unsaved changes/,
    'the reader hears what the dot means',
  );
  const hidden = connection.querySelector('.sr-only');
  assert.ok(hidden, 'the words are hidden from the eye, not from the reader');
  assert.equal(hidden.textContent, 'Unsaved changes');

  const teaching = dom.document.querySelector('[data-settings-category="teaching"]');
  assert.ok(teaching, 'the index lists the teaching section');
  assert.doesNotMatch(
    teaching.textContent,
    /Unsaved changes/,
    'a section that is not dirty says nothing about it',
  );
});

/* ------------------------------------------------------------------ *
 * S11 — the quick setup steps
 * ------------------------------------------------------------------ */

test('a finished quick setup step says that it is finished', (t) => {
  const dom = world(t);
  const { ProviderQuickSetup } = loadWebviewModule('components/settings/ProviderQuickSetup.tsx');

  const draft = { name: 'local', baseUrl: 'https://api.example.com', model: '', apiKey: '' };
  dom.mount(
    h(ProviderQuickSetup, {
      language: 'en-US',
      draft,
      hasStoredApiKey: false,
      trusted: false,
      busy: false,
      onDraftChange: () => {},
      onSave: () => {},
    }),
  );

  const baseUrlField = dom.document.querySelector('input[type="text"]');
  assert.ok(baseUrlField, 'the first step asks for the service address');

  const describedBy = baseUrlField.getAttribute('aria-describedby');
  assert.ok(describedBy, 'a finished step describes itself');
  const description = dom.document.getElementById(describedBy);
  assert.ok(description, 'the description exists');
  assert.equal(description.textContent.trim(), 'Done', 'in the language of the panel');
  assert.ok(
    description.classList.contains('sr-only'),
    'the words stay out of the way of the eye',
  );
  assert.doesNotMatch(
    baseUrlField.closest('label').textContent,
    /Done/,
    'the state of the step is a description, not part of the name of the field',
  );

  // The tick is a picture; the words behind it are what a reader gets.
  const ticks = dom.document.querySelectorAll('.settings-quick-setup__done');
  assert.equal(ticks.length, 1, 'only the finished step is ticked');
  assert.equal(ticks[0].getAttribute('aria-hidden'), 'true', 'the tick itself stays a picture');
});

test('a quick setup step that is not finished says nothing about being finished', (t) => {
  const dom = world(t);
  const { ProviderQuickSetup } = loadWebviewModule('components/settings/ProviderQuickSetup.tsx');

  dom.mount(
    h(ProviderQuickSetup, {
      language: 'en-US',
      draft: { name: 'local', baseUrl: '', model: '', apiKey: '' },
      hasStoredApiKey: false,
      trusted: false,
      busy: false,
      onDraftChange: () => {},
      onSave: () => {},
    }),
  );

  const baseUrlField = dom.document.querySelector('input[type="text"]');
  assert.equal(
    baseUrlField.getAttribute('aria-describedby'),
    null,
    'an unfinished step has no completion to describe',
  );
  assert.equal(
    dom.document.querySelectorAll('.settings-quick-setup__done').length,
    0,
    'and no tick beside it',
  );
});

/* ------------------------------------------------------------------ *
 * S12 — the telemetry status request
 * ------------------------------------------------------------------ */

test('the telemetry status is asked for once, not on every re-render', (t) => {
  const dom = world(t);
  const { TelemetryOptInPanel } = loadWebviewModule('components/settings/TelemetryOptInPanel.tsx');

  const requests = [];
  // The view state hands out a fresh callback on every render.
  const refresh = () => requests.push('refresh');

  const mounted = dom.mount(
    h(TelemetryOptInPanel, {
      language: 'en-US',
      connectionState: 'connected',
      telemetryOptIn: undefined,
      onTelemetryStatusRefresh: refresh,
    }),
  );
  assert.equal(requests.length, 1, 'the status is asked for when the sidecar is up');

  mounted.rerender(
    h(TelemetryOptInPanel, {
      language: 'en-US',
      connectionState: 'connected',
      telemetryOptIn: undefined,
      onTelemetryStatusRefresh: () => refresh(),
    }),
  );
  assert.equal(
    requests.length,
    1,
    'an unrelated re-render does not ask for the status again',
  );
});

/* ------------------------------------------------------------------ *
 * S14 — Preferences headings, browser wizard disclosure, answer style,
 *       zh-CN placeholder, and jargon-free Resources submit aria-label
 * ------------------------------------------------------------------ */

function minimalPreferencesController(language = 'zh-CN') {
  return {
    language,
    nextReviewDue: undefined,
    onResetDefaults: () => {},
    backendConnectionState: 'connected',
    telemetryOptIn: false,
    themePreference: 'system',
    learningSurfaceAlignment: 'left',
    onThemePreferenceChange: () => {},
    onLearningSurfaceAlignmentChange: () => {},
    onLanguageChange: () => {},
    onCoachDefaultsChange: () => {},
    onTelemetryOptInChange: () => {},
    onTelemetryStatusRefresh: () => {},
    onRefreshMemory: () => {},
    copy: {
      language: '语言',
      theme: '主题',
      system: '跟随系统',
      light: '浅色',
      dark: '深色',
      memoryScope: '记忆范围',
      memoryScopeProject: '当前项目',
      memoryScopePersonal: '个人通用',
      memoryScopeSession: '仅本次会话',
      workingSet: '工作集范围',
      workingSetFocused: '只跟当前任务',
      workingSetBalanced: '兼顾邻近文件',
      workingSetBroad: '允许更宽引用',
      memoryStrategy: '记忆策略',
      rememberDecisions: '架构决策',
      rememberPatterns: '常用模式',
      rememberResources: '参考资料',
      on: '开启',
      off: '关闭',
      reviewStrategy: '复习策略',
      reviewRhythmPace: '提醒强度',
      reviewRhythmReminder: '提醒策略',
      systemActions: '整理当前状态',
      refreshMemory: '刷新当前记忆',
      resetDefaults: '恢复推荐默认',
      runtimeSection: '当前教练运行',
      coachState: '教练判断',
      nextReview: '下次提醒',
      workspaceAdvanced: '高级',
    },
    settingsGlobalCopy: {
      settingsPreferences: '偏好',
      settingsAppearance: '外观',
      settingsMemoryPrivacy: '记忆与隐私',
      settingsAdvancedContext: '高级上下文',
    },
    browserCaptureCopy: {
      title: '浏览器侧边栏与网站登录态',
    },
    browserCookieStatus: null,
    surfaceAlignmentCopy: { label: '内容位置', left: '靠左', right: '靠右' },
    memoryScope: 'personal',
    workingSetMode: 'balanced',
    reviewCadence: 'steady',
    reviewReminderMode: 'due',
    workspaceMemoryToggles: { decisions: true, patterns: true, resources: true },
    localizedCoachStateText: '',
    memoryScopeRuntimeSummary: '',
    reviewCadenceItems: [{ label: '标准', value: 'steady' }],
    reviewReminderItems: [{ label: '到期时', value: 'due' }],
    updateWorkspaceMemoryToggles: () => {},
    advancedSummaryText: '个人通用 · 兼顾邻近文件 · 标准 · 到期时',
    runtimeSummaryText: '',
    coachStateSummaryText: '',
    coachSettingsAutosaveNode: null,
    rememberedRows: [],
    remembersSummary: '',
  };
}

test('Preferences collapses the browser extension wizard by default and keeps focus on the toggle', (t) => {
  const dom = world(t);
  const { PreferencesSettingsSection } = loadWebviewModule(
    'components/settings/sections/TeachingAndPreferencesSection.tsx',
  );

  dom.mount(
    h(PreferencesSettingsSection, {
      controller: minimalPreferencesController('zh-CN'),
      onInstallBrowserCapture: () => {},
      onImportBrowserCookies: () => {},
      onOpenBrowserLoginProfile: () => {},
    }),
  );

  const headingAnchor = dom.document.getElementById('settings-section-preferences-title');
  assert.ok(headingAnchor, 'the Preferences section keeps its aria-labelledby anchor');
  assert.equal(
    headingAnchor.hidden,
    true,
    'the anchor stays hidden so it does not repeat the detail view heading visually',
  );

  const toggle = dom.document.querySelector('[data-testid="settings-preferences-browser-wizard-toggle"]');
  assert.ok(toggle, 'Preferences renders a compact browser wizard disclosure toggle');
  assert.equal(toggle.getAttribute('aria-expanded'), 'false', 'the browser wizard starts collapsed');

  const controlsId = toggle.getAttribute('aria-controls');
  assert.ok(controlsId, 'the toggle points to its controlled panel via aria-controls');
  const panel = dom.document.getElementById(controlsId);
  assert.ok(panel, 'the controlled wizard panel exists');
  assert.equal(panel.hidden, true, 'the wizard panel is hidden by default');

  toggle.focus();
  dom.click(toggle);

  assert.equal(toggle.getAttribute('aria-expanded'), 'true', 'clicking expands the wizard');
  assert.equal(panel.hidden, false, 'expanding reveals the wizard panel');
  assert.equal(dom.activeElement(), toggle, 'focus stays on the disclosure toggle');
  assert.ok(dom.activeElement().isConnected, 'the toggle remains connected in the document');

  dom.click(toggle);
  assert.equal(toggle.getAttribute('aria-expanded'), 'false', 'clicking again collapses the wizard');
  assert.equal(panel.hidden, true, 'collapsing hides the wizard panel again');
});

test('Settings Hub keeps a hidden landmark label instead of duplicating the visible h2 title', () => {
  const settingsViewFile = path.join(
    webviewRoot,
    'src',
    'components',
    'settings',
    'CoachSettingsView.tsx',
  );
  const sourceFile = parseTsx(settingsViewFile);
  const elements = jsxElements(sourceFile);
  const titleNode = elements.find(
    (element) => literalValue(attributesOf(element, sourceFile), 'id') === 'coach-settings-view-title',
  );
  assert.ok(titleNode, 'CoachSettingsView provides the aria-labelledby target');
  assert.notEqual(
    tagNameOf(titleNode, sourceFile),
    'h2',
    'the landmark label is not a duplicate h2 beside SettingsIndex',
  );
  assert.ok(
    hasAttribute(attributesOf(titleNode, sourceFile), 'hidden'),
    'the landmark label stays hidden from visual flow and innerText',
  );
});

test('AdvancedSettingsSection renders Advanced context once rather than repeating it as the section header', (t) => {
  const dom = world(t);
  const { AdvancedSettingsSection } = loadWebviewModule(
    'components/settings/sections/AdvancedSettingsSection.tsx',
  );

  dom.mount(
    h(AdvancedSettingsSection, {
      controller: {
        workspaceId: 'ws-1',
        workspaceControlStatus: undefined,
        provider: { profileId: '' },
        language: 'zh-CN',
        followCurrentFile: true,
        contextDetail: 'balanced',
        onFollowCurrentFileChange: () => {},
        onContextDetailChange: () => {},
        copy: {
          workspaceAdvanced: '高级',
          followCurrentFile: '实时跟随',
          contextMode: '上下文强度',
          on: '开启',
          off: '关闭',
          focused: '聚焦',
          balancedContext: '标准',
          fullContext: '扩展',
        },
        settingsGlobalCopy: {
          settingsAdvancedContext: '高级上下文',
        },
        advancedContextPinned: false,
        setAdvancedContextPinned: () => {},
        usageInsightsPinned: false,
        usageInsights: null,
        usageInsightsError: null,
        usageInsightsLoading: false,
        usageWindowDays: 30,
        loadUsageInsights: () => {},
        handleUsageInsightsToggle: () => {},
        handleUsageWindowChange: () => {},
        answerStyle: 'balanced',
        tuneAdvancedContextKnob: (fn) => fn(),
        contextRows: [],
        attachedContextSummaryText: '',
        contextBehaviorSummary: '实时跟随 · 标准',
      },
    }),
  );

  const sectionTitle = dom.document.getElementById('settings-section-advanced-title');
  assert.ok(sectionTitle, 'the advanced section keeps its header anchor');
  assert.equal(sectionTitle.textContent.trim(), '高级', 'the section header uses Advanced, not Advanced context');

  const matches = (dom.document.body.textContent ?? '').match(/高级上下文/g) ?? [];
  assert.equal(matches.length, 1, '高级上下文 renders once on the Preferences page');
});

test('cold-start context defaults derive the balanced answer style and zh-CN name placeholder is localized', () => {
  const { ANSWER_STYLE_PRESETS, deriveAnswerStylePreset } = loadWebviewModule(
    'components/settings/coachSettingsHelpers.ts',
  );

  const coldStartDefaults = {
    contextDetail: 'balanced',
    includeCurrentFile: true,
    includeSelection: true,
    includeDiagnostics: true,
    includeRelatedFiles: true,
  };
  assert.deepEqual(ANSWER_STYLE_PRESETS.balanced, coldStartDefaults);
  assert.equal(deriveAnswerStylePreset(coldStartDefaults), 'balanced');
  assert.equal(
    deriveAnswerStylePreset({ ...coldStartDefaults, includeRelatedFiles: false }),
    'custom',
  );
  assert.equal(deriveAnswerStylePreset(ANSWER_STYLE_PRESETS.simple), 'simple');
  assert.equal(deriveAnswerStylePreset(ANSWER_STYLE_PRESETS.deep), 'deep');

  const { IDENTITY_MEMORY_COPY } = loadWebviewModule('components/settings/identityMemoryCopy.ts');
  const locales = ['zh-CN', 'en-US', 'es-ES', 'fr-FR', 'de-DE', 'ja-JP', 'ko-KR', 'pt-BR'];
  for (const locale of locales) {
    assert.ok(
      typeof IDENTITY_MEMORY_COPY[locale]?.namePlaceholder === 'string' &&
        IDENTITY_MEMORY_COPY[locale].namePlaceholder.trim().length > 0,
      `namePlaceholder must exist for ${locale}`,
    );
  }
  assert.doesNotMatch(
    IDENTITY_MEMORY_COPY['zh-CN'].namePlaceholder,
    /Alex/,
    'zh-CN name placeholder uses natural Chinese instead of an English example name',
  );
});

test('Resources submit aria-label removes internal 转卡 jargon across all eight locales', () => {
  const { APP_UI_TEXT } = loadWebviewModule('lib/i18n/appUiCopy.ts');
  const key = '发送资料提问或内容调整请求';
  assert.ok(APP_UI_TEXT[key], 'new Resources submit aria-label exists in APP_UI_TEXT');
  for (const locale of ['en-US', 'es-ES', 'fr-FR', 'de-DE', 'ja-JP', 'ko-KR', 'pt-BR']) {
    assert.ok(
      typeof APP_UI_TEXT[key][locale] === 'string' && APP_UI_TEXT[key][locale].trim().length > 0,
      `Resources submit aria-label is localized for ${locale}`,
    );
  }
  assert.equal(
    Object.keys(APP_UI_TEXT).some((entry) => entry.includes('转卡')),
    false,
    'APP_UI_TEXT no longer retains internal 转卡 jargon',
  );

  const rendererSource = fs.readFileSync(
    path.join(webviewRoot, 'src', 'app', 'useWorkbenchSurfaceRenderers.tsx'),
    'utf8',
  );
  assert.equal(rendererSource.includes('转卡'), false, 'useWorkbenchSurfaceRenderers drops 转卡');
  assert.ok(rendererSource.includes(key), 'useWorkbenchSurfaceRenderers uses the clean aria-label key');
});
