'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const { createDomWorld, React } = require('./helpers/webviewDomWorld');
const { loadWebviewModule, loadWebviewModuleAsync, loadWebviewModules } = require('./helpers/loadWebviewModule');

/**
 * Disclosure, listbox and dialog semantics for the surfaces an audit found
 * silent to assistive technology.
 *
 * A pull-down that never names its listbox, a listbox whose every option is a
 * separate tab stop, a popup listbox that owns its own header and footer, a
 * deck that highlights a row no key can reach, a popover that takes focus and
 * never gives it back, a dialog named by a label while a heading sits right
 * there, a paragraph pretending to be a button, and a description attribute
 * most screen readers skip: each of these is invisible in the rendered pixels
 * and only shows up when the real component is driven with real events.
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

/**
 * The props a component is rendered with, as a bounded slice of the source.
 *
 * A count of a prop name proves only that the name appears that many times
 * somewhere; a slice proves which component carries it, and a later prop of a
 * different component cannot stand in for it.
 */
function propsBlock(source, componentName, lines = 16) {
  const all = source.split('\n');
  const start = all.findIndex((line) => line.includes(`<${componentName}`));
  assert.ok(start >= 0, `expected the source to render <${componentName}>`);
  return all.slice(start, start + lines).join('\n');
}

const PROXY_ITEMS = [
  { label: 'Use system proxy', value: 'system' },
  { label: 'Ignore system proxy (Direct)', value: 'direct' },
  { label: 'SOCKS tunnel', value: 'socks' },
];

test('a settings pull-down names its listbox, points at it, and keeps one tab stop', (t) => {
  const dom = world(t);
  const { ChoiceList } = loadWebviewModule('components/settings/SettingsControls.tsx');
  const changes = [];

  function Picker() {
    const [value, setValue] = React.useState('system');
    return h(ChoiceList, {
      items: PROXY_ITEMS,
      active: value,
      label: 'Network proxy',
      onChange: (next) => {
        changes.push(next);
        setValue(next);
      },
    });
  }

  dom.mount(h(Picker));
  const trigger = dom.document.querySelector('.settings-choice__trigger');
  assert.equal(trigger.getAttribute('aria-haspopup'), 'listbox');
  assert.equal(trigger.getAttribute('aria-expanded'), 'false');
  assert.equal(trigger.getAttribute('aria-controls'), null, 'a closed pull-down controls nothing yet');
  assert.equal(
    trigger.getAttribute('aria-label'),
    'Network proxy: Use system proxy',
    'the trigger says which field it is and what it holds',
  );
  assert.equal(dom.document.querySelector('[role="listbox"]'), null);

  dom.click(trigger);
  const listbox = dom.document.querySelector('[role="listbox"]');
  assert.ok(listbox, 'the pull-down opens a listbox');
  assert.equal(trigger.getAttribute('aria-controls'), listbox.id, 'and points at it');
  assert.equal(listbox.getAttribute('aria-label'), 'Network proxy', 'the listbox is named by its field');

  const options = () => Array.from(dom.document.querySelectorAll('[role="option"]'));
  assert.equal(options().length, 3);
  assert.deepEqual(
    options().map((option) => option.getAttribute('aria-selected')),
    ['true', 'false', 'false'],
  );
  assert.deepEqual(
    options().map((option) => option.getAttribute('tabindex')),
    ['0', '-1', '-1'],
    'the chosen option is the only tab stop in the list',
  );

  dom.act(() => options()[0].focus());
  dom.keydown(options()[0], 'ArrowDown');
  assert.equal(dom.activeElement(), options()[1], 'an arrow key moves focus');
  assert.deepEqual(
    options().map((option) => option.getAttribute('tabindex')),
    ['-1', '0', '-1'],
    'and the tab stop moves with it',
  );

  dom.keydown(options()[1], 'ArrowDown');
  dom.keydown(options()[2], 'ArrowDown');
  assert.equal(dom.activeElement(), options()[0], 'the last option wraps to the first');
  dom.keydown(options()[0], 'ArrowUp');
  assert.equal(dom.activeElement(), options()[2], 'and the first wraps back to the last');
  dom.keydown(options()[2], 'Home');
  assert.equal(dom.activeElement(), options()[0]);
  dom.keydown(options()[0], 'End');
  assert.equal(dom.activeElement(), options()[2]);

  dom.click(options()[1]);
  assert.deepEqual(changes, ['direct'], 'picking an option commits it');
  assert.equal(dom.document.querySelector('[role="listbox"]'), null);
  assert.equal(trigger.getAttribute('aria-controls'), null, 'and the reference goes with the list');
  assert.equal(dom.activeElement(), trigger, 'focus returns to the trigger');
  assert.equal(trigger.getAttribute('aria-label'), 'Network proxy: Ignore system proxy (Direct)');
});

test('a pull-down with no field label still names its listbox', (t) => {
  const dom = world(t);
  const { ChoiceList } = loadWebviewModule('components/settings/SettingsControls.tsx');

  dom.mount(h(ChoiceList, { items: PROXY_ITEMS, active: 'socks' }));
  dom.click(dom.document.querySelector('.settings-choice__trigger'));

  const listbox = dom.document.querySelector('[role="listbox"]');
  assert.equal(listbox.getAttribute('aria-label'), 'SOCKS tunnel', 'it falls back to the choice it shows');
  const options = Array.from(dom.document.querySelectorAll('[role="option"]'));
  assert.deepEqual(
    options.map((option) => option.getAttribute('tabindex')),
    ['-1', '-1', '0'],
    'and the chosen option is still the one tab stop',
  );
});

test('the command palette is a listbox the input drives, not a row of tab stops', (t) => {
  const dom = world(t);
  const { CommandPalette } = loadWebviewModule('components/composer/CommandPalette.tsx');
  const entries = [
    { id: 'a', trigger: '/a', title: 'Alpha', onSelect: () => {} },
    { id: 'b', trigger: '/b', title: 'Beta', onSelect: () => {} },
    { id: 'c', trigger: '/c', title: 'Gamma', onSelect: () => {} },
  ];

  const mounted = dom.mount(
    h(CommandPalette, {
      id: 'skill-deck',
      label: 'Commands',
      groupLabel: 'Skills',
      entries,
      selectedIndex: 1,
      onHighlight: () => {},
      empty: 'Nothing matches',
      footer: h('button', { type: 'button' }, 'Manage'),
    }),
  );

  const listbox = dom.document.querySelector('[role="listbox"]');
  assert.equal(listbox.id, 'skill-deck', 'the input can name the listbox it drives');
  assert.equal(listbox.getAttribute('aria-label'), 'Commands');

  const options = () => Array.from(dom.document.querySelectorAll('[role="option"]'));
  assert.equal(options().length, 3);
  assert.deepEqual(
    options().map((option) => option.id),
    ['skill-deck-option-0', 'skill-deck-option-1', 'skill-deck-option-2'],
    'every row can be named by aria-activedescendant',
  );
  assert.deepEqual(
    options().map((option) => option.getAttribute('tabindex')),
    ['-1', '-1', '-1'],
    'focus stays in the input, so no row is a tab stop',
  );
  assert.deepEqual(
    options().map((option) => option.getAttribute('aria-selected')),
    ['false', 'true', 'false'],
  );
  assert.deepEqual(
    Array.from(listbox.children).map((child) => child.getAttribute('role')),
    ['option', 'option', 'option'],
    'a listbox owns options and nothing else',
  );

  const group = dom.document.querySelector('.template-command-palette__group');
  assert.ok(group, 'the group label is shown');
  assert.equal(listbox.contains(group), false, 'and it is not listbox content');
  const manage = dom.document.querySelector('.template-command-palette__footer button');
  assert.ok(manage, 'the footer control is shown');
  assert.equal(listbox.contains(manage), false, 'and it is not listbox content either');

  mounted.rerender(
    h(CommandPalette, {
      id: 'skill-deck',
      label: 'Commands',
      entries,
      selectedIndex: 9,
      onHighlight: () => {},
      empty: 'Nothing matches',
    }),
  );
  assert.deepEqual(
    options().map((option) => option.getAttribute('aria-selected')),
    ['false', 'false', 'false'],
    'a highlight that points past the end selects nothing',
  );

  mounted.rerender(
    h(CommandPalette, {
      id: 'skill-deck',
      label: 'Commands',
      entries: [],
      selectedIndex: 0,
      onHighlight: () => {},
      empty: 'Nothing matches',
    }),
  );
  assert.equal(dom.document.querySelector('[role="option"]'), null);
  const emptyListbox = dom.document.querySelector('[role="listbox"]');
  assert.ok(emptyListbox, 'an empty palette still has a listbox to point at');
  assert.equal(emptyListbox.children.length, 0, 'and it holds no rows');
  const emptyNote = dom.document.querySelector('.template-command-palette__scroll p');
  assert.equal(emptyNote.textContent, 'Nothing matches');
  assert.equal(emptyListbox.contains(emptyNote), false, 'the empty text is not a row of the listbox');
});

