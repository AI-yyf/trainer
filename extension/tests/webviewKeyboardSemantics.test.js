'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const { createDomWorld, React } = require('./helpers/webviewDomWorld');
const { loadWebviewModule } = require('./helpers/loadWebviewModule');

/**
 * Keyboard semantics for grouped controls and the composer's mention menu.
 *
 * A radiogroup or tablist built from buttons has no keyboard behaviour of its
 * own: without a roving tab stop the group is four tab stops, and without
 * arrow handling the arrow keys do nothing. A mention menu that keeps focus in
 * the textarea must say so, or a screen reader never hears which candidate is
 * highlighted. These tests drive the real components with real key events.
 */

const h = React.createElement;

function world(t, options) {
  const created = createDomWorld(options);
  // Queued animation-frame callbacks belong to this world; let them run
  // before the globals they reach for are taken away.
  t.after(async () => {
    await created.flush();
    created.restore();
  });
  return created;
}

const ANSWER_STYLES = [
  { value: 'simple', label: 'Simple' },
  { value: 'balanced', label: 'Balanced' },
  { value: 'deep', label: 'Deep' },
  { value: 'custom', label: 'Custom' },
];

const IDENTITY_TABS = [
  { key: 'soul', label: 'SOUL.md', editable: true },
  { key: 'user', label: 'USER.md', editable: false },
  { key: 'memory', label: 'MEMORY.md', editable: false },
  { key: 'teaching', label: 'TEACHING.md', editable: false },
];

test('arrow keys move through a roving group and wrap at both ends', () => {
  const { nextRovingIndex } = loadWebviewModule('lib/rovingFocus.ts');

  assert.equal(nextRovingIndex('ArrowRight', 0, 4), 1);
  assert.equal(nextRovingIndex('ArrowRight', 3, 4), 0, 'the last item wraps to the first');
  assert.equal(nextRovingIndex('ArrowLeft', 0, 4), 3, 'the first item wraps to the last');
  assert.equal(nextRovingIndex('Home', 2, 4), 0);
  assert.equal(nextRovingIndex('End', 2, 4), 3);
  assert.equal(nextRovingIndex('ArrowDown', 0, 4), null, 'a horizontal group ignores vertical keys');
  assert.equal(nextRovingIndex('ArrowDown', 0, 4, 'vertical'), 1);
  assert.equal(nextRovingIndex('ArrowRight', 0, 4, 'vertical'), null);
  assert.equal(nextRovingIndex('ArrowDown', 0, 4, 'both'), 1);
  assert.equal(nextRovingIndex('ArrowRight', 0, 4, 'both'), 1);
  assert.equal(nextRovingIndex('a', 0, 4), null, 'a letter is not a movement key');
  assert.equal(nextRovingIndex('ArrowRight', 0, 0), null, 'an empty group has nowhere to go');
  assert.equal(nextRovingIndex('ArrowRight', -1, 4), 0, 'an unfocused group enters from the front');
  assert.equal(nextRovingIndex('ArrowLeft', -1, 4), 3, 'and from the back for a backward key');
});

test('the answer-style radiogroup has one tab stop and moves with the arrow keys', (t) => {
  const dom = world(t);
  const { AnswerStyleRadioGroup } = loadWebviewModule(
    'components/settings/sections/AnswerStyleRadioGroup.tsx',
  );
  const selections = [];

  function Picker({ initial = 'balanced' }) {
    const [value, setValue] = React.useState(initial);
    return h(AnswerStyleRadioGroup, {
      label: 'Answer style',
      hint: 'How much detail an answer carries.',
      value,
      options: ANSWER_STYLES,
      onSelect: (next) => {
        selections.push(next);
        setValue(next);
      },
    });
  }

  dom.mount(h(Picker));
  const radios = () => Array.from(dom.document.querySelectorAll('[role="radio"]'));
  assert.equal(radios().length, 4);

  const checked = radios().filter((radio) => radio.getAttribute('aria-checked') === 'true');
  assert.deepEqual(
    checked.map((radio) => radio.textContent),
    ['Balanced'],
    'the selected option is the checked one',
  );
  assert.deepEqual(
    radios().map((radio) => radio.getAttribute('tabindex')),
    ['-1', '0', '-1', '-1'],
    'only the checked option is a tab stop',
  );

  radios()[1].focus();
  dom.keydown(radios()[1], 'ArrowRight');
  assert.deepEqual(selections, ['deep'], 'the arrow key selects as it moves');
  assert.equal(dom.activeElement(), radios()[2], 'and moves focus with it');
  assert.deepEqual(
    radios().map((radio) => radio.getAttribute('tabindex')),
    ['-1', '-1', '0', '-1'],
  );

  dom.keydown(radios()[2], 'ArrowRight');
  assert.equal(dom.activeElement(), radios()[3]);
  dom.keydown(radios()[3], 'ArrowRight');
  assert.equal(dom.activeElement(), radios()[0], 'the last option wraps to the first');
  dom.keydown(radios()[0], 'ArrowLeft');
  assert.equal(dom.activeElement(), radios()[3], 'the first option wraps to the last');

  dom.keydown(radios()[3], 'Home');
  assert.equal(dom.activeElement(), radios()[0]);
  dom.keydown(radios()[0], 'End');
  assert.equal(dom.activeElement(), radios()[3]);

  const before = selections.length;
  const vertical = dom.keydown(radios()[3], 'ArrowDown');
  assert.equal(vertical.defaultPrevented, false, 'a horizontal group leaves vertical keys alone');
  assert.equal(selections.length, before, 'and selects nothing');
});

