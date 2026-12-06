'use strict';

/**
 * Whether a composer deck is on screen decides three things at once: what
 * renders, what the arrow keys act on, and what the shortcut hint under the
 * composer claims. The hint used to re-derive its own, narrower version of the
 * command rule — it ignored the unified completions and the dismissal — so it
 * stayed silent while a deck was open and kept claiming one after Escape had
 * closed it. The skill deck, which answers the same four keys, had no hint at
 * all.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const { loadWebviewModule } = require('./helpers/loadWebviewModule');

const { isCommandDeckVisible, isSkillDeckVisible } = loadWebviewModule(
  'lib/composerDeckVisibility.ts',
);

const commandDeck = (overrides = {}) =>
  isCommandDeckVisible({
    dismissedDeck: null,
    draft: '/',
    usesTrainingFlow: false,
    suggestionCount: 0,
    localCommandCount: 0,
    ...overrides,
  });

test('a command deck opens on the slash and closes when it is dismissed', () => {
  assert.equal(commandDeck({ suggestionCount: 1 }), true, 'a completion is enough to open it');
  assert.equal(commandDeck({ localCommandCount: 1 }), true, 'so is a sidebar command');
  assert.equal(commandDeck({ suggestionCount: 1, dismissedDeck: 'command' }), false, 'Escape closes it');
  assert.equal(commandDeck({ draft: 'hello', suggestionCount: 3 }), false, 'and it needs a slash');
  assert.equal(commandDeck({ draft: '   /', suggestionCount: 1 }), true, 'leading spaces do not hide one');
  assert.equal(
    commandDeck({ suggestionCount: 0, localCommandCount: 0 }),
    false,
    'a slash with nothing to offer opens nothing',
  );
});

test('the training composer offers completions but not sidebar commands', () => {
  assert.equal(
    commandDeck({ usesTrainingFlow: true, suggestionCount: 1, localCommandCount: 4 }),
    true,
    'a completion still opens the deck inside a training flow',
  );
  assert.equal(
    commandDeck({ usesTrainingFlow: true, suggestionCount: 0, localCommandCount: 4 }),
    false,
    'but the sidebar commands belong to the coach composer',
  );
});

test('a skill deck opens on the dollar sign and closes when it is dismissed', () => {
  assert.equal(isSkillDeckVisible({ dismissedDeck: null, draft: '$' }), true);
  assert.equal(isSkillDeckVisible({ dismissedDeck: null, draft: '$rev' }), true);
  assert.equal(isSkillDeckVisible({ dismissedDeck: 'skill', draft: '$rev' }), false);
  assert.equal(isSkillDeckVisible({ dismissedDeck: null, draft: 'rev' }), false);
  assert.equal(isSkillDeckVisible({ dismissedDeck: null, draft: ' /' }), false);
});

test('the shortcut hint follows the decks that are actually on screen', () => {
  const { composerShortcutHint } = loadWebviewModule('app/appHelpers.tsx');
  const DECK_HINT = '↑↓ 选择 · Enter 执行 · Tab 补全 · Esc 关闭';
  const MENU_HINT = 'Enter 发送 · Shift+Enter 换行 · Esc 收起';

  const hint = (flags) =>
    composerShortcutHint({
      language: 'zh-CN',
      hasCommandDeck: false,
      hasSkillDeck: false,
      hasContextMenu: false,
      ...flags,
    });

  assert.equal(hint({ hasCommandDeck: true }), DECK_HINT, 'a command deck names its keys');
  assert.equal(
    hint({ hasSkillDeck: true }),
    DECK_HINT,
    'and so does a skill deck, which answers the same four',
  );
  assert.equal(hint({ hasContextMenu: true }), MENU_HINT);
  assert.equal(hint({}), '');
  assert.equal(
    hint({ hasCommandDeck: true, hasContextMenu: true }),
    DECK_HINT,
    'a deck outranks the context menu: its keys are the ones that would fire',
  );
});

test('the composer chrome asks the decks themselves, not a second rule', () => {
  const source = fs.readFileSync(
    path.resolve(__dirname, '..', 'webview', 'src', 'app', 'App.tsx'),
    'utf8',
  );
  const call = source.slice(
    source.indexOf('shortcutHint={activeView === "coach"'),
    source.indexOf('}) : undefined}', source.indexOf('shortcutHint={activeView === "coach"')),
  );
  assert.match(call, /hasCommandDeck: commandDeckVisible,/, 'the hint reads the command deck');
  assert.match(call, /hasSkillDeck: skillDeckVisible,/, 'and the skill deck');
  assert.equal(
    /normalizedDraft\.startsWith/.test(call),
    false,
    'it no longer re-derives a narrower rule of its own',
  );

  const hook = fs.readFileSync(
    path.resolve(
      __dirname,
      '..',
      'webview',
      'src',
      'app',
      'useTrainingAttemptAndComposerModes.tsx',
    ),
    'utf8',
  );
  assert.match(hook, /const skillDeckVisible = isSkillDeckVisible\(\{/, 'the hook uses the tested predicate');
  assert.match(hook, /const commandDeckVisible = isCommandDeckVisible\(\{/, 'for both decks');
});
