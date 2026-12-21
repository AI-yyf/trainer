'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const { createDomWorld, React } = require('./helpers/webviewDomWorld');
const { loadWebviewModule, loadWebviewModuleAsync } = require('./helpers/loadWebviewModule');

/**
 * Keyboard behaviour of the resource library tree and its popup menus.
 *
 * A tree is one tab stop: the arrow keys walk it, and everything a row can do
 * is reachable from the row's own keys. Three things used to break that. A
 * folder node is a `role="group"` container, so moving focus to a folder
 * landed on the container and announced a nameless state instead of the toggle
 * that opens it. Every row carried three inline buttons, which meant four tab
 * stops for every resource in the library. And the menus those buttons open
 * never took focus, so their items — the only way to delete, export or move a
 * resource — sat at the end of the document, behind the whole tree.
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

const RESOURCE = {
  id: 'r1',
  title: 'notes.md',
  kind: 'markdown',
  status: 'ready',
  source: 'notes.md',
};

function leafNode(overrides = {}) {
  return {
    id: 'resource:r1',
    label: 'notes.md',
    kind: 'resource',
    resource: RESOURCE,
    children: [],
    ...overrides,
  };
}

function folderNode(overrides = {}) {
  return {
    id: 'c1',
    label: 'Notes',
    kind: 'collection',
    collectionKind: 'directory',
    folderPath: 'Notes',
    children: [],
    ...overrides,
  };
}

function treeProps(overrides = {}) {
  return {
    depth: 0,
    language: 'en-US',
    expandedIds: new Set(),
    selectedResourceId: null,
    activeTreeItemId: null,
    dropTargetFolderPath: null,
    onToggle: () => {},
    onOpen: () => {},
    onMenu: () => {},
    onActiveTreeItemChange: () => {},
    onMoveTreeFocus: () => {},
    ...overrides,
  };
}

test('the focus target of a folder is the toggle that opens it', (t) => {
  const dom = world(t);
  const { resolveTreeFocusTarget } = loadWebviewModule('lib/resourceTreeFocus.ts');

  const group = dom.document.createElement('div');
  group.setAttribute('role', 'group');
  group.innerHTML = `
    <span hidden>2</span>
    <section class="collapse-section collapse-section--level-1">
      <div class="collapse-section__header-row">
        <button type="button" class="collapse-section__header" aria-expanded="false"></button>
        <span class="collapse-section__actions"></span>
      </div>
      <div class="collapse-section__body-wrap">
        <section class="collapse-section collapse-section--level-2">
          <div class="collapse-section__header-row">
            <button type="button" class="collapse-section__header" id="nested"></button>
          </div>
        </section>
      </div>
    </section>`;
  dom.document.body.append(group);

  const ownHeader = group.querySelector('.collapse-section__header');
  assert.equal(
    resolveTreeFocusTarget(group),
    ownHeader,
    'the folder hands focus to its own toggle, not to the container',
  );
  assert.notEqual(ownHeader.id, 'nested', 'and not to a nested folder further down');

  const row = dom.document.createElement('div');
  row.setAttribute('role', 'treeitem');
  dom.document.body.append(row);
  assert.equal(resolveTreeFocusTarget(row), row, 'a resource row is its own focus target');

  const bare = dom.document.createElement('div');
  bare.setAttribute('role', 'group');
  dom.document.body.append(bare);
  assert.equal(
    resolveTreeFocusTarget(bare),
    bare,
    'a group with no toggle inside it keeps focus where it was asked to go',
  );
});

test('a resource row is one tab stop, and its inline buttons are pointer shortcuts', async (t) => {
  const dom = world(t);
  const { ResourceTreeItem } = await loadWebviewModuleAsync(
    'components/resources/ResourceTreeItem.tsx',
  );

  dom.mount(
    h(
      ResourceTreeItem,
      treeProps({
        node: leafNode(),
        activeTreeItemId: 'resource:r1',
        onRenameResource: () => {},
        onAsk: () => {},
      }),
    ),
  );

  const row = dom.document.querySelector('[role="treeitem"]');
  assert.equal(row.getAttribute('tabindex'), '0', 'the row itself carries the tree tab stop');

  const buttons = Array.from(row.querySelectorAll('.resources-library-tree__actions button'));
  assert.equal(buttons.length, 3, 'rename, ask and the row menu are all rendered');
  for (const button of buttons) {
    assert.equal(
      button.getAttribute('tabindex'),
      '-1',
      `${button.getAttribute('aria-label')} must not add a tab stop to every row`,
    );
  }
  assert.match(
    row.getAttribute('aria-keyshortcuts'),
    /Shift\+F10/,
    'the row says that its menu has a key, because that is where its actions live now',
  );
  assert.equal(
    row.querySelector('.resources-library-tree__menu').getAttribute('aria-haspopup'),
    'menu',
    'and the button that opens it says what it opens',
  );
});

test('moving up from a resource row does not collapse the folder it leaves', async (t) => {
  const dom = world(t);
  const { ResourceTreeItem } = await loadWebviewModuleAsync(
    'components/resources/ResourceTreeItem.tsx',
  );
  const toggled = [];
  const moved = [];

  dom.mount(
    h(
      ResourceTreeItem,
      treeProps({
        node: folderNode({ children: [leafNode()] }),
        expandedIds: new Set(['c1']),
        activeTreeItemId: 'resource:r1',
        onToggle: (id) => toggled.push(id),
        onMoveTreeFocus: (id) => moved.push(id),
      }),
    ),
  );

  const row = dom.document.querySelector('[role="treeitem"]');
  dom.keydown(row, 'ArrowLeft');

  assert.deepEqual(moved, ['c1'], 'focus moves up to the folder');
  assert.deepEqual(toggled, [], 'and the folder stays open: a leaf only asks to leave');
});

test('a folder toggle is the tree tab stop only while the folder is the active node', async (t) => {
  const dom = world(t);
  const { ResourceTreeItem } = await loadWebviewModuleAsync(
    'components/resources/ResourceTreeItem.tsx',
  );

  const mounted = dom.mount(
    h(ResourceTreeItem, treeProps({ node: folderNode(), activeTreeItemId: 'c1' })),
  );

  const header = dom.document.querySelector('.collapse-section__header');
  assert.equal(header.getAttribute('tabindex'), '0', 'the active folder is reachable by Tab');

  mounted.rerender(
    h(ResourceTreeItem, treeProps({ node: folderNode(), activeTreeItemId: 'resource:r1' })),
  );
  assert.equal(
    dom.document.querySelector('.collapse-section__header').getAttribute('tabindex'),
    '-1',
    'and every other folder is reached with the arrow keys instead',
  );
});

test('roving focus follows the control that was focused, not the folder around it', async (t) => {
  const dom = world(t);
  const { ResourceTreeItem } = await loadWebviewModuleAsync(
    'components/resources/ResourceTreeItem.tsx',
  );
  const reported = [];

  dom.mount(
    h(
      ResourceTreeItem,
      treeProps({
        node: folderNode({ children: [leafNode()] }),
        expandedIds: new Set(['c1']),
        onActiveTreeItemChange: (id) => reported.push(id),
      }),
    ),
  );

  dom.document.querySelector('.collapse-section__header').focus();
  assert.deepEqual(reported, ['c1'], 'focusing the toggle makes its folder the active node');

  dom.document.querySelector('[role="treeitem"]').focus();
  assert.deepEqual(
    reported,
    ['c1', 'resource:r1'],
    'focusing a row inside it reports the row, and never the folder again',
  );
});

test('a folder opens its own menu from the keyboard, and a row opens its own', async (t) => {
  const dom = world(t);
  const { ResourceTreeItem } = await loadWebviewModuleAsync(
    'components/resources/ResourceTreeItem.tsx',
  );
  const folderMenus = [];
  const rowMenus = [];

  dom.mount(
    h(
      ResourceTreeItem,
      treeProps({
        node: folderNode({ children: [leafNode()] }),
        expandedIds: new Set(['c1']),
        onMenu: (resource) => rowMenus.push(resource.id),
        onFolderMenu: (folderPath, label) => folderMenus.push(`${folderPath}:${label}`),
      }),
    ),
  );

  const header = dom.document.querySelector('.collapse-section__header');
  const folderEvent = dom.keydown(header, 'F10', { shiftKey: true });
  assert.deepEqual(folderMenus, ['Notes:Notes'], 'Shift+F10 on the toggle opens the folder menu');
  assert.equal(folderEvent.defaultPrevented, true, 'and the browser does not open its own');

  const row = dom.document.querySelector('[role="treeitem"]');
  dom.keydown(row, 'F10', { shiftKey: true });
  assert.deepEqual(rowMenus, ['r1'], 'the row answers the same key with its own menu');
  assert.deepEqual(folderMenus, ['Notes:Notes'], 'and the folder above it stays out of it');
});

test('a folder keeps its header shortcuts out of the tab order', async (t) => {
  const dom = world(t);
  const { ResourceTreeItem } = await loadWebviewModuleAsync(
    'components/resources/ResourceTreeItem.tsx',
  );

  dom.mount(
    h(
      ResourceTreeItem,
      treeProps({
        node: folderNode(),
        activeTreeItemId: 'c1',
        onRenameFolder: () => {},
        onEnterFolder: () => {},
        onFolderMenu: () => {},
      }),
    ),
  );

  const buttons = Array.from(
    dom.document.querySelectorAll('.resources-finder-folder-actions button'),
  );
  assert.equal(buttons.length, 3, 'rename, open and the folder menu are all rendered');
  for (const button of buttons) {
    assert.equal(
      button.getAttribute('tabindex'),
      '-1',
      `${button.getAttribute('aria-label')} must not add a tab stop to every folder`,
    );
  }
  assert.equal(
    dom.document.querySelector('.resources-finder-folder-actions .resources-library-tree__menu')
      .getAttribute('aria-haspopup'),
    'menu',
    'and the button that opens the folder menu says what it opens',
  );
});

test('the add-files control of an empty folder stays reachable on the folder itself', async (t) => {
  const dom = world(t);
  const { ResourceTreeItem } = await loadWebviewModuleAsync(
    'components/resources/ResourceTreeItem.tsx',
  );

  const mounted = dom.mount(
    h(
      ResourceTreeItem,
      treeProps({
        node: folderNode(),
        expandedIds: new Set(['c1']),
        activeTreeItemId: 'c1',
        onQuickAddToFolder: () => {},
        quickAddFilesLabel: 'Add files',
      }),
    ),
  );

  const addFiles = dom.document.querySelector('.resources-finder-empty-action');
  assert.equal(
    addFiles.getAttribute('tabindex'),
    '0',
    'the folder the learner stands on keeps its own add-files control',
  );

  mounted.rerender(
    h(
      ResourceTreeItem,
      treeProps({
        node: folderNode(),
        expandedIds: new Set(['c1']),
        activeTreeItemId: 'resource:r1',
        onQuickAddToFolder: () => {},
        quickAddFilesLabel: 'Add files',
      }),
    ),
  );
  assert.equal(
    dom.document.querySelector('.resources-finder-empty-action').getAttribute('tabindex'),
    '-1',
    'and every other folder keeps it out of the way',
  );
});

test('a menu takes focus when it opens, walks its items, and hands focus back', (t) => {
  const dom = world(t);
  const {
    focusFirstMenuItem,
    moveMenuItemFocus,
    resolveMenuTrigger,
    restoreMenuTriggerFocus,
  } = loadWebviewModule('lib/menuKeyboard.ts');

  const trigger = dom.document.createElement('button');
  trigger.id = 'trigger';
  const menu = dom.document.createElement('div');
  menu.setAttribute('role', 'menu');
  menu.innerHTML = `
    <button type="button" role="menuitem" disabled>Open</button>
    <button type="button" role="menuitem">Ask coach</button>
    <button type="button" role="menuitem">Rename</button>`;
  dom.document.body.append(trigger, menu);
  const [disabled, ask, rename] = Array.from(menu.querySelectorAll('[role="menuitem"]'));

  assert.equal(focusFirstMenuItem(menu), true, 'opening a menu focuses something');
  assert.equal(dom.activeElement(), ask, 'and it skips the item that cannot be activated');

  assert.equal(moveMenuItemFocus(menu, 'ArrowDown'), true);
  assert.equal(dom.activeElement(), rename, 'the arrow keys walk the items');
  assert.equal(moveMenuItemFocus(menu, 'ArrowDown'), true);
  assert.equal(dom.activeElement(), ask, 'and wrap at the end');
  assert.equal(moveMenuItemFocus(menu, 'ArrowUp'), true);
  assert.equal(dom.activeElement(), rename, 'in both directions');
  assert.equal(moveMenuItemFocus(menu, 'Home'), true);
  assert.equal(dom.activeElement(), ask, 'Home lands on the first item that works');
  assert.equal(moveMenuItemFocus(menu, 'End'), true);
  assert.equal(dom.activeElement(), rename, 'End on the last one');
  assert.equal(moveMenuItemFocus(menu, 'a'), false, 'a letter is not the menu’s key to answer');
  assert.equal(dom.activeElement(), rename, 'and focus stays where it was');
  assert.equal(focusFirstMenuItem(null), false, 'a menu that is not there focuses nothing');

  // Closing with focus still inside the menu: the trigger gets it back.
  restoreMenuTriggerFocus(trigger, menu);
  assert.equal(dom.activeElement(), trigger, 'closing hands focus back to what opened the menu');

  // An action that moved focus somewhere of its own keeps it.
  const dialogButton = dom.document.createElement('button');
  dom.document.body.append(dialogButton);
  dialogButton.focus();
  restoreMenuTriggerFocus(trigger, menu);
  assert.equal(dom.activeElement(), dialogButton, 'a control that claimed focus keeps it');

  // Nothing claimed focus: the trigger is the only sensible place to be.
  dom.document.body.focus();
  restoreMenuTriggerFocus(trigger, menu);
  assert.equal(dom.activeElement(), trigger, 'with nothing else focused, focus returns');

  // A trigger that left the document with the row it belonged to.
  const detached = dom.document.createElement('button');
  dom.document.body.focus();
  restoreMenuTriggerFocus(detached, menu);
  assert.equal(dom.activeElement(), dom.document.body, 'a trigger that is gone focuses nothing');
  assert.notEqual(dom.activeElement(), disabled, 'and the item that cannot be activated never had it');

  // The control a closing menu returns focus to.
  const fallback = dom.document.createElement('button');
  dom.document.body.append(fallback);
  assert.equal(
    resolveMenuTrigger(trigger, fallback),
    trigger,
    'focus goes back to the control that held it when the menu opened',
  );
  assert.equal(
    resolveMenuTrigger(dom.document.body, fallback),
    fallback,
    'and a host that never moved focus falls back to the element the event came from',
  );
  assert.equal(
    resolveMenuTrigger(null, fallback),
    fallback,
    'and so does a document with nothing focused at all',
  );
});

/**
 * Wiring gate.
 *
 * `ResourcesWorkbenchView` reads the whole workbench context, so it cannot be
 * mounted here. What this checks is that the two places that move focus inside
 * the tree ask the tested question, that the tree's single tab stop can land on
 * a folder, and that both menus are wired to the tested keyboard contract.
 */