test('an answer-style group whose value is not one of its options still has a tab stop', (t) => {
  const dom = world(t);
  const { AnswerStyleRadioGroup } = loadWebviewModule(
    'components/settings/sections/AnswerStyleRadioGroup.tsx',
  );

  dom.mount(
    h(AnswerStyleRadioGroup, {
      label: 'Answer style',
      hint: 'hint',
      value: 'unknown',
      options: ANSWER_STYLES,
      onSelect: () => {},
    }),
  );

  const radios = Array.from(dom.document.querySelectorAll('[role="radio"]'));
  assert.deepEqual(
    radios.map((radio) => radio.getAttribute('tabindex')),
    ['0', '-1', '-1', '-1'],
    'the first option is the tab stop when nothing is checked',
  );
  assert.equal(radios.filter((radio) => radio.getAttribute('aria-checked') === 'true').length, 0);
});

test('the identity file tabs name their panels and move with the arrow keys', (t) => {
  const dom = world(t);
  const { IdentityFileTabs } = loadWebviewModule('components/settings/IdentityFileTabs.tsx');
  const selections = [];

  function Tabs({ initial = 'soul' }) {
    const [activeKey, setActiveKey] = React.useState(initial);
    return h(IdentityFileTabs, {
      label: 'Identity files',
      tabs: IDENTITY_TABS,
      activeKey,
      onSelect: (next) => {
        selections.push(next);
        setActiveKey(next);
      },
      editableTag: 'Editable',
      readOnlyTag: 'Read only',
      path: '/library/SOUL.md',
      soulDraft: 'draft',
      onSoulDraftChange: () => {},
      soulSaveStatus: 'idle',
      onSaveSoul: () => {},
      savingLabel: 'Saving',
      savedLabel: 'Saved',
      saveLabel: 'Save',
      fileContentOf: (key) => `content of ${key}`,
      emptyLabel: 'Empty',
    });
  }

  dom.mount(h(Tabs));
  const tabs = () => Array.from(dom.document.querySelectorAll('[role="tab"]'));
  const panels = () => Array.from(dom.document.querySelectorAll('[role="tabpanel"]'));

  assert.equal(tabs().length, 4);
  assert.equal(panels().length, 4, 'every tab owns a panel');
  assert.equal(dom.document.querySelector('[role="tablist"]').getAttribute('aria-label'), 'Identity files');

  for (const tab of tabs()) {
    const panel = dom.document.getElementById(tab.getAttribute('aria-controls'));
    assert.ok(panel, `tab "${tab.textContent}" points at a panel that exists`);
    assert.equal(panel.getAttribute('aria-labelledby'), tab.id, 'and the panel points back at the tab');
  }

  assert.deepEqual(
    tabs().map((tab) => tab.getAttribute('tabindex')),
    ['0', '-1', '-1', '-1'],
    'only the selected tab is a tab stop',
  );
  assert.deepEqual(
    panels().map((panel) => panel.hasAttribute('hidden')),
    [false, true, true, true],
    'only the selected panel is shown',
  );
  assert.equal(panels()[0].hasAttribute('tabindex'), false, 'a panel with a field of its own is not a tab stop');
  assert.equal(panels()[1].getAttribute('tabindex'), '0', 'a panel with no field of its own is reachable');

  tabs()[0].focus();
  dom.keydown(tabs()[0], 'ArrowRight');
  assert.deepEqual(selections, ['user'], 'the arrow key activates the tab it lands on');
  assert.equal(dom.activeElement(), tabs()[1]);
  assert.deepEqual(
    tabs().map((tab) => tab.getAttribute('tabindex')),
    ['-1', '0', '-1', '-1'],
  );
  assert.deepEqual(
    panels().map((panel) => panel.hasAttribute('hidden')),
    [true, false, true, true],
  );

  dom.keydown(tabs()[1], 'End');
  assert.equal(dom.activeElement(), tabs()[3]);
  dom.keydown(tabs()[3], 'ArrowRight');
  assert.equal(dom.activeElement(), tabs()[0], 'the last tab wraps to the first');
  dom.keydown(tabs()[0], 'ArrowLeft');
  assert.equal(dom.activeElement(), tabs()[3], 'the first tab wraps to the last');

  const before = selections.length;
  const vertical = dom.keydown(tabs()[3], 'ArrowDown');
  assert.equal(vertical.defaultPrevented, false);
  assert.equal(selections.length, before, 'a horizontal strip leaves vertical keys alone');
});

