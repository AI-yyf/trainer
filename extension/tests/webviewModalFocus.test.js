'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const { createDomWorld, React } = require('./helpers/webviewDomWorld');
const { loadWebviewModule } = require('./helpers/loadWebviewModule');

/**
 * Modal focus behaviour.
 *
 * `aria-modal` alone changes nothing a keyboard learner can feel: focus stays
 * where it was, Tab walks out of the dialog, and closing drops focus on the
 * document body. These tests drive the real components — the shared hook, the
 * app-shell overlay, the image lightbox and the capture dialog — and assert
 * what focus does at each step.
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

function elementById(document, id) {
  const element = document.getElementById(id);
  assert.ok(element, `expected an element with id "${id}"`);
  return element;
}

function ModalHarness({ open, onEscape, hiddenLast = false, escapeStopper = false }) {
  const { useModalFocus } = loadWebviewModule('lib/modalFocus.ts');
  const containerRef = React.useRef(null);
  useModalFocus({ containerRef, active: open, onEscape });
  return h(
    'div',
    null,
    h('button', { type: 'button', id: 'opener' }, 'open'),
    h('button', { type: 'button', id: 'outside' }, 'outside'),
    open
      ? h(
          'div',
          {
            id: 'dialog',
            ref: containerRef,
            role: 'dialog',
            'aria-modal': 'true',
            tabIndex: -1,
          },
          h('button', { type: 'button', id: 'first' }, 'first'),
          h('button', { type: 'button', id: 'middle' }, 'middle'),
          hiddenLast
            ? h('button', { type: 'button', id: 'hidden', hidden: true }, 'hidden')
            : h('button', { type: 'button', id: 'last' }, 'last'),
          escapeStopper
            ? h(
                'button',
                {
                  type: 'button',
                  id: 'stopper',
                  onKeyDown: (event) => {
                    if (event.key === 'Escape') {
                      event.preventDefault();
                    }
                  },
                },
                'stopper',
              )
            : null,
        )
      : null,
  );
}

test('a modal surface takes focus, keeps Tab inside it and hands focus back', (t) => {
  const dom = world(t);
  const escapes = [];
  const onEscape = () => escapes.push('escape');
  const mounted = dom.mount(h(ModalHarness, { open: false, onEscape }));

  elementById(dom.document, 'opener').focus();
  mounted.rerender(h(ModalHarness, { open: true, onEscape }));
  assert.equal(dom.activeElement().id, 'first', 'opening moves focus to the first control');

  elementById(dom.document, 'last').focus();
  const forward = dom.keydown(elementById(dom.document, 'last'), 'Tab');
  assert.equal(forward.defaultPrevented, true);
  assert.equal(dom.activeElement().id, 'first', 'Tab from the last control wraps to the first');

  const backward = dom.keydown(elementById(dom.document, 'first'), 'Tab', { shiftKey: true });
  assert.equal(backward.defaultPrevented, true);
  assert.equal(dom.activeElement().id, 'last', 'Shift+Tab from the first control wraps to the last');

  elementById(dom.document, 'middle').focus();
  const middle = dom.keydown(elementById(dom.document, 'middle'), 'Tab');
  assert.equal(middle.defaultPrevented, false, 'Tab in the middle of the surface is the browser’s');
  assert.equal(dom.activeElement().id, 'middle');

  const escape = dom.keydown(elementById(dom.document, 'middle'), 'Escape');
  assert.deepEqual(escapes, ['escape'], 'Escape closes the surface');
  assert.equal(escape.defaultPrevented, true);

  mounted.rerender(h(ModalHarness, { open: false, onEscape }));
  assert.equal(dom.activeElement().id, 'opener', 'closing returns focus to whatever opened it');
});

test('a control that already consumed Escape keeps the surface open', (t) => {
  const dom = world(t);
  const escapes = [];
  const onEscape = () => escapes.push('escape');
  dom.mount(h(ModalHarness, { open: true, onEscape, escapeStopper: true }));

  const stopper = elementById(dom.document, 'stopper');
  stopper.focus();
  const event = dom.keydown(stopper, 'Escape');

  assert.equal(event.defaultPrevented, true, 'the inner control consumed Escape');
  assert.deepEqual(escapes, [], 'the surface must not close behind it');
});

test('focus that moved out of the surface on purpose is not pulled back', (t) => {
  const dom = world(t);
  const onEscape = () => {};
  const mounted = dom.mount(h(ModalHarness, { open: true, onEscape }));

  elementById(dom.document, 'outside').focus();
  mounted.rerender(h(ModalHarness, { open: false, onEscape }));

  assert.equal(dom.activeElement().id, 'outside');
});

test('a hidden control is not a tab stop', (t) => {
  const dom = world(t);
  const onEscape = () => {};
  dom.mount(h(ModalHarness, { open: true, onEscape, hiddenLast: true }));

  elementById(dom.document, 'middle').focus();
  const forward = dom.keydown(elementById(dom.document, 'middle'), 'Tab');
  assert.equal(forward.defaultPrevented, true, 'the last reachable control wraps');
  assert.equal(dom.activeElement().id, 'first');

  const backward = dom.keydown(elementById(dom.document, 'first'), 'Tab', { shiftKey: true });
  assert.equal(dom.activeElement().id, 'middle', 'Shift+Tab skips the hidden control');
});

test('the app shell overlay focuses its first field, closes on Escape and restores focus', (t) => {
  const dom = world(t, { reducedMotion: true });
  const { UtilityOverlay } = loadWebviewModule('app/AppShell.tsx');
  const closes = [];

  function Shell() {
    const [open, setOpen] = React.useState(false);
    return h(
      'div',
      null,
      h('button', { type: 'button', id: 'trigger', onClick: () => setOpen(true) }, 'history'),
      h(
        UtilityOverlay,
        {
          open,
          label: 'History',
          closeLabel: 'Close',
          overlay: 'history',
          onClose: () => {
            closes.push('close');
            setOpen(false);
          },
        },
        h('input', { id: 'search', type: 'text' }),
        h('button', { type: 'button', id: 'row' }, 'row'),
      ),
    );
  }

  dom.mount(h(Shell));
  const trigger = elementById(dom.document, 'trigger');
  trigger.focus();
  dom.click(trigger);

  assert.equal(dom.activeElement().id, 'search', 'the overlay focuses the first field it holds');
  dom.keydown(elementById(dom.document, 'search'), 'Escape');
  assert.deepEqual(closes, ['close']);
  assert.equal(dom.document.querySelector('[role="dialog"]'), null);
  assert.equal(dom.activeElement().id, 'trigger', 'closing returns focus to the trigger');
});

test('the learning overlay focuses the panel itself when it holds no field', (t) => {
  const dom = world(t, { reducedMotion: true });
  const { UtilityOverlay } = loadWebviewModule('app/AppShell.tsx');

  dom.mount(
    h(
      UtilityOverlay,
      { open: true, label: 'Learning', closeLabel: 'Close', overlay: 'learning', onClose: () => {} },
      h('p', null, 'goal'),
    ),
  );

  const panel = dom.document.querySelector('[role="dialog"]');
  assert.ok(panel, 'the overlay renders a dialog');
  assert.equal(dom.activeElement(), panel, 'the panel takes focus when there is no field to type in');
});

test('the image lightbox takes focus, keeps Tab on its controls and returns focus', (t) => {
  const dom = world(t);
  const { MessageImageGallery } = loadWebviewModule('components/coach/MessageRichContent.tsx');

  dom.mount(
    h(MessageImageGallery, {
      language: 'en-US',
      previews: [
        { id: 'p1', name: 'shot.png', mimeType: 'image/png', dataUrl: 'data:image/png;base64,AAAA' },
      ],
    }),
  );

  const thumbnail = dom.document.querySelector('.message-attachment-gallery__thumb');
  assert.ok(thumbnail, 'the gallery renders a thumbnail');
  thumbnail.focus();
  dom.click(thumbnail);

  const dialog = dom.document.querySelector('.message-image-lightbox');
  assert.ok(dialog, 'clicking the thumbnail opens the lightbox');
  assert.equal(dialog.getAttribute('aria-modal'), 'true');
  const close = dom.document.querySelector('.message-image-lightbox__close');
  assert.equal(dom.activeElement(), close, 'the lightbox moves focus to its close button');

  const tab = dom.keydown(close, 'Tab');
  assert.equal(tab.defaultPrevented, true, 'Tab cannot leave the lightbox');
  assert.equal(dom.activeElement(), close);

  dom.keydown(close, 'Escape');
  assert.equal(dom.document.querySelector('.message-image-lightbox'), null, 'Escape closes it');
  assert.equal(dom.activeElement(), thumbnail, 'focus returns to the thumbnail');
});

test('the capture dialog takes focus, wraps Tab and refuses Escape while submitting', (t) => {
  const dom = world(t);
  const { ResourceCaptureDialog } = loadWebviewModule('components/resources/ResourceCaptureDialog.tsx');
  const closes = [];

  function Shell({ busy }) {
    const [open, setOpen] = React.useState(false);
    return h(
      'div',
      null,
      h('button', { type: 'button', id: 'trigger', onClick: () => setOpen(true) }, 'add'),
      open
        ? h(ResourceCaptureDialog, {
            language: 'en-US',
            knowledgeBases: [],
            busy,
            onClose: () => {
              closes.push('close');
              setOpen(false);
            },
            onSubmit: async () => {},
          })
        : null,
    );
  }

  const mounted = dom.mount(h(Shell, { busy: false }));
  const trigger = elementById(dom.document, 'trigger');
  trigger.focus();
  dom.click(trigger);

  const dialog = dom.document.querySelector('[role="dialog"]');
  assert.ok(dialog, 'the dialog opens');
  assert.equal(dom.activeElement(), dialog, 'the dialog itself takes focus');

  const cancel = dom.document.querySelector('.resource-capture__footer button:last-child');
  cancel.focus();
  const tab = dom.keydown(cancel, 'Tab');
  assert.equal(tab.defaultPrevented, true);
  assert.equal(
    dom.activeElement(),
    dom.document.querySelector('.app-shell-overlay__close'),
    'Tab from the last control wraps to the first',
  );

  dom.keydown(dialog, 'Escape');
  assert.deepEqual(closes, ['close'], 'Escape closes an idle dialog');
  assert.equal(dom.activeElement().id, 'trigger');

  mounted.rerender(h(Shell, { busy: true }));
  dom.click(elementById(dom.document, 'trigger'));
  const busyDialog = dom.document.querySelector('[role="dialog"]');
  assert.ok(busyDialog, 'the dialog reopens');
  dom.keydown(busyDialog, 'Escape');
  assert.deepEqual(closes, ['close'], 'Escape must not dismiss a submission in flight');
  assert.ok(dom.document.querySelector('[role="dialog"]'), 'the dialog stays open');
});

test('a composer panel takes focus, keeps Tab inside and hands it back', (t) => {
  const dom = world(t);
  const { useModalFocus } = loadWebviewModule('lib/modalFocus.ts');
  const { ComposerContextMenu } = loadWebviewModule('components/composer/ComposerContextMenu.tsx');
  const copy = {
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

  function Panel({ open }) {
    const panelRef = React.useRef(null);
    useModalFocus({ containerRef: panelRef, active: open });
    return h(
      'div',
      null,
      h('button', { type: 'button', id: 'opener' }, 'context'),
      open
        ? h(ComposerContextMenu, {
            copy,
            panel: { panelId: 'context-panel', panelRef, panelLabel: 'Current context' },
            contextSummary: '',
            relatedFilesCount: 0,
            includeRelatedFiles: false,
            followCurrentFile: false,
            contextDetail: 'balanced',
            onToggleRelatedFiles: () => {},
            onToggleFollowCurrentFile: () => {},
            onContextDetailChange: () => {},
          })
        : null,
    );
  }

  const mounted = dom.mount(h(Panel, { open: false }));
  elementById(dom.document, 'opener').focus();
  mounted.rerender(h(Panel, { open: true }));

  const panel = dom.document.querySelector('[role="dialog"]');
  assert.ok(panel, 'the composer panel is a dialog');
  const controls = () => Array.from(panel.querySelectorAll('button'));
  assert.equal(dom.activeElement(), controls()[0], 'opening it moves focus to its first control');

  const last = controls()[controls().length - 1];
  last.focus();
  const forward = dom.keydown(last, 'Tab');
  assert.equal(forward.defaultPrevented, true, 'Tab cannot walk out of the panel');
  assert.equal(dom.activeElement(), controls()[0], 'it wraps to the first control');

  mounted.rerender(h(Panel, { open: false }));
  assert.equal(dom.activeElement().id, 'opener', 'closing hands focus back to what opened it');
});

test('a surface that is replaced by another hands focus to the new one', (t) => {
  const dom = world(t);
  const { useModalFocus } = loadWebviewModule('lib/modalFocus.ts');

  // The two surfaces are deliberately different elements with different
  // children. React reuses one node for two elements of the same type and only
  // swaps its id, so a pair of identical `div`s would let focus sit on a node
  // whose id now reads `second-row` without containment ever running again.
  function Surfaces({ surface }) {
    const containerRef = React.useRef(null);
    useModalFocus({ containerRef, active: Boolean(surface), reopenKey: surface });
    return h(
      'div',
      null,
      h('button', { type: 'button', id: 'opener' }, 'open'),
      surface === 'first'
        ? h(
            'div',
            { id: 'first', ref: containerRef, role: 'dialog', tabIndex: -1 },
            h('button', { type: 'button', id: 'first-row' }, 'first row'),
          )
        : surface === 'second'
          ? h(
              'section',
              { id: 'second', ref: containerRef, role: 'dialog', tabIndex: -1 },
              h('button', { type: 'button', id: 'second-row' }, 'second row'),
            )
          : null,
    );
  }

  const mounted = dom.mount(h(Surfaces, { surface: undefined }));
  elementById(dom.document, 'opener').focus();
  mounted.rerender(h(Surfaces, { surface: 'first' }));
  assert.equal(dom.activeElement().id, 'first-row', 'the first surface takes focus');

  mounted.rerender(h(Surfaces, { surface: 'second' }));
  assert.equal(
    dom.activeElement().id,
    'second-row',
    'replacing it moves focus into the surface that replaced it',
  );
  assert.ok(
    elementById(dom.document, 'second').contains(dom.activeElement()),
    'focus sits inside the surface that is open now, not on the node it replaced',
  );
});

test('a control that already consumed Tab keeps it', (t) => {
  const dom = world(t);
  const { useModalFocus } = loadWebviewModule('lib/modalFocus.ts');

  function Surface({ open }) {
    const containerRef = React.useRef(null);
    useModalFocus({ containerRef, active: open });
    return h(
      'div',
      null,
      h('button', { type: 'button', id: 'opener' }, 'open'),
      open
        ? h(
            'div',
            { id: 'dialog', ref: containerRef, role: 'dialog', tabIndex: -1 },
            h('button', { type: 'button', id: 'first' }, 'first'),
            h(
              'button',
              {
                type: 'button',
                id: 'tab-list',
                onKeyDown: (event) => {
                  if (event.key === 'Tab') {
                    event.preventDefault();
                  }
                },
              },
              'tab list',
            ),
          )
        : null,
    );
  }

  const mounted = dom.mount(h(Surface, { open: false }));
  elementById(dom.document, 'opener').focus();
  mounted.rerender(h(Surface, { open: true }));

  const tabList = elementById(dom.document, 'tab-list');
  tabList.focus();
  const tab = dom.keydown(tabList, 'Tab');
  assert.equal(tab.defaultPrevented, true, 'the control inside the surface consumed Tab');
  assert.equal(
    dom.activeElement(),
    tabList,
    'and containment does not fight it by wrapping focus somewhere else',
  );
});

test('the settings sheet hands focus to the detail heading, and back to the entry', (t) => {
  const dom = world(t);
  const { useSettingsSectionSwap } = loadWebviewModule('lib/settingsSectionSwap.ts');
  const { SettingsIndex, SettingsDetail } = loadWebviewModule('components/settings/SettingsLayout.tsx');

  const items = [
    { id: 'connection', label: 'Connection' },
    { id: 'teaching', label: 'Teaching' },
  ];

  // The sheet the settings view renders: an index that unmounts, and a detail
  // that is hidden behind it. Both directions destroy what held focus.
  function Sheet({ indexOpen, activeId }) {
    const rootRef = React.useRef(null);
    const headingRef = React.useRef(null);
    useSettingsSectionSwap({ indexOpen, activeId, detailHeadingRef: headingRef, rootRef });
    return h(
      'section',
      { ref: rootRef },
      indexOpen ? h(SettingsIndex, { title: 'Settings', items, onSelect: () => {} }) : null,
      h(
        'div',
        { hidden: indexOpen },
        h(
          SettingsDetail,
          { parent: 'Settings', title: 'Teaching', section: activeId, onBack: () => {}, headingRef },
          h('p', null, 'the detail body'),
        ),
      ),
    );
  }

  const mounted = dom.mount(h(Sheet, { indexOpen: true, activeId: 'teaching' }));
  const entry = dom.document.querySelector('[data-settings-category="teaching"]');
  assert.ok(entry, 'the index lists the section');
  entry.focus();

  mounted.rerender(h(Sheet, { indexOpen: false, activeId: 'teaching' }));
  const heading = dom.document.querySelector('h2');
  assert.equal(
    heading.getAttribute('tabindex'),
    '-1',
    'the heading can hold focus without becoming a tab stop of its own',
  );
  assert.equal(dom.activeElement(), heading, 'choosing a section puts focus on the detail heading');

  mounted.rerender(h(Sheet, { indexOpen: true, activeId: 'teaching' }));
  assert.equal(
    dom.activeElement(),
    dom.document.querySelector('[data-settings-category="teaching"]'),
    'and going back returns focus to the entry that opened it',
  );
});

/**
 * Wiring gate.
 *
 * The settings view reads the whole sheet controller, so it cannot be mounted
 * here. What this checks is that it asks the tested swap hook and hands it the
 * two nodes that hook moves focus between. What the hook then does with them is
 * the test above.
 */