test('the command deck is one row space the input drives', (t) => {
  const dom = world(t);
  const { CommandDeck } = loadWebviewModule('components/composer/CommandDeck.tsx');
  const picked = [];
  const ran = [];
  const highlighted = [];
  const commands = [
    { id: 'settings', command: '/settings', title: 'Settings', description: 'Open settings', run: () => {} },
    { id: 'plan', command: '/plan', title: 'Plan', description: 'Open the plan', run: () => {} },
  ];
  const deck = (overrides) =>
    h(CommandDeck, {
      id: 'command-deck',
      label: 'Slash Commands',
      hint: 'Enter runs, Tab completes.',
      suggestions: [],
      commands,
      activeIndex: 1,
      onHighlight: (index) => highlighted.push(index),
      onPickSuggestion: (command) => picked.push(command),
      onRunCommand: (command) => ran.push(command.command),
      ...overrides,
    });
  // React turns a pointer entering from outside the tree into onMouseEnter.
  const hover = (target) => {
    const event = new dom.window.Event('mouseover', { bubbles: true, cancelable: true });
    Object.defineProperty(event, 'relatedTarget', { value: dom.document.body });
    dom.act(() => target.dispatchEvent(event));
  };

  const mounted = dom.mount(deck());

  const listbox = dom.document.querySelector('.command-deck__list');
  assert.equal(listbox.getAttribute('role'), 'listbox');
  assert.equal(listbox.id, 'command-deck');
  assert.equal(listbox.getAttribute('aria-label'), 'Slash Commands');
  assert.equal(dom.document.querySelector('[role="list"]'), null, 'the deck no longer claims to be a list');
  assert.equal(
    listbox.contains(dom.document.querySelector('.command-deck__header')),
    false,
    'the header is not a row of the listbox',
  );

  const options = () => Array.from(listbox.querySelectorAll('[role="option"]'));
  const selected = () => options().map((option) => option.getAttribute('aria-selected'));
  const active = () =>
    Array.from(dom.document.querySelectorAll('.command-deck__item.is-active')).map((row) => row.id);

  assert.deepEqual(options().map((option) => option.id), ['command-deck-option-0', 'command-deck-option-1']);
  assert.deepEqual(
    options().map((option) => option.getAttribute('tabindex')),
    ['-1', '-1'],
    'the keys are handled by the input, so no row is a tab stop',
  );
  assert.deepEqual(selected(), ['false', 'true']);
  assert.deepEqual(
    Array.from(listbox.children).map((child) => child.getAttribute('role')),
    ['option', 'option'],
    'a listbox owns options and nothing else',
  );
  assert.deepEqual(active(), ['command-deck-option-1'], 'the highlighted row is the one the keys act on');

  const down = new dom.window.Event('mousedown', { bubbles: true, cancelable: true });
  dom.act(() => options()[1].dispatchEvent(down));
  assert.equal(down.defaultPrevented, true, 'a click does not pull focus onto a row that unmounts');
  dom.click(options()[1]);
  assert.deepEqual(ran, ['/plan']);

  hover(options()[0]);
  assert.deepEqual(highlighted, [0], 'pointing at a row moves the highlight the keys act on');

  // Completions and commands share one row space, so the highlight can sit on either.
  mounted.rerender(deck({ suggestions: ['/continue', '/practice'], activeIndex: 0 }));
  assert.deepEqual(
    options().map((option) => option.id),
    ['command-deck-option-0', 'command-deck-option-1', 'command-deck-option-2', 'command-deck-option-3'],
  );
  assert.deepEqual(selected(), ['true', 'false', 'false', 'false'], 'a completion row is reachable');
  assert.deepEqual(active(), ['command-deck-option-0']);

  mounted.rerender(deck({ suggestions: ['/continue', '/practice'], activeIndex: 3 }));
  assert.deepEqual(selected(), ['false', 'false', 'false', 'true'], 'and so is a command row below them');
  assert.deepEqual(active(), ['command-deck-option-3']);
  assert.deepEqual(
    options().map((option) => option.getAttribute('tabindex')),
    ['-1', '-1', '-1', '-1'],
  );

  hover(options()[3]);
  assert.deepEqual(highlighted, [0, 3], 'the reported index is the row index in the whole list');
  hover(options()[0]);
  assert.deepEqual(highlighted, [0, 3, 0], 'pointing at a completion moves the highlight too');

  const suggestionDown = new dom.window.Event('mousedown', { bubbles: true, cancelable: true });
  dom.act(() => options()[0].dispatchEvent(suggestionDown));
  assert.equal(suggestionDown.defaultPrevented, true, 'a completion row keeps focus in the input too');
  dom.click(options()[0]);
  assert.deepEqual(picked, ['/continue']);
});

test('the side-panel project popover takes focus, contains Tab and hands it back', (t) => {
  const dom = world(t);
  const { SidePanelProjectChip } = loadWebviewModule('components/common/SidePanelProjectChip.tsx');
  const pinned = [];
  let requests = 0;

  dom.mount(
    h(SidePanelProjectChip, {
      language: 'en-US',
      status: {
        connection: 'connected',
        workspaceId: 'ws-1',
        workspaceName: 'Alpha',
        pinnedWorkspaceId: '',
        projects: [
          { workspaceId: 'ws-1', workspaceName: 'Alpha', focused: true },
          { workspaceId: 'ws-2', workspaceName: 'Beta', focused: false },
        ],
      },
      onRequestProjects: () => {
        requests += 1;
      },
      onPinProject: (id) => pinned.push(id),
      onOpenInVsCode: () => {},
    }),
  );

  const trigger = dom.document.querySelector('[data-testid="trainer-side-panel-project-toggle"]');
  assert.equal(trigger.getAttribute('aria-controls'), null, 'a closed chip controls nothing');
  dom.act(() => trigger.focus());
  dom.click(trigger);

  const popover = dom.document.querySelector('.side-panel-project__popover');
  assert.ok(popover, 'the chip opens its popover');
  assert.equal(requests, 1, 'and asks the host for the open windows');
  assert.equal(trigger.getAttribute('aria-controls'), popover.id);
  assert.equal(popover.getAttribute('role'), 'dialog');
  assert.ok(popover.contains(dom.activeElement()), 'opening moves focus into the popover');

  const controls = Array.from(popover.querySelectorAll('button'));
  assert.ok(controls.length >= 2);
  dom.act(() => controls[controls.length - 1].focus());
  dom.keydown(controls[controls.length - 1], 'Tab');
  assert.equal(dom.activeElement(), controls[0], 'Tab wraps inside the popover');
  dom.act(() => controls[0].focus());
  dom.keydown(controls[0], 'Tab', { shiftKey: true });
  assert.equal(dom.activeElement(), controls[controls.length - 1], 'and so does Shift+Tab');

  dom.keydown(dom.activeElement(), 'Escape');
  assert.equal(dom.document.querySelector('.side-panel-project__popover'), null, 'Escape closes it');
  assert.equal(dom.activeElement(), trigger, 'and focus goes back to the chip that opened it');
  assert.equal(trigger.getAttribute('aria-controls'), null);

  dom.act(() => trigger.focus());
  dom.click(trigger);
  const reopened = dom.document.querySelector('.side-panel-project__popover');
  const row = reopened.querySelector('[data-testid="trainer-side-panel-project-option"]');
  dom.act(() => row.focus());
  dom.click(row);
  assert.deepEqual(pinned, ['ws-1'], 'picking a project pins it');
  assert.equal(dom.activeElement(), trigger, 'and focus still comes back to the chip');
});

test('the capture dialog is named by its own heading', (t) => {
  const dom = world(t);
  const { ResourceCaptureDialog } = loadWebviewModule(
    'components/resources/ResourceCaptureDialog.tsx',
  );

  dom.mount(
    h(ResourceCaptureDialog, {
      language: 'en-US',
      knowledgeBases: [],
      onClose: () => {},
      onSubmit: () => {},
    }),
  );

  const dialog = dom.document.querySelector('[role="dialog"]');
  const heading = dialog.querySelector('h2');
  assert.ok(heading, 'the dialog shows a heading');
  assert.ok(heading.id, 'and the heading has an id');
  assert.equal(dialog.getAttribute('aria-labelledby'), heading.id);
  assert.equal(dialog.getAttribute('aria-label'), null, 'the duplicate label is gone');
  assert.ok(heading.textContent.trim().length > 0);
});

test('the practice cue is a real button only when it can be activated', (t) => {
  const dom = world(t);
  const { InlinePracticeAnswer } = loadWebviewModule('components/learning/InlinePracticeAnswer.tsx');
  let activations = 0;

  const mounted = dom.mount(
    h(InlinePracticeAnswer, {
      language: 'en-US',
      onFocusComposer: () => {
        activations += 1;
      },
    }),
  );

  const cue = dom.document.querySelector('.inline-practice-answer__cue');
  assert.equal(cue.tagName, 'BUTTON', 'a cue that does something is a button');
  assert.equal(cue.getAttribute('type'), 'button');
  assert.equal(cue.getAttribute('role'), null, 'a real button needs no role');
  assert.equal(cue.getAttribute('tabindex'), null, 'and no tabindex of its own');
  dom.click(cue);
  assert.equal(activations, 1);

  mounted.rerender(h(InlinePracticeAnswer, { language: 'en-US' }));
  const plain = dom.document.querySelector('.inline-practice-answer__cue');
  assert.equal(plain.tagName, 'P', 'a cue that does nothing is plain text');
  assert.equal(plain.getAttribute('role'), null);
  assert.equal(plain.getAttribute('tabindex'), null);
});