test('the composer announces the highlighted mention candidate', (t) => {
  const dom = world(t);
  const { CoachComposer } = loadWebviewModule('components/composer/CoachComposer.tsx');
  const chosen = [];

  function Composer() {
    const [value, setValue] = React.useState('');
    return h(CoachComposer, {
      value,
      onChange: setValue,
      onSubmit: () => {},
      mentionItems: [
        { id: 'a', kind: 'file', label: 'alpha.ts' },
        { id: 'b', kind: 'resource', label: 'beta.md' },
      ],
      onMentionSelect: (item) => chosen.push(item.label),
    });
  }

  dom.mount(h(Composer));
  const textarea = dom.document.querySelector('textarea');
  assert.equal(textarea.getAttribute('role'), 'combobox');
  assert.equal(textarea.getAttribute('aria-expanded'), 'false', 'a closed menu is not expanded');
  assert.equal(textarea.getAttribute('aria-controls'), null);
  assert.equal(textarea.getAttribute('aria-activedescendant'), null);

  dom.type(textarea, '@');
  const listbox = dom.document.querySelector('[role="listbox"]');
  assert.ok(listbox, 'typing @ opens the mention menu');
  assert.equal(textarea.getAttribute('aria-expanded'), 'true');
  assert.equal(textarea.getAttribute('aria-controls'), listbox.id);

  const options = () => Array.from(dom.document.querySelectorAll('[role="option"]'));
  assert.equal(options().length, 2);
  assert.equal(
    textarea.getAttribute('aria-activedescendant'),
    options()[0].id,
    'the highlighted candidate is named by the textarea',
  );
  assert.deepEqual(
    options().map((option) => option.getAttribute('aria-selected')),
    ['true', 'false'],
  );
  assert.deepEqual(
    options().map((option) => option.getAttribute('tabindex')),
    ['-1', '-1'],
    'focus stays in the textarea, so the candidates are not tab stops',
  );

  dom.keydown(textarea, 'ArrowDown');
  assert.equal(
    textarea.getAttribute('aria-activedescendant'),
    options()[1].id,
    'the arrow key moves the announced candidate',
  );
  assert.deepEqual(
    options().map((option) => option.getAttribute('aria-selected')),
    ['false', 'true'],
  );

  dom.keydown(textarea, 'ArrowUp');
  assert.equal(textarea.getAttribute('aria-activedescendant'), options()[0].id);

  dom.keydown(textarea, 'Escape');
  assert.equal(dom.document.querySelector('[role="listbox"]'), null, 'Escape closes the menu');
  assert.equal(textarea.getAttribute('aria-expanded'), 'false');
  assert.equal(textarea.getAttribute('aria-activedescendant'), null);
});

test('choosing a mention inserts it and closes the menu', (t) => {
  const dom = world(t);
  const { CoachComposer } = loadWebviewModule('components/composer/CoachComposer.tsx');
  const chosen = [];

  function Composer() {
    const [value, setValue] = React.useState('');
    return h(CoachComposer, {
      value,
      onChange: setValue,
      onSubmit: () => {},
      mentionItems: [
        { id: 'a', kind: 'file', label: 'alpha.ts' },
        { id: 'b', kind: 'resource', label: 'beta.md' },
      ],
      onMentionSelect: (item) => chosen.push(item.label),
    });
  }

  dom.mount(h(Composer));
  const textarea = dom.document.querySelector('textarea');
  dom.type(textarea, '@');
  dom.keydown(textarea, 'ArrowDown');
  dom.keydown(textarea, 'Enter');

  assert.deepEqual(chosen, ['beta.md'], 'the highlighted candidate is the one inserted');
  assert.equal(textarea.value, '@beta.md ');
  assert.equal(dom.document.querySelector('[role="listbox"]'), null);
  assert.equal(textarea.getAttribute('aria-expanded'), 'false');
});

