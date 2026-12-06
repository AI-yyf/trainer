const assert = require('node:assert/strict');
// Arrays the worker builds live in the vm realm, so their prototype differs
// from this one; loose deepEqual compares structure only.
const deepEqual = require('node:assert').deepEqual;
const test = require('node:test');

const fs = require('node:fs');
const path = require('node:path');

const { loadBackground, extensionRoot } = require('./helpers/browserWorkerHarness');

test('the context menu offers three actions and nothing else', async () => {
  const app = loadBackground();
  await app.listeners.installed();
  await app.settle();

  // Three actions; "Archive" is two items, one per context (see below).
  assert.equal(app.menus.length, 4);
  const byId = Object.fromEntries(app.menus.map((menu) => [menu.id, menu]));
  assert.deepEqual(Object.keys(byId).sort(), [
    'trainer-archive',
    'trainer-archive-link',
    'trainer-ask',
    'trainer-save',
  ]);

  assert.equal(byId['trainer-ask'].title, 'Ask Trainer');
  deepEqual(byId['trainer-ask'].contexts, ['selection']);
  assert.equal(byId['trainer-save'].title, 'Save to learning library');
  deepEqual(byId['trainer-save'].contexts, ['page', 'link']);
  // Archiving downloads an original, so it is offered only where there is one.
  // Chrome matches target patterns against the link under the pointer alone:
  // on one item with both pattern kinds, the page itself never qualified, and
  // a PDF or repository page had no "Archive" at all.
  assert.equal(byId['trainer-archive'].title, 'Archive PDF / repository files');
  deepEqual(byId['trainer-archive'].contexts, ['page']);
  assert.ok(byId['trainer-archive'].documentUrlPatterns.some((pattern) => pattern.includes('.pdf')));
  assert.ok(byId['trainer-archive'].documentUrlPatterns.some((pattern) => pattern.includes('github.com')));
  assert.equal(byId['trainer-archive'].targetUrlPatterns, undefined);
  assert.equal(byId['trainer-archive-link'].title, 'Archive PDF / repository files');
  deepEqual(byId['trainer-archive-link'].contexts, ['link']);
  assert.ok(byId['trainer-archive-link'].targetUrlPatterns.some((pattern) => pattern.includes('.pdf')));
  assert.ok(byId['trainer-archive-link'].targetUrlPatterns.some((pattern) => pattern.includes('github.com')));
  assert.equal(byId['trainer-archive-link'].documentUrlPatterns, undefined);
  // No item nests under another.
  assert.equal(app.menus.some((menu) => menu.parentId), false);
});

test('the shortcut is declared the way Chrome reads commands: an object keyed by name', async () => {
  const app = loadBackground();
  await app.settle();
  // Chrome refuses the whole extension for any other shape ("Invalid value for
  // 'commands'"), which a real-browser run once caught after this test had
  // accepted an array.
  const commands = app.manifest.commands;
  assert.equal(Array.isArray(commands), false);
  assert.deepEqual(Object.keys(commands), ['toggle-side-panel']);
  const command = commands['toggle-side-panel'];
  assert.equal(command.description, '__MSG_toggleSidePanel__');
  assert.deepEqual(command.suggested_key, { default: 'Alt+Shift+T' });
  // A legal shortcut: known modifiers, then one key.
  const [key, ...modifiers] = command.suggested_key.default.split('+').reverse();
  assert.ok(['Ctrl', 'Alt', 'Shift', 'MacCtrl', 'Command'].every((m) => m !== key));
  assert.ok(modifiers.every((m) => ['Ctrl', 'Alt', 'Shift', 'MacCtrl', 'Command'].includes(m)));
  assert.match(key, /^[A-Z]$/);
  // Every message the manifest names exists in every locale.
  const locales = fs.readdirSync(path.join(extensionRoot, '_locales'));
  for (const locale of locales) {
    const messages = JSON.parse(fs.readFileSync(path.join(extensionRoot, '_locales', locale, 'messages.json'), 'utf8'));
    assert.equal(typeof messages.toggleSidePanel.message, 'string', `${locale} must name the shortcut`);
  }
  // The service worker answers that command by name.
  assert.equal(typeof app.listeners.command, 'function');
  assert.ok(app.manifest.permissions.includes('commands'));
});

