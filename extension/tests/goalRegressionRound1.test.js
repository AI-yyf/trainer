'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { React } = require('./helpers/webviewDomWorld');
const { renderToStaticMarkup } = require('../webview/node_modules/react-dom/server');
const { loadWebviewModule } = require('./helpers/loadWebviewModule');

const { mapCanonicalSidecarSnapshotToBootstrapData } = loadWebviewModule('../../../shared/src/snapshotMapper.ts');
const { createNeutralBootstrapData } = loadWebviewModule('lib/neutralBootstrap.ts');
const { deriveLearningSummary, sanitizeBogusLearningStep } = loadWebviewModule('lib/learningSummary.ts');
const { PreferencesSettingsSection } = loadWebviewModule('components/settings/sections/TeachingAndPreferencesSection.tsx');

test('BUG-01a: mapCanonicalSidecarSnapshotToBootstrapData does not fabricate English "Continue" nextActionLabel when no task exists', () => {
  const baseline = createNeutralBootstrapData('zh-CN');
  const mapped = mapCanonicalSidecarSnapshotToBootstrapData({}, baseline, { workspaceId: 'ws-empty', previewMode: false });
  assert.equal(mapped.task.nextActionLabel, '');
});

test('BUG-01b: sanitizeBogusLearningStep and deriveLearningSummary scrub cold-start bootstrap placeholders', () => {
  for (const bogus of [
    'The plan has not started yet',
    '计划尚未开始',
    'Save the provider, base URL, model, and API key in Settings.',
    '去设置里保存 provider、base URL、model 和 API key。',
    'Finish the connection first',
    '先完成连接',
    'Continue',
    'Review rhythm: finish one visible move, verify it, then decide whether to expand or revisit.',
  ]) {
    assert.equal(sanitizeBogusLearningStep(bogus), undefined, `expected scrubbed: ${bogus}`);
  }
  const summary = deriveLearningSummary({
    language: 'zh-CN',
    planTitle: 'The plan has not started yet',
    currentStep: 'Save the provider, base URL, model, and API key in Settings.',
    frozen: false,
    dueCount: 0,
  });
  assert.equal(summary.goalTitle, undefined);
  assert.equal(summary.goalStep, undefined);
});

test('BUG-05: PreferencesSettingsSection does not render duplicate project path under trainerRemembers', () => {
  const pathVal = '/tmp/unique-goal-regression-proj';
  const controller = {
    language: 'zh-CN',
    themePreference: 'system',
    learningSurfaceAlignment: 'left',
    telemetryOptIn: { enabled: false, pending: false },
    backendConnectionState: 'connected',
    memoryScope: 'personal',
    workingSetMode: 'nearby',
    reviewCadence: 'steady',
    reviewReminderMode: 'due',
    workspaceMemoryToggles: { decisions: true, patterns: true, references: true },
    reviewCadenceItems: [{ value: 'steady', label: '标准' }],
    reviewReminderItems: [{ value: 'due', label: '到期时' }],
    rememberedRows: [{ label: '项目', value: pathVal }],
    remembersSummary: `项目: ${pathVal}`,
    copy: {
      language: '语言',
      appearance: '外观',
      theme: '主题',
      themeSystem: '跟随系统',
      themeLight: '浅色',
      themeDark: '深色',
      memoryPrivacy: '记忆与隐私',
      memoryScope: '记忆范围',
      memoryScopePersonal: '个人通用',
      memoryScopeProject: '仅本项目',
      workingSet: '工作集范围',
      workingSetCurrent: '当前文件',
      workingSetNearby: '兼顾邻近文件',
      workingSetWorkspace: '整个工作区',
      memoryStrategy: '记忆策略',
      rememberDecisions: '架构决策',
      rememberPatterns: '常用模式',
      rememberReferences: '参考资料',
      on: '开启',
      off: '关闭',
      telemetry: '匿名遥测（可选）',
      telemetryOffSummary: '已关闭 · 不收集任何数据',
      telemetryOnSummary: '已开启',
      reviewPolicy: '复习策略',
      reviewRhythmPace: '提醒强度',
      reviewRhythmReminder: '提醒策略',
      refreshMemory: '刷新记忆',
      resetDefaults: '恢复默认',
      tidyState: '整理当前状态',
    },
    settingsGlobalCopy: {
      settingsPreferences: '偏好',
      settingsAdvancedContext: '高级上下文',
      settingsLanguage: '语言',
    },
    browserCaptureCopy: {
      title: '浏览器侧边栏扩展',
      extensionTitle: '安装浏览器侧边栏扩展',
      body: '在浏览器侧边栏直接问 Trainer',
      install: '一键生成桌面 .zip 并打开扩展页',
      hint: '点一下按钮会自动完成',
    },
    surfaceAlignmentCopy: {
      label: '内容位置',
      left: '靠左',
      center: '居中',
    },
    onLanguageChange: () => {},
    onThemePreferenceChange: () => {},
    onLearningSurfaceAlignmentChange: () => {},
    onCoachDefaultsChange: () => {},
    onTelemetryOptInChange: () => {},
    onTelemetryStatusRefresh: () => {},
    onRefreshMemory: () => {},
    onResetDefaults: () => {},
    updateWorkspaceMemoryToggles: () => {},
  };
  const html = renderToStaticMarkup(
    React.createElement(PreferencesSettingsSection, { controller }),
  );
  const occurrences = html.split(pathVal).length - 1;
  assert.equal(occurrences, 1, `expected project path rendered once, got ${occurrences}`);
});