test('the command deck keys act on the highlighted row, whatever kind it is', () => {
  const { resolveCommandDeckKey, commandDeckRowAt } = loadWebviewModule('lib/composerDeckKeys.ts');
  const commands = [{ command: '/settings' }, { command: '/plan' }];
  const suggestions = ['/continue'];
  const at = (overrides) =>
    resolveCommandDeckKey({ key: 'ArrowDown', suggestions, commands, activeIndex: 0, draft: '/', ...overrides });

  assert.deepEqual(commandDeckRowAt(suggestions, commands, 0), { kind: 'suggestion', command: '/continue' });
  assert.deepEqual(commandDeckRowAt(suggestions, commands, 1), { kind: 'local', command: commands[0] });
  assert.equal(commandDeckRowAt(suggestions, commands, 3), undefined, 'a row past the end is no row');
  assert.equal(commandDeckRowAt(suggestions, commands, -1), undefined);
  assert.equal(commandDeckRowAt(suggestions, commands, 1.5), undefined, 'and a fractional index is no row either');

  assert.deepEqual(at({ activeIndex: 0 }), { kind: 'highlight', index: 1 });
  assert.deepEqual(at({ key: 'ArrowUp', activeIndex: 0 }), { kind: 'highlight', index: 2 }, 'the first row wraps to the last');
  assert.deepEqual(at({ key: 'ArrowUp', activeIndex: 2 }), { kind: 'highlight', index: 1 });
  assert.deepEqual(at({ activeIndex: 9 }), { kind: 'highlight', index: 0 }, 'a stale highlight starts from the last real row');
  assert.deepEqual(at({ key: 'ArrowDown', ctrlKey: true }), { kind: 'ignore' }, 'a modified arrow belongs to the caret');
  assert.deepEqual(at({ key: 'ArrowUp', shiftKey: true }), { kind: 'ignore' });
  assert.deepEqual(at({ activeIndex: 1.5 }), { kind: 'ignore' }, 'a highlight that is no index moves nothing');

  assert.deepEqual(at({ key: 'Tab', activeIndex: 0 }), {
    kind: 'complete',
    row: { kind: 'suggestion', command: '/continue' },
  });
  assert.deepEqual(at({ key: 'Tab', activeIndex: 2 }), {
    kind: 'complete',
    row: { kind: 'local', command: commands[1] },
  });
  assert.deepEqual(
    at({ key: 'Tab', activeIndex: 9 }),
    { kind: 'complete', row: { kind: 'local', command: commands[1] } },
    'a stale highlight completes the row that is actually shown',
  );
  assert.deepEqual(at({ key: 'Tab', shiftKey: true }), { kind: 'ignore' });

  assert.deepEqual(at({ key: 'Enter', activeIndex: 1 }), { kind: 'run', command: commands[0] });
  assert.deepEqual(at({ key: 'Enter', activeIndex: 9 }), { kind: 'run', command: commands[1] });
  assert.deepEqual(at({ key: 'Enter', activeIndex: 0, draft: '/c' }), {
    kind: 'complete',
    row: { kind: 'suggestion', command: '/continue' },
  }, 'a half-typed token completes instead of being sent');
  assert.deepEqual(at({ key: 'Enter', activeIndex: 0, draft: '/continue' }), { kind: 'submit' });
  assert.deepEqual(
    at({ key: 'Enter', activeIndex: 0, draft: '/CONTINUE' }),
    { kind: 'submit' },
    'case does not turn a finished token into a completion',
  );
  assert.deepEqual(at({ key: 'Enter', shiftKey: true }), { kind: 'ignore' });
  assert.deepEqual(at({ key: 'Enter', metaKey: true }), { kind: 'ignore' });

  assert.deepEqual(at({ key: 'Escape' }), { kind: 'dismiss' });
  assert.deepEqual(at({ key: 'a' }), { kind: 'ignore' });
  assert.deepEqual(
    resolveCommandDeckKey({ key: 'Enter', suggestions: [], commands: [], activeIndex: 0, draft: '/' }),
    { kind: 'ignore' },
    'a deck with no rows leaves every key to the composer',
  );
});