test('the settings view asks the tested swap hook, and hands it the nodes it moves focus between', () => {
  const source = fs.readFileSync(
    path.resolve(__dirname, '..', 'webview', 'src', 'components', 'settings', 'CoachSettingsView.tsx'),
    'utf8',
  );

  assert.match(
    source,
    /useSettingsSectionSwap\(\{\s*indexOpen: settingsIndexOpen,\s*activeId: activeSettingsCategory,\s*detailHeadingRef: settingsDetailHeadingRef,\s*rootRef: settingsRootRef,\s*\}\);/,
    'the view asks the hook the tested questions, rather than moving focus itself',
  );
  assert.match(
    source,
    /<section className=\{classes\} aria-labelledby="coach-settings-view-title" ref=\{settingsRootRef\}>/,
    'and gives the hook the root it searches for the entry to return to',
  );
  assert.match(
    source,
    /headingRef=\{settingsDetailHeadingRef\}/,
    'and the heading the detail takes focus on',
  );
});

test('cancelling an inline edit hands focus back to the control that opened it', async (t) => {
  const dom = world(t);
  const { CoachMessageBubble } = loadWebviewModule('components/coach/CoachMessageBubble.tsx');

  dom.mount(
    h(CoachMessageBubble, {
      message: { id: 'msg-1', role: 'user', author: 'You', body: 'Please explain this.', timestamp: '12:00' },
      language: 'en-US',
      onMessageAction: () => {},
      onEditSubmit: () => {},
    }),
  );

  const edit = dom.document.querySelector('[data-message-quick-action="edit"]');
  assert.ok(edit, 'the learner can edit their own message');
  edit.focus();
  dom.click(edit);

  const textarea = dom.document.querySelector('[data-testid="message-edit-textarea"]');
  assert.ok(textarea, 'editing opens a field');
  assert.equal(dom.activeElement(), textarea, 'and moves focus into it');

  dom.keydown(textarea, 'Escape');
  await dom.flush();
  assert.equal(dom.document.querySelector('[data-testid="message-edit-textarea"]'), null, 'Escape closes the editor');
  assert.equal(
    dom.activeElement(),
    dom.document.querySelector('[data-message-quick-action="edit"]'),
    'and focus goes back to the control that opened it, not to the document body',
  );
});