test('asking about a selection stages it as the pending question and opens the side panel on that tab', async () => {
  const app = loadBackground();
  await app.listeners.menu(
    { menuItemId: 'trainer-ask', selectionText: 'list comprehensions', pageUrl: 'https://docs.example.org/guide' },
    { id: 7, url: 'https://docs.example.org/guide', title: 'Guide' },
  );
  await app.settle();

  assert.equal(app.sidePanel.open.length, 1);
  assert.equal(app.sidePanel.open[0].tabId, 7);
  // Every tab keeps its own staged question, so the panel asks for the one
  // belonging to the tab it is open on.
  const taken = await app.send({ type: 'trainer:take-pending-question', tabId: 7 });
  assert.equal(taken.question.selection, 'list comprehensions');
  assert.equal(taken.question.url, 'https://docs.example.org/guide');
  // Taken once: the panel does not get the same question twice.
  const again = await app.send({ type: 'trainer:take-pending-question', tabId: 7 });
  assert.equal(again.question, null);
});

test('two windows asking at once keep their own selection', async () => {
  const app = loadBackground();
  await app.listeners.menu(
    { menuItemId: 'trainer-ask', selectionText: 'window A selection', pageUrl: 'https://a.example.org/' },
    { id: 7, url: 'https://a.example.org/', title: 'A' },
  );
  await app.settle();
  await app.listeners.menu(
    { menuItemId: 'trainer-ask', selectionText: 'window B selection', pageUrl: 'https://b.example.org/' },
    { id: 9, url: 'https://b.example.org/', title: 'B' },
  );
  await app.settle();

  const fromA = await app.send({ type: 'trainer:take-pending-question', tabId: 7 });
  assert.equal(fromA.question.selection, 'window A selection');
  const fromB = await app.send({ type: 'trainer:take-pending-question', tabId: 9 });
  assert.equal(fromB.question.selection, 'window B selection');
  // The other window's question is untouched by the first take.
  const again = await app.send({ type: 'trainer:take-pending-question', tabId: 7 });
  assert.equal(again.question, null);
});

test('asking with no selected text says so and stages nothing', async () => {
  const app = loadBackground();
  await app.listeners.menu(
    { menuItemId: 'trainer-ask', selectionText: '   ', pageUrl: 'https://docs.example.org/guide' },
    { id: 7, url: 'https://docs.example.org/guide', title: 'Guide' },
  );
  await app.settle();
  assert.equal(app.sidePanel.open.length, 0);
  const taken = await app.send({ type: 'trainer:take-pending-question', tabId: 7 });
  assert.equal(taken.question, null);
});

test('saving and archiving resolve to the page, the link under the pointer, a PDF or a repository', async () => {
  const app = loadBackground({ page: { id: 7, url: 'https://github.com/owner/repo/blob/main/README.md', title: 'owner/repo' } });
  // Reach the resolver through a capture: the sidecar is offline, so every
  // capture is queued; its target is what the queue records.
  await app.listeners.menu({ menuItemId: 'trainer-save', pageUrl: 'https://github.com/owner/repo' }, app.page);
  await app.settle();
  const queued = app.storage['trainerCapture.queue'] || [];
  const github = queued.find((item) => item.kind === 'github_repo');
  assert.ok(github, 'the repository page is queued as a repository');
  assert.equal(github.download, false);

  const pdf = loadBackground();
  await pdf.listeners.menu(
    { menuItemId: 'trainer-archive', pageUrl: 'https://arxiv.org/pdf/2401.00001.pdf' },
    { id: 8, url: 'https://arxiv.org/pdf/2401.00001.pdf', title: 'paper' },
  );
  await pdf.settle();
  const archived = (pdf.storage['trainerCapture.queue'] || []).find((item) => item.kind === 'pdf');
  assert.ok(archived);
  assert.equal(archived.download, true);
  assert.equal(archived.url, 'https://arxiv.org/pdf/2401.00001.pdf');

  // The same action on a link to a PDF archives the link, from the item that
  // Chrome shows in the link context.
  const linked = loadBackground();
  await linked.listeners.menu(
    { menuItemId: 'trainer-archive-link', linkUrl: 'https://arxiv.org/pdf/2401.00002.pdf', pageUrl: 'https://blog.example.org/' },
    { id: 9, url: 'https://blog.example.org/', title: 'blog' },
  );
  await linked.settle();
  const linkedPdf = (linked.storage['trainerCapture.queue'] || []).find((item) => item.kind === 'pdf');
  assert.ok(linkedPdf);
  assert.equal(linkedPdf.download, true);
  assert.equal(linkedPdf.url, 'https://arxiv.org/pdf/2401.00002.pdf');

  const link = loadBackground();
  await link.listeners.menu(
    {
      menuItemId: 'trainer-save',
      linkUrl: 'https://blog.example.org/post',
      linkText: 'A post',
      pageUrl: 'https://blog.example.org/',
    },
    { id: 9, url: 'https://blog.example.org/', title: 'Blog' },
  );
  await link.settle();
  const savedLink = (link.storage['trainerCapture.queue'] || []).find((item) => item.url === 'https://blog.example.org/post');
  assert.ok(savedLink, 'the link under the pointer is what gets saved');
});