test('the skill deck keys resolve the highlighted skill and leave a finished draft alone', () => {
  const { resolveSkillDeckKey } = loadWebviewModule('lib/composerDeckKeys.ts');
  const skills = [{ trigger: '$alpha' }, { trigger: '$beta' }];
  const at = (overrides) =>
    resolveSkillDeckKey({ key: 'ArrowDown', skills, activeIndex: 0, draft: '$', ...overrides });

  assert.deepEqual(at({}), { kind: 'highlight', index: 1 });
  assert.deepEqual(at({ key: 'ArrowUp', activeIndex: 0 }), { kind: 'highlight', index: 1 });
  assert.deepEqual(at({ activeIndex: 9 }), { kind: 'highlight', index: 0 }, 'a stale highlight starts from the last real row');
  assert.deepEqual(at({ key: 'ArrowDown', shiftKey: true }), { kind: 'ignore' }, 'a modified arrow belongs to the caret');

  assert.deepEqual(at({ key: 'Tab', activeIndex: 1 }), { kind: 'select', skill: skills[1] });
  assert.deepEqual(
    at({ key: 'Tab', activeIndex: 9 }),
    { kind: 'select', skill: skills[1] },
    'a stale highlight resolves the row that is actually shown',
  );
  assert.deepEqual(at({ key: 'Tab', shiftKey: true }), { kind: 'ignore' });

  assert.deepEqual(at({ key: 'Enter', activeIndex: 0, draft: '$al' }), { kind: 'select', skill: skills[0] });
  assert.deepEqual(at({ key: 'Enter', activeIndex: 0, draft: '$alpha' }), { kind: 'select', skill: skills[0] });
  assert.deepEqual(
    at({ key: 'Enter', activeIndex: 9, draft: '$al' }),
    { kind: 'select', skill: skills[1] },
    'and Enter resolves the row that is shown, not the stale one',
  );
  assert.deepEqual(
    at({ key: 'Enter', activeIndex: 0, draft: '$alpha do the thing' }),
    { kind: 'submit' },
    'a resolved "$skill args" sends the turn instead of refilling the composer',
  );
  assert.deepEqual(
    at({ key: 'Enter', activeIndex: 0, draft: '$beta do the thing' }),
    { kind: 'select', skill: skills[0] },
    'arguments for another skill still resolve the highlighted one',
  );

  assert.deepEqual(at({ key: 'Escape' }), { kind: 'dismiss' });
  assert.deepEqual(
    resolveSkillDeckKey({ key: 'Enter', skills: [], activeIndex: 0, draft: '$' }),
    { kind: 'ignore' },
    'a deck with no rows leaves every key to the composer',
  );
});

test('the composer announces the deck the draft opened', (t) => {
  const dom = world(t);
  const { CoachComposer } = loadWebviewModule('components/composer/CoachComposer.tsx');
  const { CommandPalette } = loadWebviewModule('components/composer/CommandPalette.tsx');

  function Composer({ popup }) {
    const [value, setValue] = React.useState('');
    return h(CoachComposer, {
      value,
      onChange: setValue,
      onSubmit: () => {},
      accessoryPopup: popup,
      accessory: popup
        ? h(CommandPalette, {
            id: popup.id,
            label: 'Skills',
            entries: [
              { id: 'a', trigger: '$a', title: 'Alpha', onSelect: () => {} },
              { id: 'b', trigger: '$b', title: 'Beta', onSelect: () => {} },
            ],
            selectedIndex: popup.activeOptionId ? 1 : -1,
            onHighlight: () => {},
            empty: 'Nothing matches',
          })
        : null,
    });
  }

  const mounted = dom.mount(h(Composer, { popup: undefined }));
  const textarea = dom.document.querySelector('textarea');
  assert.equal(textarea.getAttribute('aria-expanded'), 'false', 'no deck, no popup');
  assert.equal(textarea.getAttribute('aria-controls'), null);

  mounted.rerender(h(Composer, { popup: { id: 'skill-deck', activeOptionId: 'skill-deck-option-1' } }));
  const deck = dom.document.querySelector('[role="listbox"]');
  assert.ok(deck, 'the deck is open');
  assert.equal(textarea.getAttribute('aria-expanded'), 'true');
  assert.equal(textarea.getAttribute('aria-controls'), deck.id, 'the input names the deck it drives');
  const announced = dom.document.getElementById(textarea.getAttribute('aria-activedescendant'));
  assert.ok(announced, 'the announced row exists');
  assert.equal(announced.getAttribute('role'), 'option');
  assert.equal(announced.getAttribute('aria-selected'), 'true');

  mounted.rerender(h(Composer, { popup: { id: 'skill-deck' } }));
  assert.equal(textarea.getAttribute('aria-expanded'), 'true', 'a deck with no active row is still open');
  assert.equal(textarea.getAttribute('aria-controls'), 'skill-deck');
  assert.equal(textarea.getAttribute('aria-activedescendant'), null, 'and it names no row');
});