test('BUG-08: saveCoachSettings is in SILENT_SUCCESS_COMMAND_IDS so autosave does not emit ghost Action completed banner', () => {
  const fs = require('node:fs');
  const path = require('node:path');
  const src = fs.readFileSync(path.join(__dirname, '../src/host/hostCommandReceipts.ts'), 'utf8');
  const block = src.slice(src.indexOf('SILENT_SUCCESS_COMMAND_IDS'), src.indexOf('TRAINING_PERSISTENCE_COMMAND_IDS'));
  assert.match(block, /COMMAND_IDS\.saveCoachSettings/);
});

test('BUG-09: useCoachSettingsConnectionNodes suppresses synthetic default learnerName "You" in en-US as well as other locales', () => {
  const fs = require('node:fs');
  const path = require('node:path');
  const src = fs.readFileSync(
    path.join(__dirname, '../webview/src/components/settings/useCoachSettingsConnectionNodes.tsx'),
    'utf8',
  );
  assert.doesNotMatch(src, /language === "en-US" \|\| learnerName\.trim\(\)\.toLowerCase\(\) !== "you"/);
  assert.match(src, /DEFAULT_LEARNER_PLACEHOLDERS/);
});

test('LIVE-BUG-09: connection summary card hides raw custom-openai-compatible slug and orphan wrapping dot', () => {
  const fs = require('node:fs');
  const path = require('node:path');
  const nodesSrc = fs.readFileSync(
    path.join(__dirname, '../webview/src/components/settings/useCoachSettingsConnectionNodes.tsx'),
    'utf8',
  );
  assert.match(nodesSrc, /connectionProviderTitle/);
  assert.doesNotMatch(nodesSrc, /connectionHost && connectionSummaryNote \? <span aria-hidden="true">·<\/span>/);
  const quickSrc = fs.readFileSync(
    path.join(__dirname, '../webview/src/components/settings/ProviderQuickSetup.tsx'),
    'utf8',
  );
  assert.match(quickSrc, /isNewApiConnectionType\(parsed\.connectionType\)/);
});

test('BUNDLE-SLIM: ShikiCodeBlock imports shiki/core with curated langs instead of full shiki barrel', () => {
  const fs = require('node:fs');
  const path = require('node:path');
  const src = fs.readFileSync(
    path.join(__dirname, '../webview/src/components/coach/parts/ShikiCodeBlock.tsx'),
    'utf8',
  );
  assert.match(src, /import\("shiki\/core"\)/);
  assert.match(src, /import\("shiki\/engine\/javascript"\)/);
  assert.doesNotMatch(src, /import\("shiki"\)/);
});