test('a library collection describes itself with a reference, and says whether it is open', async (t) => {
  const dom = world(t);
  const { ResourceTreeItem } = await loadWebviewModuleAsync(
    'components/resources/ResourceTreeItem.tsx',
  );
  const toggled = [];

  dom.mount(
    h(ResourceTreeItem, {
      node: {
        id: 'c1',
        label: 'Notes',
        kind: 'collection',
        collectionKind: 'logical',
        children: [],
      },
      depth: 0,
      language: 'en-US',
      expandedIds: new Set(),
      selectedResourceId: null,
      activeTreeItemId: null,
      dropTargetFolderPath: null,
      onToggle: (id) => toggled.push(id),
      onOpen: () => {},
      onMenu: () => {},
      onActiveTreeItemChange: () => {},
      onMoveTreeFocus: () => {},
    }),
  );

  const group = dom.document.querySelector('[role="group"]');
  assert.equal(group.getAttribute('aria-label'), 'Notes');
  assert.equal(group.hasAttribute('aria-description'), false, 'aria-description is gone');

  const descriptionId = group.getAttribute('aria-describedby');
  assert.ok(descriptionId, 'the collection points at a description');
  const description = dom.document.getElementById(descriptionId);
  assert.ok(description, 'and that description exists');
  assert.equal(description.hasAttribute('hidden'), true, 'it is not shown twice');
  assert.match(description.textContent, /0/, 'and it carries the resource count');

  // The expandable node announces its own state through the control that
  // toggles it; the treeitem leaves below it are not expandable.
  const toggle = group.querySelector('.collapse-section__header');
  assert.equal(toggle.getAttribute('aria-expanded'), 'false');
  const body = dom.document.getElementById(toggle.getAttribute('aria-controls'));
  assert.ok(body, 'the toggle points at the region it opens');
  assert.equal(dom.document.querySelectorAll('[role="treeitem"][aria-expanded]').length, 0);
});

/**
 * `aria-expanded` without `aria-controls` tells a screen reader that something
 * opens and never says what. The reference has to resolve, though: a trigger
 * whose region is not mounted while it is collapsed has nothing to point at,
 * and a dangling id is worse than no id at all. That one case is named here
 * so the exception cannot quietly grow.
 */
const DISCLOSURES_WITHOUT_A_REGION = new Map([
  [
    'app/useWorkbenchSurfaceRenderers.tsx',
    'the collapsed inline-practice toggle: the inline training view it opens is not mounted while the slot is collapsed',
  ],
]);

function webviewSourceFiles(directory) {
  const found = [];
  for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
    const full = path.join(directory, entry.name);
    if (entry.isDirectory()) found.push(...webviewSourceFiles(full));
    else if (/\.tsx?$/.test(entry.name)) found.push(full);
  }
  return found;
}

/** The source of the JSX element that owns the `aria-expanded` on `lineIndex`. */
function elementSourceAt(lines, lineIndex) {
  let start = lineIndex;
  while (start >= 0 && !/<[A-Za-z]/.test(lines[start])) start -= 1;
  if (start < 0) return null;
  const text = lines.slice(start).join('\n');
  const open = text.indexOf('<');
  let depth = 0;
  let quote = null;
  for (let index = open; index < text.length; index += 1) {
    const character = text[index];
    if (quote) {
      if (character === quote) quote = null;
      continue;
    }
    if (character === '"' || character === "'" || character === '`') {
      quote = character;
      continue;
    }
    if (character === '{') depth += 1;
    else if (character === '}') depth -= 1;
    else if (character === '>' && depth === 0) return text.slice(open, index + 1);
  }
  return text;
}

test('every disclosure trigger points at the region it opens', () => {
  const sourceRoot = path.resolve(__dirname, '..', 'webview', 'src');
  const unpointed = new Map();

  for (const file of webviewSourceFiles(sourceRoot)) {
    const relative = path.relative(sourceRoot, file).split(path.sep).join('/');
    const lines = fs.readFileSync(file, 'utf8').split('\n');
    for (let index = 0; index < lines.length; index += 1) {
      if (!/aria-expanded=/.test(lines[index])) continue;
      const element = elementSourceAt(lines, index);
      assert.ok(element, `${relative}:${index + 1} sits inside a JSX element`);
      if (/aria-controls=/.test(element)) continue;
      if (!unpointed.has(relative)) unpointed.set(relative, []);
      unpointed.get(relative).push(index + 1);
    }
  }

  for (const [relative, lines] of unpointed) {
    const reason = DISCLOSURES_WITHOUT_A_REGION.get(relative);
    assert.ok(reason, `${relative} has aria-expanded without aria-controls at line(s) ${lines.join(', ')}`);
    assert.equal(lines.length, 1, `${relative}: the documented exception is a single trigger`);
  }
  for (const relative of DISCLOSURES_WITHOUT_A_REGION.keys()) {
    assert.ok(unpointed.has(relative), `${relative} still holds the exception it documents`);
  }
});

test('a deck names a row that exists, even when the highlight outlives its list', () => {
  const { activeDeckIndex, activeDeckOptionId } = loadWebviewModule('lib/composerDeckPopup.ts');

  assert.equal(activeDeckIndex(1, 3), 1);
  assert.equal(activeDeckIndex(9, 3), 2, 'a highlight past the end lands on the last row');
  assert.equal(activeDeckIndex(-4, 3), 0, 'and one before the start lands on the first');
  assert.equal(activeDeckIndex(0, 0), -1, 'a deck with no rows has no active row');
  assert.equal(activeDeckOptionId('deck', 9, 3), 'deck-option-2');
  assert.equal(activeDeckOptionId('deck', 0, 0), undefined, 'and names nothing');
});

/**
 * The decks a draft opens are rendered by the composer-modes hook, while the
 * keys that drive them are handled in the workbench root. Two separate gates
 * drift: the hook renders a deck the root's arrow keys ignore, and the input
 * then announces a popup the keys do not act on. The root has to read the
 * hook's own predicates instead of deriving a second answer from the coach
 * draft, and it has to hand the hook's popup descriptor to the input.
 */