test('the row the input announces is a row the deck really marks selected', (t) => {
  const dom = world(t);
  const { CoachComposer } = loadWebviewModule('components/composer/CoachComposer.tsx');
  const { CommandPalette } = loadWebviewModule('components/composer/CommandPalette.tsx');
  const { CommandDeck } = loadWebviewModule('components/composer/CommandDeck.tsx');
  const { activeDeckIndex, activeDeckOptionId } = loadWebviewModule('lib/composerDeckPopup.ts');

  const entries = [
    { id: 'a', trigger: '$a', title: 'Alpha', onSelect: () => {} },
    { id: 'b', trigger: '$b', title: 'Beta', onSelect: () => {} },
  ];
  const commands = [
    { id: 'open-plan', command: '/plan', title: 'Plan', description: 'Open the plan', run: () => {} },
  ];

  // Built the way the hook builds it: the helper names the row, and the deck is
  // told the same clamped index. A test that hands the input a ready-made id
  // proves only that the two strings it chose agree.
  function Composer({ deck, index }) {
    const [value, setValue] = React.useState('');
    const id = deck === 'skill' ? 'skill-deck' : 'command-deck';
    const rowCount = deck === 'skill' ? entries.length : commands.length;
    return h(CoachComposer, {
      value,
      onChange: setValue,
      onSubmit: () => {},
      accessoryPopup: { id, activeOptionId: activeDeckOptionId(id, index, rowCount) },
      accessory:
        deck === 'skill'
          ? h(CommandPalette, {
              id,
              label: 'Skills',
              entries,
              selectedIndex: activeDeckIndex(index, rowCount),
              onHighlight: () => {},
              empty: 'Nothing matches',
            })
          : h(CommandDeck, {
              id,
              label: 'Commands',
              hint: 'Enter runs it',
              suggestions: [],
              commands,
              activeIndex: activeDeckIndex(index, rowCount),
              onHighlight: () => {},
              onPickSuggestion: () => {},
              onRunCommand: () => {},
            }),
    });
  }

  const mounted = dom.mount(h(Composer, { deck: 'skill', index: 1 }));
  const textarea = dom.document.querySelector('textarea');
  const named = textarea.getAttribute('aria-activedescendant');
  assert.equal(named, activeDeckOptionId('skill-deck', 1, entries.length), 'the input names what the helper named');
  const skillRow = dom.document.getElementById(named);
  assert.ok(skillRow, 'and that row exists in the deck');
  assert.equal(skillRow.getAttribute('role'), 'option');
  assert.equal(skillRow.getAttribute('aria-selected'), 'true', 'and it is the row the deck marks selected');

  mounted.rerender(h(Composer, { deck: 'command', index: 0 }));
  const commandRow = dom.document.getElementById(textarea.getAttribute('aria-activedescendant'));
  assert.ok(commandRow, 'the command deck names a row that exists too');
  assert.equal(commandRow.getAttribute('role'), 'option');
  assert.equal(commandRow.getAttribute('aria-selected'), 'true');

  // A highlight that outlives its list is clamped on both sides, so the name
  // still resolves to the row the deck marks.
  mounted.rerender(h(Composer, { deck: 'command', index: 9 }));
  const clamped = dom.document.getElementById(textarea.getAttribute('aria-activedescendant'));
  assert.ok(clamped, 'a highlight past the end still names a row that exists');
  assert.equal(clamped, commandRow, 'the same row the clamped index marks');
  assert.equal(clamped.getAttribute('aria-selected'), 'true');
});

test('a mention menu with candidates outranks the deck', (t) => {
  const dom = world(t);
  const { CoachComposer } = loadWebviewModule('components/composer/CoachComposer.tsx');

  function Composer() {
    const [value, setValue] = React.useState('');
    return h(CoachComposer, {
      value,
      onChange: setValue,
      onSubmit: () => {},
      mentionItems: [{ id: 'a', kind: 'file', label: 'alpha.ts' }],
      onMentionSelect: () => {},
      accessoryPopup: { id: 'skill-deck', activeOptionId: 'skill-deck-option-0' },
    });
  }

  dom.mount(h(Composer));
  const textarea = dom.document.querySelector('textarea');

  dom.type(textarea, '@');
  const mentionMenu = dom.document.querySelector('.composer__mention-list');
  assert.ok(mentionMenu, 'typing @ opens the mention menu');
  assert.equal(mentionMenu.getAttribute('role'), 'listbox');
  assert.equal(
    textarea.getAttribute('aria-controls'),
    mentionMenu.id,
    'the menu that owns the arrow keys is the popup the input announces',
  );
  assert.equal(
    textarea.getAttribute('aria-activedescendant'),
    `${mentionMenu.id}-option-0`,
  );

  // An empty mention menu leaves the keys to the deck, so the deck is the popup.
  dom.type(textarea, '@zzz');
  assert.equal(dom.document.querySelectorAll('.composer__mention-item').length, 0);
  assert.equal(textarea.getAttribute('aria-controls'), 'skill-deck');
  assert.equal(textarea.getAttribute('aria-activedescendant'), 'skill-deck-option-0');
  assert.equal(textarea.getAttribute('aria-expanded'), 'true');
});

