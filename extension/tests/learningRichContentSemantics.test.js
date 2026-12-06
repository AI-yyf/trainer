'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const { createDomWorld, React } = require('./helpers/webviewDomWorld');
const { loadWebviewModule, loadWebviewModules } = require('./helpers/loadWebviewModule');

/**
 * What a learner with a screen reader (or a voice-control user) actually gets
 * from the learning surfaces.
 *
 * A state strip that names itself "open the overview" throws away the goal,
 * the step and the due count it is showing; a capability bar that joins its
 * rows with a full-width semicolon reads as one sentence in every language
 * but Chinese; a practice button whose name is a whole instruction about the
 * exercise never says what pressing it does; a markdown plugin that never
 * arrives leaves every coach reply on "Rendering…" with no way out; and an
 * image that keeps the state of the address before it loads a new remote
 * address the learner never asked for.
 */

const h = React.createElement;

function world(t) {
  const created = createDomWorld();
  t.after(async () => {
    await created.flush();
    created.restore();
  });
  return created;
}

/** Lets queued promises — and the React updates they cause — land. */
async function settle(dom) {
  await dom.act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

/** The text of an element's subtree, with `aria-hidden` parts left out. */
function subtreeText(element) {
  if (element.getAttribute('aria-hidden') === 'true') {
    return '';
  }
  const parts = [];
  for (const child of element.childNodes) {
    if (child.nodeType === 3) {
      parts.push(child.nodeValue ?? '');
    } else if (child.nodeType === 1) {
      parts.push(subtreeText(child));
    }
  }
  return parts.join(' ').replace(/\s+/g, ' ').trim();
}

/**
 * The accessible name of an element, the way a browser computes it:
 * `aria-label` wins, `aria-labelledby` is followed, and otherwise the name
 * comes from the visible subtree.
 */
function accessibleName(element, document) {
  const label = element.getAttribute('aria-label');
  if (label !== null && label.trim()) {
    return label.trim();
  }
  const labelledBy = element.getAttribute('aria-labelledby');
  if (labelledBy) {
    const parts = labelledBy
      .split(/\s+/)
      .map((id) => {
        const target = document.getElementById(id);
        return target ? subtreeText(target) : '';
      })
      .filter(Boolean);
    if (parts.length > 0) {
      return parts.join(' ').trim();
    }
  }
  return subtreeText(element);
}

/**
 * Whether nothing matches the selector.
 *
 * The answer is a boolean on purpose: a failed assertion that compares a DOM
 * node would have to print that node, and inspecting one is slow enough to
 * look like a hang.
 */
function isAbsent(document, selector) {
  return document.querySelector(selector) === null;
}

/**
 * The address of the image the reply is showing, if any.
 */
function imageSrc(document) {
  const image = document.querySelector('.message-rich-image__img');
  return image ? image.getAttribute('src') : null;
}

test('the learning strip names the state it shows, not only the action it does', (t) => {
  const dom = world(t);
  const { LearningStrip } = loadWebviewModule('components/learning/LearningStrip.tsx');

  dom.mount(
    h(LearningStrip, {
      language: 'en-US',
      goalTitle: 'Master the event loop',
      currentStep: 'Explain the microtask queue',
      dueCount: 3,
      onOpen: () => {},
    }),
  );

  const strip = dom.document.querySelector('[data-learning-strip="true"]');
  assert.ok(strip, 'the strip is rendered');
  const name = accessibleName(strip, dom.document);

  assert.ok(name.includes('Learning'), `the visible label is part of the name, got ${JSON.stringify(name)}`);
  assert.ok(
    name.includes('Master the event loop'),
    `the current goal is part of the name, got ${JSON.stringify(name)}`,
  );
  assert.ok(
    name.includes('Explain the microtask queue'),
    `the current step is part of the name, got ${JSON.stringify(name)}`,
  );
  assert.ok(name.includes('3 due'), `the due count is part of the name, got ${JSON.stringify(name)}`);

  // Label in Name: the word on screen is the word a voice-control user says.
  const visibleLabel = strip.querySelector('.learning-strip__label').textContent.trim();
  assert.ok(visibleLabel.length > 0, 'the strip shows a label');
  assert.ok(
    name.includes(visibleLabel),
    `the accessible name carries the visible label ${JSON.stringify(visibleLabel)}`,
  );

  // The action itself is still offered, as the tooltip and the description.
  const title = strip.getAttribute('title');
  assert.ok(title && title.trim().length > 0, 'the strip still says what it opens');
});

test('the learning strip in Chinese names the goal, the step and the due count too', (t) => {
  const dom = world(t);
  const { LearningStrip } = loadWebviewModule('components/learning/LearningStrip.tsx');

  dom.mount(
    h(LearningStrip, {
      language: 'zh-CN',
      goalTitle: '掌握事件循环',
      currentStep: '解释微任务队列',
      dueCount: 2,
      onOpen: () => {},
    }),
  );

  const strip = dom.document.querySelector('[data-learning-strip="true"]');
  const name = accessibleName(strip, dom.document);
  for (const expected of ['学习', '掌握事件循环', '解释微任务队列', '2 项待复习']) {
    assert.ok(name.includes(expected), `the name carries ${JSON.stringify(expected)}, got ${JSON.stringify(name)}`);
  }
});

test('the capability bar reads its rows in the language it is written in', (t) => {
  const dom = world(t);
  const { LearningDrawer } = loadWebviewModule('components/learning/LearningDrawer.tsx');

  dom.mount(
    h(LearningDrawer, {
      language: 'en-US',
      section: 'progress',
      progress: {
        evidenceCount: 2,
        rows: [
          { label: 'Recall', state: 'Verified', stateKey: 'verified', level: 2, evidenceCount: 2 },
          { label: 'Transfer', state: 'Learning', stateKey: 'learning', level: 1, evidenceCount: 0 },
        ],
      },
    }),
  );

  const bar = dom.document.querySelector('[data-capability-bar="true"]');
  assert.ok(bar, 'the capability bar is rendered');
  const label = bar.getAttribute('aria-label');

  assert.ok(label.includes('Recall: Verified'), `the first row is named, got ${JSON.stringify(label)}`);
  assert.ok(label.includes('Transfer: Learning'), `the second row is named, got ${JSON.stringify(label)}`);
  assert.ok(
    !/[；：]/.test(label),
    `the label carries no full-width punctuation, got ${JSON.stringify(label)}`,
  );
  assert.ok(
    label.includes(' · '),
    `the rows are joined the way the rest of the UI joins them, got ${JSON.stringify(label)}`,
  );

  const segment = bar.querySelector('.learning-drawer__mastery-segment');
  assert.ok(segment, 'the bar draws one segment per row');
  const segmentTitle = segment.getAttribute('title');
  assert.ok(
    !/[：]/.test(segmentTitle),
    `the segment title carries no full-width colon, got ${JSON.stringify(segmentTitle)}`,
  );
  assert.ok(
    segmentTitle.includes("Recall: Verified"),
    `the segment title names its row, got ${JSON.stringify(segmentTitle)}`,
  );
});

test('the practice cue button is named by the action it performs', (t) => {
  const dom = world(t);
  const { InlinePracticeAnswer } = loadWebviewModule('components/learning/InlinePracticeAnswer.tsx');
  const focused = [];

  dom.mount(
    h(InlinePracticeAnswer, {
      language: 'en-US',
      onFocusComposer: () => {
        focused.push('composer');
      },
    }),
  );

  const cue = dom.document.querySelector('.inline-practice-answer__cue');
  assert.equal(cue.tagName, 'BUTTON', 'the cue is a button when it can be activated');
  const name = accessibleName(cue, dom.document);

  assert.equal(name, 'Focus input', 'the accessible name is the action');
  assert.ok(
    !name.includes('Answer, ask for a hint'),
    `the name is not the instruction sentence, got ${JSON.stringify(name)}`,
  );

  // The instruction is still on screen, as the description of the button.
  const describedBy = cue.getAttribute('aria-describedby');
  assert.ok(describedBy, 'the button points at its description');
  const description = dom.document.getElementById(describedBy);
  assert.ok(description, 'the description exists');
  assert.match(
    description.textContent,
    /Answer, ask for a hint/,
    'the description still carries the instruction',
  );

  dom.click(cue);
  assert.deepEqual(focused, ['composer'], 'the button still does what it did');
});

test('the practice cue in reflection mode is still named by the action', (t) => {
  const dom = world(t);
  const { InlinePracticeAnswer } = loadWebviewModule('components/learning/InlinePracticeAnswer.tsx');

  dom.mount(
    h(InlinePracticeAnswer, {
      language: 'zh-CN',
      reflectMode: true,
      onFocusComposer: () => {},
    }),
  );

  const cue = dom.document.querySelector('.inline-practice-answer__cue');
  assert.equal(cue.tagName, 'BUTTON');
  assert.equal(accessibleName(cue, dom.document), '前往输入框');
});

test('a markdown plugin that never arrives is reported and can be retried', async (t) => {
  const dom = world(t);
  const { modules } = loadWebviewModules(['components/coach/MessageRichContent.tsx']);
  const { MessageRichContent, loadMarkdownPlugins, setMarkdownPluginLoaderForTests } = modules[0];

  // The warm-up at import time loads the real plugins; let it settle so the
  // failure below is the only failure in this story.
  await settle(dom);
  const bundle = await loadMarkdownPlugins();
  assert.ok(bundle.ReactMarkdown, 'the plugins still resolve for every other caller');

  setMarkdownPluginLoaderForTests(() => Promise.reject(new Error('chunk 404')));

  dom.mount(h(MessageRichContent, { body: '# Heading', language: 'en-US' }));
  await settle(dom);

  const errorSurface = dom.document.querySelector('[data-markdown-error="true"]');
  assert.ok(errorSurface, 'the failure is reported instead of an endless loading state');
  assert.equal(
    isAbsent(dom.document, '[data-markdown-loading="true"]'),
    true,
    'the reply is not left on "Rendering…" forever',
  );
  assert.match(errorSurface.textContent, /could not be loaded/i, 'the learner is told what happened');

  const retry = dom.document.querySelector('[data-markdown-retry="true"]');
  assert.ok(retry, 'the learner is offered another attempt');

  // The chunk arrives on the second try.
  setMarkdownPluginLoaderForTests(undefined);
  dom.click(retry);
  await settle(dom);

  assert.equal(
    isAbsent(dom.document, '[data-markdown-error="true"]'),
    true,
    'the error surface goes away once the plugins arrive',
  );
  const heading = dom.document.querySelector('.message-markdown h1');
  assert.ok(heading, 'the reply renders after the retry');
  assert.equal(heading.textContent, 'Heading');
});

test('a failed plugin load does not poison the cache for the next reply', async (t) => {
  const dom = world(t);
  const { modules } = loadWebviewModules(['components/coach/MessageRichContent.tsx']);
  const { loadMarkdownPlugins, setMarkdownPluginLoaderForTests } = modules[0];

  await settle(dom);
  const bundle = await loadMarkdownPlugins();

  // The first attempt fails, the next one succeeds — with nothing in between
  // but the failure itself.
  let attempts = 0;
  setMarkdownPluginLoaderForTests(() => {
    attempts += 1;
    return attempts === 1
      ? Promise.reject(new Error('chunk 404'))
      : Promise.resolve(bundle);
  });

  await assert.rejects(
    () => loadMarkdownPlugins(),
    /chunk 404/,
    'the caller still learns that the load failed',
  );

  const recovered = await loadMarkdownPlugins();
  assert.ok(recovered.ReactMarkdown, 'a later attempt starts over instead of reusing the dead promise');
  assert.equal(attempts, 2, 'the second call really made a second attempt');
});

test('a new image address starts over: no stale failure, no unasked remote load', async (t) => {
  const dom = world(t);
  const { modules } = loadWebviewModules([
    'components/coach/MessageRichContent.tsx',
    'lib/remoteImages.ts',
  ]);
  const { MessageRichContent } = modules[0];
  const { setRemoteImageLanguageResolver } = modules[1];
  setRemoteImageLanguageResolver(() => 'en-US');

  const body = (src) => `![figure](${src})`;
  const mounted = dom.mount(
    h(MessageRichContent, { body: body('https://example.com/one.png'), language: 'en-US' }),
  );
  await settle(dom);

  const placeholder = dom.document.querySelector('[data-rich-image="remote"] button');
  assert.ok(placeholder, 'a remote image waits for the learner to ask for it');
  assert.equal(imageSrc(dom.document), null, 'and it does not load yet');

  // The learner asks for this one address.
  dom.click(placeholder);
  const image = dom.document.querySelector('.message-rich-image__img');
  assert.ok(image, 'the image loads once it was asked for');
  assert.equal(imageSrc(dom.document), 'https://example.com/one.png');

  // The stream swaps the address: the new one has not been asked for.
  mounted.rerender(
    h(MessageRichContent, { body: body('https://example.com/two.png'), language: 'en-US' }),
  );
  assert.equal(
    imageSrc(dom.document),
    null,
    'the new remote address is not loaded without a click',
  );
  assert.ok(
    dom.document.querySelector('[data-rich-image="remote"] button'),
    'the new remote address waits for its own click',
  );

  // The learner asks for it, and it fails.
  dom.click(dom.document.querySelector('[data-rich-image="remote"] button'));
  const secondImage = dom.document.querySelector('.message-rich-image__img');
  assert.ok(secondImage, 'the second image loads once it was asked for');
  dom.act(() => {
    secondImage.dispatchEvent(new dom.window.Event('error', { bubbles: false }));
  });
  assert.ok(
    dom.document.querySelector('[data-rich-image="error"]'),
    'the failure of that address is reported',
  );

  // The stream swaps the address again: the old failure must not stick.
  mounted.rerender(
    h(MessageRichContent, { body: body('https://example.com/three.png'), language: 'en-US' }),
  );
  assert.equal(
    isAbsent(dom.document, '[data-rich-image="error"]'),
    true,
    'the failure of the previous address does not stick to the new one',
  );
  assert.ok(
    dom.document.querySelector('[data-rich-image="remote"] button'),
    'the new address starts from a placeholder again',
  );
});