test('the deck keyboard gates and the announced popup come from the hook', () => {
  const sourceRoot = path.resolve(__dirname, '..', 'webview', 'src');
  const hook = fs.readFileSync(
    path.join(sourceRoot, 'app', 'useTrainingAttemptAndComposerModes.tsx'),
    'utf8',
  );
  const app = fs.readFileSync(path.join(sourceRoot, 'app', 'App.tsx'), 'utf8');

  assert.match(hook, /const skillDeckVisible =/, 'the hook decides what a skill deck shows');
  assert.match(hook, /const commandDeckVisible =/, 'and what a command deck shows');
  assert.match(hook, /const composerAccessoryPopup =/, 'and describes the popup it opened');
  assert.match(
    hook,
    /const commandDeckRowCount = unifiedCommandSuggestions\.length \+ commandDeckCommands\.length;/,
    'the command deck is one row space: completions first, then commands',
  );
  assert.match(
    hook,
    /activeDeckOptionId\(skillDeckId, selectedCommandIndex, matchingLocalSkills\.length\)/,
    'the named row is the one the keys are on',
  );
  assert.match(
    hook,
    /activeDeckOptionId\(commandDeckId, selectedCommandIndex, commandDeckRowCount\)/,
    'for both decks, over the whole row space',
  );
  assert.match(hook, /^ {4}composerAccessoryPopup,$/m, 'and hands it back to the root');
  assert.match(hook, /^ {4}commandDeckCommands,$/m, 'along with the rows the keys act on');
  assert.match(
    hook,
    /const commandDeckCommands = composerUsesTrainingFlow \? \[\] : matchingLocalCommands;/,
    'the training composer never lists commands that match the coach draft',
  );

  assert.match(app, /accessoryPopup=\{composerAccessoryPopup\}/, 'the input is told what it opened');
  assert.match(
    app,
    /if \(commandDeckVisible\) \{[\s\S]*?resolveCommandDeckKey\(/,
    'the command keys are resolved by the tested deck contract, against the deck that renders',
  );
  assert.match(
    app,
    /if \(skillDeckVisible && matchingLocalSkills\.length > 0\) \{[\s\S]*?resolveSkillDeckKey\(/,
    'and so are the skill keys',
  );
  assert.match(
    app,
    /commands: commandDeckCommands,/,
    'the keys act on the rows the deck renders, not on a second list',
  );
  for (const kind of ['highlight', 'select', 'complete', 'run', 'dismiss']) {
    assert.match(app, new RegExp(`if \\(action\\.kind === "${kind}"\\)`), `the root acts on a ${kind} action`);
  }
  assert.equal(
    app.split('draft: (composerUsesTrainingFlow ? activityDraft : draft).trim()').length - 1,
    2,
    'both decks read the draft the learner is typing',
  );
  assert.doesNotMatch(app, /const hasCommandDeck =/, 'the root no longer derives a command-deck gate of its own');
  assert.doesNotMatch(app, /const hasSkillDeck =/, 'nor a skill-deck gate of its own');
  assert.doesNotMatch(
    app,
    /normalizedDraft\.startsWith\("\$"\)/,
    'the skill gate no longer re-derives itself from the coach draft',
  );
});

const CONTEXT_MENU_COPY = {
  currentContext: 'Current context',
  relatedFiles: 'Related files',
  follow: 'Follow current file',
  on: 'On',
  off: 'Off',
  contextDetail: 'Detail',
  detailFocused: 'Focused',
  detailBalanced: 'Balanced',
  detailFull: 'Full',
  contextAutoNote: 'Picked automatically.',
};

function contextMenuProps(panel) {
  return {
    copy: CONTEXT_MENU_COPY,
    panel,
    contextSummary: '',
    relatedFilesCount: 0,
    includeRelatedFiles: false,
    followCurrentFile: false,
    contextDetail: 'balanced',
    onToggleRelatedFiles: () => {},
    onToggleFollowCurrentFile: () => {},
    onContextDetailChange: () => {},
  };
}

test('every composer panel is a named dialog the opener can drive', (t) => {
  const dom = world(t);
  const { ComposerContextMenu } = loadWebviewModule('components/composer/ComposerContextMenu.tsx');
  const { ComposerResourcesMenu } = loadWebviewModule('components/composer/ComposerResourcesMenu.tsx');

  const contextRef = React.createRef();
  const mounted = dom.mount(
    h(
      ComposerContextMenu,
      contextMenuProps({ panelId: 'context-panel', panelRef: contextRef, panelLabel: 'Current context' }),
    ),
  );

  const panel = dom.document.querySelector('.composer-menu-panel');
  assert.equal(contextRef.current, panel, 'the opener holds the panel element itself');
  assert.equal(panel.getAttribute('role'), 'dialog');
  assert.equal(panel.id, 'context-panel');
  assert.equal(panel.getAttribute('aria-label'), 'Current context');
  assert.equal(
    panel.getAttribute('tabindex'),
    '-1',
    'the panel can take focus itself when it holds no reachable control',
  );

  const resourcesRef = React.createRef();
  mounted.rerender(
    h(ComposerResourcesMenu, {
      copy: {
        resourcesMenu: 'Add resources',
        resourcesEmpty: 'Nothing attached yet',
        addFiles: 'Add files',
        addFolder: 'Add folder',
        addUrl: 'Add link',
        maxFilesHint: 'That is the limit',
      },
      panel: { panelId: 'resources-panel', panelRef: resourcesRef, panelLabel: 'Add resources' },
      composerLanguage: 'en-US',
      localize: (_language, text) => text,
      resources: [],
      isBrowserPreview: false,
      uploadInputRefs: { filesInputRef: { current: null }, folderInputRef: { current: null } },
      uploadLimit: 5,
      onTriggerUpload: () => {},
    }),
  );

  const resourcesPanel = dom.document.querySelector('.composer-menu-panel--resources');
  assert.equal(resourcesRef.current, resourcesPanel, 'the resources panel is the same kind of dialog');
  assert.equal(resourcesPanel.getAttribute('role'), 'dialog');
  assert.equal(resourcesPanel.id, 'resources-panel');
  assert.equal(resourcesPanel.getAttribute('aria-label'), 'Add resources');
});

test('the context detail rows are one radio group, and the switches say what they are', (t) => {
  const dom = world(t);
  const { ComposerContextMenu } = loadWebviewModule('components/composer/ComposerContextMenu.tsx');
  const chosen = [];

  dom.mount(
    h(
      ComposerContextMenu,
      {
        ...contextMenuProps({
          panelId: 'context-panel',
          panelRef: React.createRef(),
          panelLabel: 'Current context',
        }),
        onContextDetailChange: (detail) => chosen.push(detail),
      },
    ),
  );

  const group = dom.document.querySelector('[role="radiogroup"]');
  assert.ok(group, 'the three detail levels are one group, not three loose switches');
  assert.equal(group.getAttribute('aria-label'), CONTEXT_MENU_COPY.contextDetail, 'named by what they choose');

  const rows = Array.from(dom.document.querySelectorAll('.menu-list__item'));
  assert.equal(rows.length, 3, 'the three detail levels render');
  assert.deepEqual(
    rows.map((row) => row.getAttribute('role')),
    ['radio', 'radio', 'radio'],
    'each row is a radio',
  );
  assert.deepEqual(
    rows.map((row) => row.getAttribute('aria-checked')),
    ['false', 'true', 'false'],
    'the chosen row says so in the accessibility tree, not only with a tint and a hidden check mark',
  );
  assert.deepEqual(
    rows.map((row) => row.getAttribute('aria-pressed')),
    [null, null, null],
    'a single choice never reads as three independent toggles',
  );

  // The arrow keys walk the group and choose as they go.
  rows[1].focus();
  dom.keydown(rows[1], 'ArrowDown');
  assert.equal(dom.activeElement(), rows[2], 'ArrowDown moves to the next row');
  assert.deepEqual(chosen, ['full'], 'and chooses it');
  dom.keydown(rows[2], 'ArrowDown');
  assert.equal(dom.activeElement(), rows[0], 'the last row wraps to the first');
  assert.deepEqual(chosen, ['full', 'focused'], 'and the wrap chooses too');

  // The two switches are toggles: a name that does not change with the state,
  // the state itself, and the value they show described rather than folded in.
  const switches = Array.from(dom.document.querySelectorAll('.menu-row'));
  assert.equal(switches.length, 2, 'the two switches render');
  assert.deepEqual(
    switches.map((row) => row.getAttribute('aria-label')),
    [CONTEXT_MENU_COPY.relatedFiles, CONTEXT_MENU_COPY.follow],
    'a switch is named by its label, not by the state it happens to be in',
  );
  assert.deepEqual(
    switches.map((row) => row.getAttribute('aria-pressed')),
    ['false', 'false'],
    'and its state is in the accessibility tree',
  );
  for (const row of switches) {
    const described = dom.document.getElementById(row.getAttribute('aria-describedby'));
    assert.ok(described, 'the value the switch shows is described');
    assert.equal(described.textContent, CONTEXT_MENU_COPY.off);
  }
  assert.equal(
    new Set(switches.map((row) => row.getAttribute('aria-describedby'))).size,
    switches.length,
    'each switch describes its own value, not a shared one',
  );
});

test('only the three composer menus are panels', () => {
  const { isComposerPanel } = loadWebviewModule('lib/composerPanel.ts');

  assert.equal(isComposerPanel('resources'), true);
  assert.equal(isComposerPanel('model'), true);
  assert.equal(isComposerPanel('context'), true);
  assert.equal(isComposerPanel('history'), false, 'the history overlay is a surface of its own');
  assert.equal(isComposerPanel(undefined), false, 'no menu, no panel');
  assert.equal(isComposerPanel('anything-else'), false, 'an unknown menu is not a panel either');
});

test('the model switch announces the panel it opens', (t) => {
  const dom = world(t);
  const { ComposerModelSwitchButton } = loadWebviewModule('components/composer/ComposerContextRing.tsx');
  const props = {
    label: 'deepseek-v4.1-flash',
    baseTitle: 'Switch model',
    language: 'en-US',
    controlsId: 'model-panel',
    onClick: () => {},
  };

  const mounted = dom.mount(h(ComposerModelSwitchButton, { ...props, compact: true, expanded: false }));

  const compact = dom.document.querySelector('.icon-button');
  assert.ok(compact, 'the compact control renders');
  assert.equal(compact.getAttribute('aria-haspopup'), 'dialog');
  assert.equal(compact.getAttribute('aria-expanded'), 'false');
  assert.equal(compact.getAttribute('aria-controls'), null, 'a closed panel is not named yet');
  assert.equal(compact.getAttribute('aria-pressed'), null, 'a disclosure is not a toggle button');

  mounted.rerender(h(ComposerModelSwitchButton, { ...props, compact: true, expanded: true }));
  const open = dom.document.querySelector('.icon-button');
  assert.equal(open.getAttribute('aria-expanded'), 'true');
  assert.equal(open.getAttribute('aria-controls'), 'model-panel', 'an open panel is named');

  mounted.rerender(h(ComposerModelSwitchButton, { ...props, compact: false, expanded: true }));
  const wide = dom.document.querySelector('.composer-secondary-button');
  assert.ok(wide, 'the labelled control renders');
  assert.equal(wide.getAttribute('aria-haspopup'), 'dialog');
  assert.equal(wide.getAttribute('aria-expanded'), 'true');
  assert.equal(wide.getAttribute('aria-controls'), 'model-panel');
});

test('the model menu lists its models in named groups, not in lists', (t) => {
  const dom = world(t);
  const { ComposerModelMenu } = loadWebviewModule('components/composer/ComposerModelMenu.tsx');
  const menuItems = [
    {
      id: 'm1',
      selectionKind: 'model',
      label: 'deepseek-v4.1-flash',
      model: 'deepseek-v4.1-flash',
      isActive: true,
      isSelectable: true,
    },
  ];

  dom.mount(
    h(ComposerModelMenu, {
      copy: { chatModel: 'Chat model' },
      panel: { panelId: 'model-panel', panelRef: React.createRef(), panelLabel: 'Choose model' },
      providerCopy: {
        modelPicker: { currentModel: 'Current model', onlyCurrentModel: 'You are using this model.' },
      },
      composerLanguage: 'en-US',
      localize: (_language, text) => text,
      providerConfig: {
        configured: true,
        protocol: 'openai',
        name: 'OpenCode Go',
        model: 'deepseek-v4.1-flash',
        resolvedModel: 'deepseek-v4.1-flash',
        baseUrl: 'https://api.example.com/v1',
        apiKeyConfigured: true,
        capabilities: {},
        providerProfiles: [
          { id: 'kimi', label: 'Kimi Core', model: 'kimi-k2.7-code', availableModels: ['kimi-k2.7-code'] },
        ],
        modelListStatus: 'idle',
      },
      menuItems,
      filteredMenuItems: menuItems,
      hasSavedProfiles: true,
      modelQuery: '',
      onModelQueryChange: () => {},
      modelSearchRef: { current: null },
      onRefreshModels: () => {},
      onSwitchModel: () => {},
      onSwitchProviderModel: () => {},
      onSetThinking: () => {},
      initialOptionLimit: 5,
    }),
  );

  const groups = Array.from(dom.document.querySelectorAll('.composer-provider-list'));
  assert.ok(groups.length >= 2, 'the active provider and every saved profile get their own list');
  for (const group of groups) {
    assert.equal(group.getAttribute('role'), 'group', 'a row of buttons is a group, not a list');
    assert.ok(group.getAttribute('aria-label'), 'and each group is named');
  }
  assert.equal(dom.document.querySelector('[role="list"]'), null, 'no list claims the model rows');
});

test('a citation chip describes itself with its hover preview', (t) => {
  const dom = world(t);
  const { CoachMessageParts } = loadWebviewModule('components/coach/CoachMessageParts.tsx');

  dom.mount(
    h(CoachMessageParts, {
      language: 'en-US',
      parts: [
        {
          type: 'citation',
          resourceId: 'res-1',
          label: 'guide.md',
          title: 'Guide',
          snippet: 'The quoted sentence from the guide.',
        },
      ],
    }),
  );

  const action = dom.document.querySelector('.resource-citation-chip__action');
  const preview = dom.document.querySelector('[data-testid="citation-hover-preview"]');
  assert.ok(action, 'the chip renders something to activate');
  assert.ok(preview, 'and the quoted text it previews');
  assert.equal(preview.getAttribute('role'), 'tooltip');
  assert.ok(preview.id, 'the preview has an id of its own');
  assert.equal(
    action.getAttribute('aria-describedby'),
    preview.id,
    'so a keyboard or screen-reader learner is told what the chip points at',
  );
});

/**
 * Wiring gate.
 *
 * The composer-modes hook reads the whole workbench context, so it cannot be
 * mounted here. What this checks is that it asks the tested questions — which
 * menus are panels, which focus hook contains them, which panels carry the
 * dialog contract — and that the openers are told what they opened. What those
 * lines then do is covered by the DOM tests in webviewModalFocus.test.js.
 */
test('the hook wires the panels to the tested contracts, and the openers announce them', () => {
  const sourceRoot = path.resolve(__dirname, '..', 'webview', 'src');
  const hook = fs.readFileSync(
    path.join(sourceRoot, 'app', 'useTrainingAttemptAndComposerModes.tsx'),
    'utf8',
  );
  const app = fs.readFileSync(path.join(sourceRoot, 'app', 'App.tsx'), 'utf8');
  const composer = fs.readFileSync(
    path.join(sourceRoot, 'components', 'composer', 'CoachComposer.tsx'),
    'utf8',
  );
  const bubble = fs.readFileSync(
    path.join(sourceRoot, 'components', 'coach', 'CoachMessageBubble.tsx'),
    'utf8',
  );

  assert.match(
    hook,
    /const composerPanelOpen = isComposerPanel\(openMenu\);/,
    'the hook asks the tested panel set instead of repeating its disjunction',
  );
  assert.match(
    hook,
    /useModalFocus\(\{\s*containerRef: composerPanelRef,\s*active: composerPanelOpen,/,
    'the shared focus hook is the one that contains the panel',
  );
  assert.match(
    hook,
    /resolveInitialFocus: openMenu === "model" \? firstEnabledInput : undefined,/,
    'the model panel starts in its search field',
  );
  assert.match(
    hook,
    /reopenKey: openMenu,/,
    'a panel that replaces another is a new surface for the focus hook',
  );
  assert.match(
    propsBlock(hook, 'ComposerResourcesMenu'),
    /panel=\{panel\}/,
    'the resources panel carries the dialog contract',
  );
  assert.match(
    propsBlock(hook, 'ComposerContextMenu'),
    /panel=\{panel\}/,
    'and so does the context panel',
  );
  assert.match(
    hook,
    /const modelMenuProps = \{\s*copy: t,\s*panel,/,
    'and so does the model panel',
  );
  assert.match(hook, /^ {4}composerPanelId,$/m, 'the opener is told which panel it opened');

  assert.match(app, /expanded=\{openMenu === "model"\}/, 'the model switch says whether its panel is open');
  assert.match(app, /controlsId=\{composerPanelId\}/, 'and names it');
  assert.match(app, /opensSurface: true,/, 'the resources row hands focus to the panel it opens');
  assert.match(
    app,
    /<div className="composer__queue-banner__header" role="status">/,
    'the queued-message summary is announced when the queue changes',
  );

  assert.match(
    composer,
    /if \(action\.opensSurface\) \{[\s\S]*?plusControlRef\.current\?\.querySelector<HTMLButtonElement>\("button"\)\?\.focus\(\);/,
    'the row parks focus on the trigger before it unmounts, so the panel can hand it back',
  );
  assert.match(
    composer,
    /className="composer__mention-list"[\s\S]*?role="listbox"/,
    'the mention listbox owns options only',
  );

  assert.match(
    bubble,
    /menuItemButtons\(moreMenuRef\.current\)\[0\]\?\.focus\(\);/,
    'the more menu opens on its first row',
  );
  assert.match(
    bubble,
    /resolveMenuKey\(event\.key, currentIndex, items\.length\)/,
    'and the tested menu contract owns its keys',
  );
});

test('a diagram is named by its label and described by the chart it draws', (t) => {
  const dom = world(t);
  const { MermaidDiagramView } = loadWebviewModule('components/coach/MermaidBlock.tsx');

  dom.mount(
    h(
      'div',
      null,
      h('span', { id: 'diagram-label' }, 'Flowchart'),
      h('span', { id: 'diagram-source', className: 'sr-only' }, 'graph TD; A-->B'),
      h(MermaidDiagramView, {
        svg: '<svg xmlns="http://www.w3.org/2000/svg"></svg>',
        className: 'message-mermaid__canvas',
        labelledBy: 'diagram-label',
        describedBy: 'diagram-source',
      }),
    ),
  );

  const host = dom.document.querySelector('[data-mermaid-host="true"]');
  assert.equal(host.getAttribute('role'), 'img', 'the diagram is one image, not a wall of SVG nodes');
  assert.equal(host.getAttribute('aria-labelledby'), 'diagram-label', 'named by the label the learner sees');
  assert.equal(host.getAttribute('aria-describedby'), 'diagram-source', 'and described by the chart it draws');
  assert.ok(dom.document.getElementById('diagram-source'), 'which is really in the document');
});

/**
 * Wiring gate.
 *
 * The DOM test above drives `MermaidDiagramView` with the ids a caller would
 * pass, because `MermaidBlock` cannot be mounted here: it renders through the
 * real mermaid renderer, which needs a browser. What this checks is that the
 * block really is that caller — that it hands the view the label it printed and
 * the chart it drew, and that both of those ids exist in the document.
 */
test('the mermaid block names the diagram with its label and describes it with its chart', () => {
  const source = fs.readFileSync(
    path.resolve(__dirname, '..', 'webview', 'src', 'components', 'coach', 'MermaidBlock.tsx'),
    'utf8',
  );

  assert.match(
    source,
    /<span className="message-mermaid__label eyebrow" id=\{labelId\}>/,
    'the label the learner sees carries the id the diagram is named by',
  );
  assert.match(
    source,
    /<span className="sr-only" id=\{sourceId\}>\s*\{chart\}\s*<\/span>/,
    'and the chart source is in the tree under the id the diagram is described by',
  );

  const view = propsBlock(source, 'MermaidDiagramView');
  assert.match(view, /labelledBy=\{labelId\}/, 'the block hands the view the label it printed');
  assert.match(view, /describedBy=\{sourceId\}/, 'and the chart it drew');
});

test('a checklist item says whether it is done, in words the reader can hear', (t) => {
  const dom = world(t);
  const { CoachMessageParts } = loadWebviewModule('components/coach/CoachMessageParts.tsx');

  dom.mount(
    h(CoachMessageParts, {
      language: 'en-US',
      parts: [
        {
          type: 'checklist',
          items: [
            { label: 'Read the guide', done: true },
            { label: 'Run the tests', done: false },
          ],
        },
      ],
    }),
  );

  const rows = Array.from(dom.document.querySelectorAll('.message-part__checklist li'));
  assert.equal(rows.length, 2, 'both items render');
  assert.deepEqual(
    rows.map((row) => row.firstElementChild.textContent),
    ['Done', 'To do'],
    'the state is a word in the learner\'s own language, not a raw protocol enum',
  );
  assert.deepEqual(
    rows.map((row) => row.firstElementChild.getAttribute('aria-hidden')),
    [null, null],
    'and it is not hidden from assistive technology',
  );
});

test('the thinking toggle keeps the summary the learner can see in its name', (t) => {
  const dom = world(t);
  const { CoachThinkingBlock } = loadWebviewModule('components/coach/CoachThinkingBlock.tsx');

  dom.mount(h(CoachThinkingBlock, { text: 'reasoning', language: 'en-US', durationMs: 1200 }));

  const toggle = dom.document.querySelector('[data-testid="coach-thinking-toggle"]');
  assert.equal(toggle.getAttribute('aria-label'), null, 'no aria-label replaces what the button shows');
  const visible = toggle.querySelector('.coach-thinking-block__label').textContent;
  assert.ok(visible.length > 0, 'the toggle shows a summary');
  assert.ok(
    toggle.textContent.includes(visible),
    'the visible summary is part of the accessible name',
  );
  assert.ok(
    toggle.textContent.trim().startsWith(toggle.querySelector('.sr-only').textContent.trim()),
    'and the expand/collapse action leads it',
  );
});

test('the copy button keeps its name and announces the result instead', async (t) => {
  const dom = world(t);
  const { RichCodeBlock } = loadWebviewModule('components/coach/RichCodeBlock.tsx');
  // Stub the 1400ms reset timer so heavy CPU load cannot reset 'Copied' before assertions.
  const origSetTimeout = dom.window.setTimeout;
  const origClearTimeout = dom.window.clearTimeout;
  const scheduled = new Map();
  let nextTimerId = 1;
  dom.window.setTimeout = (fn, delay, ...args) => {
    const id = nextTimerId++;
    scheduled.set(id, () => fn(...args));
    return id;
  };
  dom.window.clearTimeout = (id) => {
    scheduled.delete(id);
  };
  t.after(() => {
    dom.window.setTimeout = origSetTimeout;
    dom.window.clearTimeout = origClearTimeout;
  });
  // The real clipboard is what makes the copy succeed; without it the button
  // takes its failure path and nothing is ever announced.
  Object.defineProperty(globalThis.navigator, 'clipboard', {
    value: { writeText: async () => {} },
    configurable: true,
  });

  const mounted = dom.mount(h(RichCodeBlock, { code: 'const a = 1;', language: 'en-US', languageId: 'ts' }));

  const button = dom.document.querySelector('.code-block-copy-btn');
  const status = dom.document.querySelector('.code-block-header__actions [role="status"]');
  assert.ok(status, 'the result has a live region of its own');
  assert.equal(status.textContent, '', 'which is empty until something is copied');
  assert.equal(
    button.getAttribute('aria-label'),
    button.textContent,
    'the name still matches the label the learner sees before they copy',
  );

  dom.click(button);
  await dom.flush();

  const copied = dom.document.querySelector('.code-block-copy-btn');
  assert.equal(copied.textContent, 'Copied', 'the button shows the result');
  assert.equal(
    copied.getAttribute('aria-label'),
    'Copy',
    'but its name does not change under the learner: a name that flips is a silent change nobody announces',
  );
  assert.equal(
    dom.document.querySelector('.code-block-header__actions [role="status"]').textContent,
    'Copied',
    'the result is announced by the live region instead',
  );
  for (const [, cb] of [...scheduled.entries()]) {
    cb();
  }
  await dom.flush();
  assert.equal(dom.document.querySelector('.code-block-copy-btn').textContent, 'Copy');

  mounted.unmount();
});

test('the daily activity grid tells each day apart without colour', (t) => {
  const dom = world(t);
  const { UsageActivityGrid } = loadWebviewModule('components/settings/sections/AdvancedSettingsSection.tsx');

  dom.mount(
    h(UsageActivityGrid, {
      language: 'en-US',
      days: [
        { date: '2026-03-04', any_activity: true },
        { date: '2026-03-05', any_activity: false },
      ],
    }),
  );

  const grid = dom.document.querySelector('[data-usage-insights-daily="true"]');
  assert.equal(grid.getAttribute('role'), 'group', 'the grid is a group of days, not one opaque image');
  const cells = Array.from(grid.children);
  assert.deepEqual(
    cells.map((cell) => cell.textContent),
    ['2026-03-04: Active', '2026-03-05: No activity'],
    'each day says its date and whether anything happened',
  );
  assert.equal(
    cells[0].getAttribute('data-usage-activity'),
    'active',
    'an active day is marked, so the stylesheet can give it an edge forced colours keep',
  );
  assert.equal(
    cells[1].getAttribute('data-usage-activity'),
    'idle',
    'and an idle day is marked as idle, so the two states cannot collapse into one',
  );
  assert.equal(
    cells[0].style.border,
    '',
    'the edge is painted by the stylesheet, not by an inline style',
  );
});

test('a simple info row is an item of the list it sits in', (t) => {
  const dom = world(t);
  const { SimpleInfoRow } = loadWebviewModule('components/settings/SettingsControls.tsx');

  dom.mount(
    h('div', { role: 'list' }, h(SimpleInfoRow, { label: 'Cards', value: '3' })),
  );

  const row = dom.document.querySelector('.settings-sheet__simple-row');
  assert.equal(row.getAttribute('role'), 'listitem', 'a list whose children are plain divs reports no items');
});

test('a pull-down closes when focus leaves it', async (t) => {
  const dom = world(t);
  const { ChoiceList } = loadWebviewModule('components/settings/SettingsControls.tsx');

  dom.mount(
    h(
      'div',
      null,
      h(ChoiceList, {
        label: 'Protocol',
        items: [
          { label: 'OpenAI', value: 'openai' },
          { label: 'Anthropic', value: 'anthropic' },
        ],
        active: 'openai',
      }),
      h('button', { type: 'button', id: 'elsewhere' }, 'elsewhere'),
    ),
  );

  const trigger = dom.document.querySelector('.settings-choice__trigger');
  trigger.focus();
  dom.click(trigger);
  assert.equal(trigger.getAttribute('aria-expanded'), 'true', 'the list opens');

  dom.document.getElementById('elsewhere').focus();
  await dom.flush();
  assert.equal(
    trigger.getAttribute('aria-expanded'),
    'false',
    'a list that stays open behind focus that left it still claims a popup it no longer serves',
  );
});

test('the identity editor is named by the file it edits', (t) => {
  const dom = world(t);
  const { IdentityFileTabs } = loadWebviewModule('components/settings/IdentityFileTabs.tsx');

  dom.mount(
    h(IdentityFileTabs, {
      label: 'Identity files',
      tabs: [
        { key: 'soul', label: 'SOUL.md', editable: true },
        { key: 'user', label: 'USER.md', editable: false },
      ],
      activeKey: 'soul',
      onSelect: () => {},
      editableTag: 'Editable',
      readOnlyTag: 'Read only',
      soulDraft: 'I am the learner.',
      onSoulDraftChange: () => {},
      soulSaveStatus: 'idle',
      onSaveSoul: () => {},
      savingLabel: 'Saving',
      savedLabel: 'Saved',
      saveLabel: 'Save',
      fileContentOf: () => '',
      emptyLabel: 'Empty',
    }),
  );

  const editor = dom.document.querySelector('[data-identity-soul-editor="true"]');
  assert.ok(editor, 'the editable file renders a field');
  assert.equal(editor.getAttribute('aria-label'), 'SOUL.md', 'and the field is named by the file it edits');
});

/** The name assistive technology computes for a field, the way a browser would. */
function accessibleName(dom, field) {
  const labelledBy = field.getAttribute('aria-labelledby');
  return (
    field.getAttribute('aria-label') ||
    (labelledBy ? dom.document.getElementById(labelledBy)?.textContent : '') ||
    (field.id ? dom.document.querySelector(`label[for="${field.id}"]`)?.textContent : '') ||
    field.closest('label')?.textContent ||
    ''
  ).trim();
}

test('every field in the identity and memory panel is named, in the list and in the editor', (t) => {
  const dom = world(t);
  // The panel reads its memories from the workbench store, so the component
  // and the store have to come out of one bundle: two bundles would each
  // carry their own store and the seed below would reach neither.
  const { modules } = loadWebviewModules([
    'components/settings/IdentityAndMemoryPanel.tsx',
    'app/useWorkbenchState.ts',
  ]);
  const [panel, store] = modules;

  store.useWorkbenchState.setState((state) => ({
    data: {
      ...state.data,
      memory: {
        ...state.data.memory,
        personalMemoryItems: [
          {
            id: 'mem-1',
            kind: 'preference',
            content: 'Prefers short answers.',
            provenance: 'user_stated',
            status: 'active',
          },
        ],
        identityFiles: { soul: { content: 'I am the learner.', path: '/x/SOUL.md' } },
      },
    },
  }));

  dom.mount(
    h(panel.IdentityAndMemoryPanel, {
      controller: { language: 'en-US', answerMode: 'auto', teachingStyle: 'guided' },
    }),
  );

  const listed = Array.from(dom.document.querySelectorAll('input, textarea, select'));
  assert.ok(listed.length >= 8, 'the panel renders the profile, the memory composer and the identity editor');
  for (const field of listed) {
    assert.ok(
      accessibleName(dom, field).length > 0,
      `a ${field.tagName.toLowerCase()} in the panel has no accessible name`,
    );
  }

  const edit = dom.document.querySelector('[data-memory-edit="mem-1"]');
  assert.ok(edit, 'a remembered note can be edited');
  dom.click(edit);

  const editing = Array.from(dom.document.querySelectorAll('input, textarea, select'));
  assert.equal(editing.length, listed.length + 2, 'editing adds a kind picker and a content field');
  for (const field of editing) {
    assert.ok(
      accessibleName(dom, field).length > 0,
      `a ${field.tagName.toLowerCase()} in the memory editor has no accessible name`,
    );
  }
});

/**
 * Wiring gate.
 *
 * `SimpleInfoRow` is always a `role="listitem"`, and a listitem with no list
 * to own it is a broken relationship, not a harmless extra attribute. Every row
 * this component renders sits in a `settings-sheet__simple-list`, so requiring
 * that container to be a list keeps the relationship true wherever a new list
 * is added. What the rows themselves announce is covered by the DOM test above.
 */
test('every simple list is a list, so the rows it holds are items of it', () => {
  const settingsRoot = path.resolve(__dirname, '..', 'webview', 'src', 'components', 'settings');
  const files = [];
  const walk = (directory) => {
    for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
      const full = path.join(directory, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.name.endsWith('.tsx')) files.push(full);
    }
  };
  walk(settingsRoot);

  const containers = [];
  for (const file of files) {
    const source = fs.readFileSync(file, 'utf8');
    for (const match of source.matchAll(/<div className="settings-sheet__simple-list"([^>]*)>/g)) {
      containers.push({ file: path.basename(file), attrs: match[1] });
    }
  }
  assert.ok(containers.length >= 5, 'the settings tree renders several simple lists');
  for (const { file, attrs } of containers) {
    assert.match(
      attrs,
      /role="list"/,
      `${file}: a simple list without role="list" leaves the rows inside it without an owner`,
    );
  }
});

test('every field of the endpoint speed test is named', (t) => {
  const dom = world(t);
  const { ProviderEndpointSpeedTest } = loadWebviewModule(
    'components/settings/ProviderEndpointSpeedTest.tsx',
  );

  dom.mount(
    h(ProviderEndpointSpeedTest, {
      language: 'en-US',
      baseUrl: 'https://api.example.com',
      results: [],
      pending: false,
      onRun: () => {},
      onAdopt: () => {},
    }),
  );

  const opener = dom.document.querySelector('.settings-endpoint-speed button');
  assert.ok(opener, 'the speed test starts folded away');
  dom.click(opener);

  const fields = Array.from(dom.document.querySelectorAll('input, textarea, select'));
  assert.equal(fields.length, 1, 'the panel offers one field: another endpoint to time');
  assert.equal(
    accessibleName(dom, fields[0]),
    fields[0].getAttribute('placeholder'),
    'a placeholder is not a name — it vanishes the moment the field has content — so the field carries one of its own',
  );
});

test('every field of the custom skill form is named by the label the learner sees', (t) => {
  const dom = world(t);
  const { SkillsSettingsSection } = loadWebviewModule(
    'components/settings/sections/SkillsSettingsSection.tsx',
  );

  dom.mount(
    h(SkillsSettingsSection, {
      controller: {
        language: 'en-US',
        skillSharing: null,
        settingsGlobalCopy: { settingsSectionSkills: 'Skills' },
        customSkills: [],
        customSkillDraft: { trigger: '', title: '', prompt: '', detail: '' },
        setCustomSkillDraft: () => {},
        customSkillDescription: '',
        setCustomSkillDescription: () => {},
        customSkillGenerating: false,
        setCustomSkillGenerating: () => {},
        customSkillFormOpen: true,
        setCustomSkillFormOpen: () => {},
        customSkillSource: null,
        setCustomSkillSource: () => {},
        customSkillError: null,
        setCustomSkillError: () => {},
        onCoachDefaultsChange: () => {},
        onGenerateSkillDraft: () => {},
      },
    }),
  );

  const fields = Array.from(dom.document.querySelectorAll('input, textarea, select'));
  assert.equal(fields.length, 4, 'the form asks for a description, a trigger, a name and a prompt');
  for (const field of fields) {
    const name = accessibleName(dom, field);
    assert.ok(name.length > 0, `a ${field.tagName.toLowerCase()} in the skill form has no accessible name`);
  }
  assert.deepEqual(
    fields.map((field) => accessibleName(dom, field)),
    ['Describe the skill in one line', 'Trigger', 'Name', 'Prompt'],
    'and each one is named by the label printed beside it, not by its placeholder',
  );
});

/**
 * The second audit pass fixed what was silent; this one fixes what spoke in
 * the wrong voice. A test verdict arrived as the protocol's own enum, a blank
 * column as an English "Column 1", a table as an unnamed "table", a DOCX
 * preview as a hardcoded English sentence. And four controls described
 * themselves as something other than what they do: an inline prompt called
 * itself a modal alert dialog, one slider setting offered seven tab stops, a
 * history toggle opened a dialog without saying so, and a row of skills
 * offered the same unnamed "Remove skill" once per skill.
 */

const TRANSLATED_LOCALES = ['en-US', 'es-ES', 'fr-FR', 'de-DE', 'ja-JP', 'ko-KR', 'pt-BR'];

test('a test result says its verdict in words, not in the protocol enum', (t) => {
  const dom = world(t);
  const { CoachMessageParts } = loadWebviewModule('components/coach/CoachMessageParts.tsx');
  const part = { type: 'test_result', command: 'pytest -q', status: 'pass' };
  const verdict = () => dom.document.querySelector('.message-part__meta span');

  const mounted = dom.mount(h(CoachMessageParts, { language: 'en-US', parts: [part] }));
  assert.equal(verdict().textContent, ' | Passed', 'an English learner reads a word');
  assert.doesNotMatch(verdict().textContent, /\bpass\b/, 'and never the raw enum');

  mounted.rerender(h(CoachMessageParts, { language: 'zh-CN', parts: [part] }));
  assert.equal(verdict().textContent, ' | 通过', 'a Chinese learner reads one too');

  mounted.rerender(
    h(CoachMessageParts, { language: 'ja-JP', parts: [{ ...part, status: 'fail' }] }),
  );
  assert.equal(verdict().textContent, ' | 失敗', 'and so does a Japanese one');

  mounted.rerender(
    h(CoachMessageParts, { language: 'de-DE', parts: [{ ...part, status: 'unknown' }] }),
  );
  assert.equal(verdict().textContent, ' | Unbekannt', 'every verdict has a word in every language');

  mounted.rerender(
    h(CoachMessageParts, { language: 'en-US', parts: [{ ...part, status: 'skipped' }] }),
  );
  assert.equal(
    verdict().textContent,
    ' | skipped',
    'and a verdict this build does not know is shown as the sidecar sent it, never as "undefined"',
  );
});

test('a table names itself, and names a blank column in the learner\'s language', (t) => {
  const dom = world(t);
  const { StructuredTable } = loadWebviewModule('components/coach/parts/StructuredTable.tsx');
  const headers = () =>
    Array.from(dom.document.querySelectorAll('th')).map((cell) => cell.textContent);

  const mounted = dom.mount(
    h(StructuredTable, {
      columns: ['', 'Score'],
      rows: [['notes', '1']],
      columnFallbackLabel: '列',
      tableLabel: '数据表',
    }),
  );

  assert.equal(
    dom.document.querySelector('table').getAttribute('aria-label'),
    '数据表',
    'the table says what it is instead of reading as a bare "table"',
  );
  assert.deepEqual(
    headers(),
    ['列 1', 'Score'],
    'a column the model left blank is named in the learner\'s language',
  );

  mounted.rerender(
    h(StructuredTable, { columns: [], rows: [], columnFallbackLabel: '列', tableLabel: '数据表' }),
  );
  assert.deepEqual(headers(), ['列'], 'and a table with no columns at all still says something');

  mounted.rerender(h(StructuredTable, { columns: [''], rows: [['x']] }));
  assert.equal(
    dom.document.querySelector('table').getAttribute('aria-label'),
    null,
    'a caller that names nothing gets no invented name',
  );
  assert.deepEqual(headers(), ['Column 1'], 'and the English default stands');
});

/**
 * Wiring gate.
 *
 * The DOCX preview is a lazy component whose module pulls `docx-preview` and
 * `mammoth` into the graph, so the part cannot be mounted here without loading
 * the whole preview stack. What this checks is that the call site hands it a
 * localized fallback and that the table really carries that sentence in every
 * language — the default inside the component is English.
 */
test('the DOCX preview fallback comes from the copy table, at the call site', () => {
  const sourceRoot = path.resolve(__dirname, '..', 'webview', 'src');
  const parts = fs.readFileSync(
    path.join(sourceRoot, 'components', 'coach', 'CoachMessageParts.tsx'),
    'utf8',
  );
  const table = fs.readFileSync(
    path.join(sourceRoot, 'lib', 'i18n', 'segments', 'coachMessagePartsCopy.ts'),
    'utf8',
  );

  assert.match(
    parts,
    /fallbackLabel=\{copy\(language, "正在加载 DOCX 预览…"\)\}/,
    'the call site hands the lazy preview a localized fallback',
  );
  const entry = table.slice(table.indexOf('"正在加载 DOCX 预览…"'));
  assert.ok(entry.startsWith('"正在加载 DOCX 预览…"'), 'the table carries that key');
  for (const locale of TRANSLATED_LOCALES) {
    assert.ok(
      entry.slice(0, 600).includes(`"${locale}":`),
      `the fallback is translated into ${locale}`,
    );
  }
});

test('the expand toggle points at the code, and the footer repeat is not a second control', (t) => {
  const dom = world(t);
  const { RichCodeBlock } = loadWebviewModule('components/coach/RichCodeBlock.tsx');
  const code = Array.from({ length: 30 }, (_, index) => `const line${index} = ${index};`).join('\n');

  const mounted = dom.mount(h(RichCodeBlock, { code, language: 'en-US', languageId: 'ts' }));

  const toggle = dom.document.querySelector('[data-code-expand-toggle]');
  assert.equal(toggle.getAttribute('aria-expanded'), 'false', 'the block starts collapsed');
  const regionId = toggle.getAttribute('aria-controls');
  assert.ok(regionId, 'the toggle says what it opens');
  const region = dom.document.getElementById(regionId);
  assert.ok(region, 'and that region exists');
  assert.equal(toggle.contains(region), false, 'it is not the wrapper that contains the toggle');
  assert.equal(region.contains(toggle), false, 'nor an ancestor of the toggle itself');
  assert.match(region.textContent, /const line0 = 0;/, 'the region it points at is the code');

  const footer = dom.document.querySelector('.code-block-footer__btn');
  assert.ok(footer, 'the footer still offers the pointer a way to expand');
  assert.equal(
    footer.getAttribute('aria-hidden'),
    'true',
    'but it is not a second control in the accessibility tree',
  );
  assert.equal(footer.getAttribute('tabindex'), '-1', 'and not a second tab stop either');

  mounted.unmount();
});

test('the plan decision strip is a named group that describes itself', (t) => {
  const dom = world(t);
  const {
    modules: [planModule, i18nModule],
  } = loadWebviewModules(['components/plan/CoachPlanView.tsx', 'lib/i18n/context.tsx']);

  dom.mount(
    h(
      i18nModule.I18nProvider,
      { language: 'en-US' },
      h(planModule.CoachPlanView, {
        plan: null,
        primaryAction: { action: { id: 'noop', label: 'Go' }, title: '', detail: '' },
        composerDraftReplacement: {
          source: 'stage',
          title: 'Replace the draft?',
          detail: 'Your draft will be replaced by the plan.',
          cancelLabel: 'Keep draft',
          confirmLabel: 'Replace',
          onCancel: () => {},
          onConfirm: () => {},
        },
      }),
    ),
  );

  const strip = dom.document.querySelector('.coach-plan-view__decision-strip');
  assert.ok(strip, 'the prompt appears');
  assert.equal(strip.getAttribute('role'), 'group', 'it is a group: it traps nothing and hides nothing');
  assert.equal(strip.getAttribute('aria-modal'), null, 'and it claims no modality');
  assert.equal(strip.getAttribute('aria-label'), 'Replace the draft?', 'it is named by its own title');

  const detailId = strip.getAttribute('aria-describedby');
  assert.ok(detailId, 'and it points at its detail');
  const detail = dom.document.getElementById(detailId);
  assert.ok(detail, 'which is really in the document');
  assert.equal(detail.textContent, 'Your draft will be replaced by the plan.');
  assert.equal(
    dom.activeElement(),
    dom.document.querySelector('.coach-plan-view__actions-stack button'),
    'its first control takes focus, which is what a prompt is for',
  );
});

test('the thinking slider is one tab stop: the range input, not its six stops', (t) => {
  const dom = world(t);
  const { ThinkingIntensitySlider } = loadWebviewModule(
    'components/common/ThinkingIntensitySlider.tsx',
  );

  dom.mount(
    h(ThinkingIntensitySlider, { value: 'medium', onChange: () => {}, language: 'en-US' }),
  );

  const stops = Array.from(dom.document.querySelectorAll('[data-thinking-preset]'));
  assert.equal(stops.length, 6, 'the six stops are rendered for the pointer');
  for (const stop of stops) {
    assert.equal(
      stop.getAttribute('tabindex'),
      '-1',
      `the ${stop.getAttribute('data-thinking-preset')} stop must not add a tab stop`,
    );
  }

  const range = dom.document.querySelector('input[type="range"]');
  assert.equal(range.getAttribute('tabindex'), null, 'the range input needs no tabindex of its own');
  assert.ok(range.getAttribute('aria-valuetext'), 'and it carries the value a screen reader reads');
});

test('a capture validation failure is an alert, and the receipt that follows stays a status', (t) => {
  const dom = world(t);
  const { ResourceCaptureDialog } = loadWebviewModule(
    'components/resources/ResourceCaptureDialog.tsx',
  );

  dom.mount(
    h(ResourceCaptureDialog, {
      language: 'en-US',
      knowledgeBases: [],
      message: 'Saved to the library.',
      onClose: () => {},
      onSubmit: async () => {},
    }),
  );

  const receipt = dom.document.querySelector('.resource-capture__message');
  assert.equal(receipt.getAttribute('role'), 'status', 'a receipt is announced politely');
  assert.equal(receipt.textContent, 'Saved to the library.');

  dom.click(dom.document.querySelector('[data-capture-submit]'));

  const failure = dom.document.querySelector('.resource-capture__message');
  assert.equal(failure.getAttribute('role'), 'alert', 'a validation failure interrupts');
  assert.ok(failure.textContent.trim().length > 0, 'and says what is wrong');
  assert.notEqual(failure.textContent, 'Saved to the library.', 'instead of repeating the receipt');
});

test('the history toggle says that it opens a dialog', (t) => {
  const dom = world(t);
  const { AppShell } = loadWebviewModule('app/AppShell.tsx');

  dom.mount(
    h(AppShell, {
      language: 'en-US',
      direction: 'ltr',
      activeView: 'coach',
      historyOpen: false,
      onHistory: () => {},
      onNavigate: () => {},
      children: null,
    }),
  );

  const history = dom.document.querySelector('[data-testid="trainer-history-toggle"]');
  assert.equal(history.getAttribute('aria-haspopup'), 'dialog', 'the toggle announces what it opens');
  assert.equal(history.getAttribute('aria-expanded'), 'false', 'and whether it is open');
});

test('a skill row names the skill its remove button removes', (t) => {
  const dom = world(t);
  const { SkillsSettingsSection } = loadWebviewModule(
    'components/settings/sections/SkillsSettingsSection.tsx',
  );

  dom.mount(
    h(SkillsSettingsSection, {
      controller: {
        language: 'en-US',
        skillSharing: null,
        settingsGlobalCopy: { settingsSectionSkills: 'Skills' },
        customSkills: [
          { id: 's1', trigger: '$weekly', title: 'Weekly report', detail: '' },
          { id: 's2', trigger: '$recap', title: 'Session recap', detail: '' },
        ],
        customSkillDraft: { trigger: '', title: '', prompt: '', detail: '' },
        setCustomSkillDraft: () => {},
        customSkillDescription: '',
        setCustomSkillDescription: () => {},
        customSkillGenerating: false,
        setCustomSkillGenerating: () => {},
        customSkillFormOpen: false,
        setCustomSkillFormOpen: () => {},
        customSkillSource: null,
        setCustomSkillSource: () => {},
        customSkillError: null,
        setCustomSkillError: () => {},
        onCoachDefaultsChange: () => {},
        onGenerateSkillDraft: () => {},
      },
    }),
  );

  const removes = Array.from(dom.document.querySelectorAll('.settings-skill-row__remove'));
  assert.equal(removes.length, 2, 'both custom skills offer a remove button');
  assert.deepEqual(
    removes.map((button) => button.getAttribute('aria-label')),
    ['Remove skill: Weekly report', 'Remove skill: Session recap'],
    'and each one says which skill it removes',
  );
});

/**
 * Wiring gate.
 *
 * The activity rail is rendered by the workbench hook, which reads the whole
 * workbench context and cannot be mounted here. What this checks is the one
 * line that matters: a live region has to exist before the content it
 * announces changes, so the rail's region is not mounted and unmounted with
 * the stream.
 */
test('the activity rail keeps its live region mounted while the stream comes and goes', () => {
  const source = fs.readFileSync(
    path.resolve(__dirname, '..', 'webview', 'src', 'app', 'useWorkbenchSurfaceRenderers.tsx'),
    'utf8',
  );

  assert.match(source, /aria-live="polite"/, 'the rail carries a live region of its own');
  assert.doesNotMatch(
    source,
    /aria-live=\{streaming\.isStreaming/,
    'and never mounts it only while a stream is running',
  );
});