test('the shortcut opens the panel with the selection, and closes it when pressed again', async () => {
  const app = loadBackground({ selection: 'highlighted passage' });
  await app.listeners.command('toggle-side-panel');
  await app.settle();

  assert.equal(app.sidePanel.open.length, 1);
  const taken = await app.send({ type: 'trainer:take-pending-question', tabId: 7 });
  assert.equal(taken.question.selection, 'highlighted passage');

  await app.listeners.command('toggle-side-panel');
  await app.settle();
  assert.equal(app.sidePanel.close.length, 1);
  assert.equal(app.sidePanel.close[0].tabId, 7);
  assert.equal(app.session['trainerCapture.sidePanelTab'], undefined);
});

test('the panel still counts as open after the worker was discarded, so one press closes it', async () => {
  const session = {};
  const first = loadBackground({ session });
  await first.settle();
  await first.listeners.command('toggle-side-panel');
  await first.settle();
  assert.equal(first.sidePanel.open.length, 1);

  // A cold worker sharing the browser session knows the panel is open.
  const restarted = loadBackground({ session });
  await restarted.settle();
  await restarted.listeners.command('toggle-side-panel');
  await restarted.settle();
  assert.equal(restarted.sidePanel.close.length, 1);
  assert.equal(restarted.sidePanel.open.length, 0);
});

test('a panel the learner closed by hand is reopened by the next press', async () => {
  const app = loadBackground({ close: async () => { throw new Error('no panel open for this tab'); } });
  await app.settle();
  app.session['trainerCapture.sidePanelTab'] = 7;

  await app.listeners.command('toggle-side-panel');
  await app.settle();
  assert.equal(app.sidePanel.close.length, 1);
  assert.equal(app.sidePanel.open.length, 1, 'a failed close falls through to open');
  assert.equal(app.session['trainerCapture.sidePanelTab'], 7);
});

test('a question staged an hour ago is not revived', async () => {
  const app = loadBackground();
  await app.settle();
  app.storage['trainerCapture.pendingQuestion:7'] = { selection: 'stale', stagedAt: Date.now() - 2 * 60 * 60 * 1000 };
  const taken = await app.send({ type: 'trainer:take-pending-question', tabId: 7 });
  assert.equal(taken.question, null);
});

test('when the panel cannot open, the question goes as a draft and nothing stays staged', async () => {
  // A tab without an id is one the panel cannot be opened on: the selection
  // goes out as a draft instead (queued here, since nothing is paired). The
  // staged copy must not resurface an hour later as a reference to a question
  // that was already asked.
  const app = loadBackground();
  await app.listeners.menu(
    { menuItemId: 'trainer-ask', selectionText: 'list comprehensions', pageUrl: 'https://docs.example.org/guide' },
    { url: 'https://docs.example.org/guide', title: 'Guide' },
  );
  await app.settle();

  assert.equal(app.sidePanel.open.length, 0);
  const queued = app.storage['trainerCapture.draftQueue'] || [];
  assert.equal(queued.length, 1);
  assert.equal(queued[0].selection, 'list comprehensions');
  // Nothing stays staged: the question already went out as a draft.
  const taken = await app.send({ type: 'trainer:take-pending-question' });
  assert.equal(taken.question, null);
});
