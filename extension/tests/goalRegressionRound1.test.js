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
      sectionTitle: '浏览器侧边栏与网站登录态',
      cookieSectionTitle: '网站登录态与 Cookie（可选）',
      installAction: '准备扩展目录并复制路径',
      importCookiesAction: '导入 Cookie',
      openLoginProfileAction: '打开登录窗口',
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
  const src = fs.readFileSync(path.join(__dirname, '../src/core/webviewBridge.ts'), 'utf8');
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