test('an empty mention menu keeps its "no match" text outside the listbox', (t) => {
  const dom = world(t);
  const { CoachComposer } = loadWebviewModule('components/composer/CoachComposer.tsx');

  function Composer() {
    const [value, setValue] = React.useState('');
    return h(CoachComposer, {
      value,
      onChange: setValue,
      onSubmit: () => {},
      mentionItems: [{ id: 'a', kind: 'file', label: 'alpha.ts' }],
      onMentionSelect: () => {},
    });
  }

  dom.mount(h(Composer));
  const textarea = dom.document.querySelector('textarea');
  dom.type(textarea, '@zzz');

  const listbox = dom.document.querySelector('.composer__mention-list');
  assert.ok(listbox, 'the picker is still there with nothing to pick');
  assert.equal(listbox.getAttribute('role'), 'listbox');
  assert.ok(listbox.getAttribute('aria-label'), 'and it is still named');
  assert.equal(listbox.children.length, 0, 'a listbox owns options and nothing else');

  const empty = dom.document.querySelector('.composer__mention-empty');
  assert.ok(empty, 'the picker still says that nothing matched');
  assert.equal(empty.closest('[role="listbox"]'), null, 'and that text is not an option of the listbox');
  assert.equal(
    textarea.getAttribute('aria-controls'),
    listbox.id,
    'the input still names the popup it can see',
  );
});

test('a menu owns the arrow keys, wraps at both ends and dismisses on Escape or Tab', () => {
  const { resolveMenuKey } = loadWebviewModule('lib/menuKeys.ts');
  const at = (key, currentIndex, count) => resolveMenuKey(key, currentIndex, count);

  assert.deepEqual(at('ArrowDown', 0, 3), { kind: 'focus', index: 1 });
  assert.deepEqual(at('ArrowDown', 2, 3), { kind: 'focus', index: 0 }, 'the last row wraps to the first');
  assert.deepEqual(at('ArrowUp', 0, 3), { kind: 'focus', index: 2 }, 'the first row wraps to the last');
  assert.deepEqual(at('ArrowUp', 2, 3), { kind: 'focus', index: 1 });
  assert.deepEqual(at('Home', 2, 3), { kind: 'focus', index: 0 });
  assert.deepEqual(at('End', 0, 3), { kind: 'focus', index: 2 });
  assert.deepEqual(at('ArrowDown', -1, 3), { kind: 'focus', index: 0 }, 'a row that is gone starts at the top');
  assert.deepEqual(at('ArrowUp', 7, 3), { kind: 'focus', index: 2 }, 'and at the bottom going up');
  assert.deepEqual(at('Escape', 0, 3), { kind: 'dismiss' });
  assert.deepEqual(at('Tab', 0, 3), { kind: 'dismiss' }, 'Tab leaves a menu instead of walking its rows');
  assert.deepEqual(at('a', 0, 3), { kind: 'ignore' });
  assert.deepEqual(at('ArrowDown', 0, 0), { kind: 'ignore' }, 'a menu with no rows moves nothing');
  assert.deepEqual(at('Escape', 0, 0), { kind: 'dismiss' }, 'but it can still be closed');
});