function readResourcesWorkbenchCombinedSource() {
  const dir = path.resolve(__dirname, '..', 'webview', 'src', 'components', 'resources');
  const workbenchDir = path.join(dir, 'workbench');
  const parts = [fs.readFileSync(path.join(dir, 'ResourcesWorkbenchView.tsx'), 'utf8')];
  if (fs.existsSync(workbenchDir)) {
    for (const name of fs.readdirSync(workbenchDir).sort()) {
      if (/\.(?:ts|tsx)$/.test(name)) {
        parts.push(fs.readFileSync(path.join(workbenchDir, name), 'utf8'));
      }
    }
  }
  return parts.join('\n');
}

test('the workbench moves tree focus to the toggle, and wires both menus to the keyboard', () => {
  const source = readResourcesWorkbenchCombinedSource();

  assert.match(
    source,
    /import \{ resolveTreeFocusTarget \} from "(?:\.\.\/)+lib\/resourceTreeFocus";/,
    'the view uses the tested focus rule',
  );
  assert.match(
    source,
    /resolveTreeFocusTarget\(pendingTreeItem\)\.focus\(\);/,
    'a pending tree focus lands on the folder toggle, not on the group container',
  );
  assert.match(
    source,
    /const focusTreeItem = \(item: HTMLElement \| undefined\) => \{/,
    'the arrow keys resolve their target the same way',
  );
  assert.match(source, /focusTreeItem\(items\[0\]\);/, 'Home resolves too');
  assert.match(source, /focusTreeItem\(items\[items\.length - 1\]\);/, 'and End');
  assert.match(source, /focusTreeItem\(items\[nextIndex\]\);/, 'and the arrows');
  assert.match(
    source,
    /activeTreeItemId && renderedTreeItemIds\.includes\(activeTreeItemId\)/,
    'the single tab stop may sit on a folder, not only on a row',
  );
  assert.match(
    source,
    /: renderedTreeItemIds\[0\] \?\? null;/,
    'and falls back to the first node on screen',
  );

  assert.match(
    source,
    /import \{\s*focusFirstMenuItem,\s*moveMenuItemFocus,\s*resolveMenuTrigger,\s*restoreMenuTriggerFocus,?\s*\} from "(?:\.\.\/)+lib\/menuKeyboard";/,
    'the menus use the tested keyboard contract',
  );
  assert.match(
    source,
    /resolveMenuTrigger\(document\.activeElement, event\.currentTarget\)/,
    'and the control a menu hands focus back to is the one that held it when the menu opened',
  );
  assert.match(
    source,
    /window\.requestAnimationFrame\(\(\) => focusFirstMenuItem\(rowMenuRef\.current\)\);/,
    'the row menu takes focus when it opens',
  );
  assert.match(
    source,
    /window\.requestAnimationFrame\(\(\) => focusFirstMenuItem\(folderRowMenuRef\.current\)\);/,
    'and so does the folder menu',
  );
  const restores = source.match(
    /window\.requestAnimationFrame\(\(\) => restoreMenuTriggerFocus\(trigger, menu\)\);/g,
  );
  assert.equal(restores?.length, 2, 'both menus hand focus back when they close');
  assert.match(source, /ref=\{rowMenuRef\}/, 'the row menu is the element those helpers read');
  assert.match(source, /ref=\{folderRowMenuRef\}/, 'and so is the folder menu');
  assert.match(
    source,
    /onKeyDown=\{\(event\) => handlePopupMenuKeyDown\(event, closeResourceRowMenu\)\}/,
    'the row menu answers Tab and the arrow keys',
  );
  assert.match(
    source,
    /onKeyDown=\{\(event\) => handlePopupMenuKeyDown\(event, closeFolderRowMenu\)\}/,
    'and the folder menu does too',
  );
  const handler = source.slice(
    source.indexOf('const handlePopupMenuKeyDown'),
    source.indexOf('const openResourceRowMenu'),
  );
  assert.match(handler, /event\.key === "Tab"/, 'Tab is a key the menu answers');
  assert.match(handler, /event\.preventDefault\(\);\n\s*close\(\);/, 'by closing instead of walking on');
  assert.match(
    handler,
    /if \(moveMenuItemFocus\(event\.currentTarget, event\.key\)\) \{/,
    'and the arrow keys go to the tested walker, which stops the browser only for the keys it handled',
  );
});

/**
 * An inline rename puts a form — a field and two buttons — where the folder's
 * title sits. A form inside a `<button>` is invalid HTML: the browser
 * re-parents it and assistive technology reads the field as button content.
 * And a right click inside that field used to reach the row's own menu, which
 * took away the browser's menu and with it paste, copy and select-all.
 */

test('a folder being renamed does not put its form inside the header toggle', async (t) => {
  const dom = world(t);
  const { ResourceTreeItem } = await loadWebviewModuleAsync(
    'components/resources/ResourceTreeItem.tsx',
  );

  const mounted = dom.mount(
    h(
      ResourceTreeItem,
      treeProps({
        node: folderNode(),
        activeTreeItemId: 'c1',
        editingFolderPath: 'Notes',
        inlineRenameValue: 'Notes',
        cancelLabel: 'Cancel',
      }),
    ),
  );

  const header = dom.document.querySelector('.collapse-section__header');
  assert.equal(header.tagName, 'DIV', 'the header is content, not a toggle, while it is being renamed');
  assert.equal(header.hasAttribute('aria-expanded'), false, 'and it claims no expanded state');
  assert.equal(header.hasAttribute('aria-controls'), false, 'nor a body it controls');
  assert.equal(
    dom.document.querySelector('button .resources-inline-rename'),
    null,
    'no interactive content is nested inside a button',
  );
  assert.ok(
    header.querySelector('.resources-inline-rename input'),
    'the rename field is still there, inside the header it replaces the title in',
  );

  mounted.rerender(
    h(ResourceTreeItem, treeProps({ node: folderNode(), activeTreeItemId: 'c1' })),
  );
  const toggle = dom.document.querySelector('.collapse-section__header');
  assert.equal(toggle.tagName, 'BUTTON', 'and it is a toggle again once the rename is over');
  assert.equal(toggle.getAttribute('aria-expanded'), 'false');
});

test('a right click inside a rename field keeps the browser menu, not the row menu', async (t) => {
  const dom = world(t);
  const { ResourceTreeItem } = await loadWebviewModuleAsync(
    'components/resources/ResourceTreeItem.tsx',
  );
  const rowMenus = [];
  const folderMenus = [];

  const mounted = dom.mount(
    h(
      ResourceTreeItem,
      treeProps({
        node: folderNode({ children: [leafNode()] }),
        expandedIds: new Set(['c1']),
        editingResourceId: 'r1',
        editingFolderPath: 'Notes',
        inlineRenameValue: 'notes.md',
        cancelLabel: 'Cancel',
        onMenu: (resource) => rowMenus.push(resource.id),
        onFolderMenu: (folderPath) => folderMenus.push(folderPath),
      }),
    ),
  );

  for (const [selector, opened, label] of [
    ['[data-inline-rename="resource"] input', rowMenus, 'the row menu'],
    ['[data-inline-rename="folder"] input', folderMenus, 'the folder menu'],
  ]) {
    const input = dom.document.querySelector(selector);
    assert.ok(input, `${selector} is on screen`);
    const event = new dom.window.Event('contextmenu', { bubbles: true, cancelable: true });
    dom.act(() => {
      input.dispatchEvent(event);
    });
    assert.deepEqual(opened, [], `${label} stays out of a right click on the field`);
    assert.equal(
      event.defaultPrevented,
      false,
      'and the browser keeps its own menu, so paste and copy still work',
    );
  }

  // The menus still answer a right click on the node itself.
  mounted.rerender(
    h(
      ResourceTreeItem,
      treeProps({
        node: folderNode({ children: [leafNode()] }),
        expandedIds: new Set(['c1']),
        onMenu: (resource) => rowMenus.push(resource.id),
        onFolderMenu: (folderPath) => folderMenus.push(folderPath),
      }),
    ),
  );
  const row = dom.document.querySelector('[role="treeitem"]');
  const rowEvent = new dom.window.Event('contextmenu', { bubbles: true, cancelable: true });
  dom.act(() => {
    row.dispatchEvent(rowEvent);
  });
  assert.deepEqual(rowMenus, ['r1'], 'the row still opens its own menu');
});

test('an inline rename hands focus back to the node it renamed', (t) => {
  const { directoryCollectionNodeId } = loadWebviewModule(
    'components/resources/resourceWorkbenchHelpers.ts',
  );

  // The folder a rename lands on is a new node, so the id the tree will render
  // has to be derived the way the builder derives it.
  assert.equal(
    directoryCollectionNodeId('Notes/Sub folder'),
    'collection:directory:Notes/Sub%20folder',
  );
  assert.equal(directoryCollectionNodeId('Notes'), 'collection:directory:Notes');

  const source = readResourcesWorkbenchCombinedSource();
  assert.match(
    source,
    /onInlineRenameCancel=\{\(\) => \{\n\s*\/\/[^\n]*\n\s*\/\/[^\n]*\n\s*\/\/[^\n]*\n\s*setPendingTreeFocusId\(activeTreeItemId\);/,
    'cancelling a rename asks for the node that was being renamed',
  );
  assert.match(
    source,
    /const targetResourceId = prompt\.resourceId;\n\s*setPendingTreeFocusId\(activeTreeItemId\);/,
    'so does renaming a resource',
  );
  assert.match(
    source,
    /setPendingTreeFocusId\(directoryCollectionNodeId\(targetPath\)\);/,
    'and a folder rename points at the folder under its new path',
  );
});