test('LIVE-BUG-12: Resources toolbar wraps cleanly at narrow sidebar widths so search input stays usable', () => {
  const fs = require('node:fs');
  const path = require('node:path');
  const libraryDir = path.join(__dirname, '../webview/src/styles/features/library');
  const libraryCss = fs
    .readdirSync(libraryDir)
    .filter((name) => name.endsWith('.css'))
    .sort()
    .map((name) => fs.readFileSync(path.join(libraryDir, name), 'utf8'))
    .join('\n');
  const viewsPanesCss = libraryCss;
  const workbenchCss = libraryCss;
  assert.doesNotMatch(
    viewsPanesCss,
    /\.resources-knowledge__toolbar\s*\{[^}]*display:\s*grid/s,
    'resources toolbar must not lock search and actions into a single non-wrapping grid row',
  );
  assert.match(
    viewsPanesCss,
    /\.resources-knowledge__toolbar\s*\{[^}]*display:\s*flex;[^}]*flex-wrap:\s*wrap/s,
  );
  assert.match(
    workbenchCss,
    /\.resources-knowledge__search\s*\{[^}]*flex:\s*1\s+1\s+\d+px;[^}]*min-width:\s*min\(\d+px,\s*100%\)/s,
  );
});

test('VSIX-BUG-01: .vscodeignore excludes webview source/preview files outside webview/dist', () => {
  const fs = require('node:fs');
  const path = require('node:path');
  const ignoreTxt = fs.readFileSync(path.join(__dirname, '../.vscodeignore'), 'utf8');
  for (const rule of [
    'webview/vscode-preview.html',
    'webview/package-lock.json',
    'webview/vite.config.*',
    'webview/*.tsbuildinfo',
  ]) {
    assert.ok(
      ignoreTxt.split(/\r?\n/).map((l) => l.trim()).includes(rule),
      `expected extension/.vscodeignore to exclude ${rule}`,
    );
  }
});

test('OC-BUG-01: OpenCode Go preset is registered alongside OpenCode Zen in shared catalog and profile registry', () => {
  const fs = require('node:fs');
  const path = require('node:path');
  const catalogSrc = fs.readFileSync(path.join(__dirname, '../../shared/src/providerTemplateCatalog.ts'), 'utf8');
  const registrySrc = fs.readFileSync(path.join(__dirname, '../src/provider/providerProfileRegistry.ts'), 'utf8');
  assert.match(catalogSrc, /'OpenCode Go':\s*\{[^}]*baseUrl:\s*'https:\/\/opencode\.ai\/zen\/go\/v1'/s);
  assert.match(registrySrc, /label:\s*'OpenCode Go'[^}]*baseUrl:\s*'https:\/\/opencode\.ai\/zen\/go\/v1'/s);
});

test('OC-BUG-12: directModelHint interpolates active button label across locales', () => {
  const inlineText = loadWebviewModule('extension/webview/src/lib/i18n/segments/settingsInlineText.ts');
  for (const [lang, sampleBtn] of [
    ['zh-CN', '刷新模型列表'],
    ['en-US', 'Refresh model list'],
    ['ja-JP', 'リストを更新'],
  ]) {
    const fn = inlineText.providerModelPickerCopyTable[lang].directModelHint;
    assert.equal(typeof fn, 'function', `expected directModelHint in ${lang} to accept dynamic actionLabel`);
    const rendered = fn(sampleBtn);
    assert.ok(rendered.includes(sampleBtn), `expected ${lang} directModelHint to include ${sampleBtn}, got: ${rendered}`);
  }
});

test('OC-BUG-16: Composer model menu excludes non-chat embedding/decision models', () => {
  const { buildComposerProviderMenuItems } = loadWebviewModule(
    'extension/webview/src/lib/composerModelHelpers.ts',
  );
  const items = buildComposerProviderMenuItems(
    {
      configured: true,
      name: 'OpenCode Go',
      model: 'claude-haiku-5-5',
      resolvedModel: 'claude-haiku-5-5',
      availableModels: [
        'claude-haiku-5-5',
        'deepseek-v4.1-flash',
        'gemini-4-argon',
        'gemini-decision-1',
        'gemini-embedding-2',
        'text-embedding-3-small',
      ],
      capabilities: { chat: true, tools: true, vision: true, streaming: true },
    },
    'zh-CN',
  );
  const models = items.filter((i) => i.selectionKind === 'model').map((i) => i.model);
  assert.ok(models.includes('claude-haiku-5-5'));
  assert.ok(models.includes('deepseek-v4.1-flash'));
  assert.ok(models.includes('gemini-4-argon'));
  assert.ok(!models.includes('gemini-embedding-2'), 'embedding model must not appear in chat model switcher');
  assert.ok(!models.includes('text-embedding-3-small'), 'embedding model must not appear in chat model switcher');
  assert.ok(!models.includes('gemini-decision-1'), 'decision model must not appear in chat model switcher');
});