test('the message bubble more menu is one tab stop that the arrow keys walk', (t) => {
  const dom = world(t);
  const { CoachMessageBubble } = loadWebviewModule('components/coach/CoachMessageBubble.tsx');
  const actions = [];

  dom.mount(
    h(CoachMessageBubble, {
      message: {
        id: 'msg-1',
        role: 'assistant',
        author: 'Trainer',
        body: 'Here is the answer.',
        timestamp: '12:00',
      },
      language: 'en-US',
      onMessageAction: (action) => actions.push(action),
      onEditSubmit: () => {},
    }),
  );

  const trigger = dom.document.querySelector('[data-message-quick-action="more"]');
  assert.ok(trigger, 'the assistant reply offers a more menu');
  assert.equal(trigger.getAttribute('aria-haspopup'), 'menu');
  assert.equal(trigger.getAttribute('aria-expanded'), 'false');
  assert.equal(trigger.getAttribute('aria-controls'), null);

  trigger.focus();
  dom.click(trigger);

  const menu = dom.document.querySelector('.message-bubble__more-menu');
  assert.ok(menu, 'clicking the trigger opens the menu');
  assert.equal(menu.getAttribute('role'), 'menu');
  assert.equal(trigger.getAttribute('aria-expanded'), 'true');
  assert.equal(trigger.getAttribute('aria-controls'), menu.id);

  const items = () => Array.from(menu.querySelectorAll('[role="menuitem"]'));
  assert.ok(items().length >= 2, 'the menu has rows');
  assert.deepEqual(
    items().map((item) => item.getAttribute('tabindex')),
    items().map(() => '-1'),
    'no row is a tab stop of its own',
  );
  assert.equal(dom.activeElement(), items()[0], 'opening the menu puts focus on its first row');

  dom.keydown(items()[0], 'ArrowDown');
  assert.equal(dom.activeElement(), items()[1], 'the arrow key walks the rows');
  dom.keydown(items()[1], 'ArrowUp');
  assert.equal(dom.activeElement(), items()[0], 'and walks back');
  dom.keydown(items()[0], 'ArrowUp');
  assert.equal(dom.activeElement(), items()[items().length - 1], 'the first row wraps to the last');

  const escape = dom.keydown(items()[0], 'Escape');
  assert.equal(escape.defaultPrevented, true, 'the menu consumes Escape');
  assert.equal(dom.document.querySelector('.message-bubble__more-menu'), null, 'Escape closes it');
  assert.equal(dom.activeElement(), trigger, 'and focus goes back to the control that opened it');
  assert.deepEqual(actions, [], 'closing the menu runs no row');
});

test('the composer mode menu keeps its rows out of the tab order', async (t) => {
  const dom = world(t);
  const { CoachComposer } = loadWebviewModule('components/composer/CoachComposer.tsx');
  const changes = [];

  dom.mount(
    h(CoachComposer, {
      value: '',
      onChange: () => {},
      onSubmit: () => {},
      modeControl: {
        id: 'composer-mode',
        label: 'Mode',
        value: 'balanced',
        options: [
          { value: 'simple', label: 'Simple' },
          { value: 'balanced', label: 'Balanced' },
          { value: 'deep', label: 'Deep' },
        ],
        onChange: (value) => changes.push(value),
      },
    }),
  );

  const trigger = dom.document.getElementById('composer-mode');
  assert.ok(trigger, 'the mode control renders');
  assert.equal(trigger.getAttribute('aria-haspopup'), 'menu');
  assert.equal(trigger.getAttribute('aria-expanded'), 'false');

  trigger.focus();
  dom.click(trigger);
  await dom.flush();

  const options = () => Array.from(dom.document.querySelectorAll('[role="menuitemradio"]'));
  assert.equal(options().length, 3, 'the menu lists every mode');
  assert.deepEqual(
    options().map((option) => option.getAttribute('tabindex')),
    ['-1', '-1', '-1'],
    'the rows are reached with the arrow keys, not with Tab',
  );
  assert.equal(dom.activeElement(), options()[1], 'the menu opens on the chosen row');

  dom.keydown(options()[1], 'ArrowDown');
  assert.equal(dom.activeElement(), options()[2], 'the arrow key walks the rows');

  dom.keydown(options()[2], 'Escape');
  await dom.flush();
  assert.equal(dom.document.querySelector('[role="menu"]'), null, 'Escape closes the menu');
  assert.equal(dom.activeElement(), trigger, 'and hands focus back to the trigger');
  assert.deepEqual(changes, [], 'closing the menu changes no mode');
});

test('the near-limit character count is announced, not just drawn', (t) => {
  const dom = world(t);
  const { CoachComposer } = loadWebviewModule('components/composer/CoachComposer.tsx');

  dom.mount(
    h(CoachComposer, {
      value: 'x'.repeat(95),
      onChange: () => {},
      onSubmit: () => {},
      maxLength: 100,
      showCharCount: true,
    }),
  );

  const count = dom.document.querySelector('.composer__char-count');
  assert.ok(count, 'the count appears once the draft is near the limit');
  assert.equal(count.getAttribute('role'), 'status', 'and is a polite live region');
  assert.match(count.textContent, /95\/100/);
});
