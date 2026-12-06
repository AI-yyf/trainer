'use strict';

const Module = require('node:module');
const path = require('node:path');

/**
 * A DOM world for webview component behaviour.
 *
 * `loadWebviewModule` bundles a component; this helper gives it somewhere to
 * live: linkedom stands in for the browser document, React mounts into it, and
 * effects, keyboard events and focus behave the way a browser behaves. The
 * focus and visibility shims fill the two gaps linkedom leaves — it does not
 * move `document.activeElement` on `focus()` and has no layout — so a
 * component that manages focus can be tested for what it actually does.
 */

const repoRoot = path.resolve(__dirname, '..', '..', '..');
const webviewRoot = path.join(repoRoot, 'extension', 'webview');
const webviewRequire = Module.createRequire(path.join(webviewRoot, 'package.json'));
const extensionRequire = Module.createRequire(path.join(repoRoot, 'extension', 'package.json'));

const React = webviewRequire('react');
const { parseHTML } = extensionRequire('linkedom');

const act = React.act ?? webviewRequire('react-dom/test-utils').act;

const reactDomDirectory = path.dirname(webviewRequire.resolve('react-dom'));

/**
 * A fresh react-dom for this world.
 *
 * react-dom decides once, at load time, whether the environment supports the
 * `input` event. Loaded before a document exists it concludes "no" and falls
 * back to a legacy path that polls the focused field on keydown — which needs
 * a `focusin` the test never sent. Loading it after the world exists, with
 * `oninput` present, gives the browser behaviour the components are written
 * for.
 */
function loadReactDomForWorld() {
  for (const key of Object.keys(require.cache)) {
    if (key.startsWith(`${reactDomDirectory}${path.sep}`)) {
      delete require.cache[key];
    }
  }
  return webviewRequire('react-dom/client');
}

const GLOBAL_KEYS = [
  'window',
  'document',
  'navigator',
  'HTMLElement',
  'HTMLInputElement',
  'HTMLTextAreaElement',
  'HTMLButtonElement',
  'Element',
  'Node',
  'Event',
  'CustomEvent',
  'MutationObserver',
  'ResizeObserver',
  'getComputedStyle',
  'requestAnimationFrame',
  'cancelAnimationFrame',
  'localStorage',
  'IS_REACT_ACT_ENVIRONMENT',
];

const KEY_CODES = {
  Enter: 13,
  Tab: 9,
  Escape: 27,
  ArrowLeft: 37,
  ArrowUp: 38,
  ArrowRight: 39,
  ArrowDown: 40,
  Home: 36,
  End: 35,
};

const EMPTY_RECT = { x: 0, y: 0, width: 0, height: 0, top: 0, left: 0, right: 0, bottom: 0 };

/**
 * @param {{ bodyHtml?: string, reducedMotion?: boolean }} [options]
 */
function createDomWorld(options = {}) {
  const { bodyHtml = '<div id="root"></div>', reducedMotion = false } = options;
  const { window, document } = parseHTML(
    `<!doctype html><html lang="en"><body>${bodyHtml}</body></html>`,
  );

  let active = document.body;
  Object.defineProperty(document, 'activeElement', {
    get: () => active,
    configurable: true,
  });

  const isUnreachable = (node) =>
    Boolean(node.closest?.('[hidden], [inert]')) ||
    node.hasAttribute?.('disabled') === true ||
    node.disabled === true;

  const proto = window.HTMLElement.prototype;
  // React probes `'oninput' in document` (then a div) to decide whether the
  // `input` event is supported.
  if (!('oninput' in proto)) {
    proto.oninput = null;
  }
  if (!('onchange' in proto)) {
    proto.onchange = null;
  }
  if (!('oninput' in document)) {
    document.oninput = null;
  }
  if (!('onchange' in document)) {
    document.onchange = null;
  }
  proto.focus = function focus() {
    if (isUnreachable(this)) {
      return;
    }
    const previous = active;
    active = this;
    if (previous && previous !== this) {
      previous.dispatchEvent(new window.Event('blur', { bubbles: false }));
      previous.dispatchEvent(new window.Event('focusout', { bubbles: true }));
    }
    this.dispatchEvent(new window.Event('focus', { bubbles: false }));
    this.dispatchEvent(new window.Event('focusin', { bubbles: true }));
  };
  proto.blur = function blur() {
    if (active === this) {
      active = document.body;
    }
    this.dispatchEvent(new window.Event('blur', { bubbles: false }));
    this.dispatchEvent(new window.Event('focusout', { bubbles: true }));
  };
  proto.getClientRects = function getClientRects() {
    return isUnreachable(this)
      ? []
      : [{ x: 0, y: 0, width: 10, height: 10, top: 0, left: 0, right: 10, bottom: 10 }];
  };
  proto.getBoundingClientRect = function getBoundingClientRect() {
    return this.getClientRects()[0] ?? { ...EMPTY_RECT };
  };
  // linkedom has no selection model: the calls are accepted and ignored, and
  // `selectionStart` stays undefined so components that fall back to the end
  // of the value keep doing so.
  proto.setSelectionRange = function setSelectionRange() {};
  proto.select = function select() {};

  window.matchMedia = (media) => ({
    media,
    matches: reducedMotion && media.includes('prefers-reduced-motion'),
    addEventListener() {},
    removeEventListener() {},
    addListener() {},
    removeListener() {},
  });
  // react-dom reads `window.location.protocol` while it loads (its DevTools
  // hint); linkedom's window has no location.
  if (!window.location) {
    window.location = {
      protocol: 'vscode-webview:',
      href: 'vscode-webview://test/',
      origin: 'vscode-webview://test',
      search: '',
      hash: '',
    };
  }
  window.requestAnimationFrame = (callback) => {
    queueMicrotask(() => callback(Date.now()));
    return 1;
  };
  window.cancelAnimationFrame = () => {};
  window.getComputedStyle = () => ({ getPropertyValue: () => '' });
  // linkedom has no layout, so nothing ever resizes; a component that only
  // measures on resize needs the observer to exist and stay inert.
  class InertResizeObserver {
    constructor(callback) {
      this.callback = callback;
    }
    observe() {}
    unobserve() {}
    disconnect() {}
  }
  window.ResizeObserver = InertResizeObserver;
  // React builds a synthetic `select` event for focused text fields and reads
  // the window selection while doing it; linkedom has no selection model.
  const emptySelection = () => ({
    anchorNode: null,
    anchorOffset: 0,
    focusNode: null,
    focusOffset: 0,
    isCollapsed: true,
    rangeCount: 0,
    type: 'None',
    removeAllRanges() {},
    addRange() {},
    collapse() {},
    toString: () => '',
  });
  window.getSelection = emptySelection;
  document.getSelection = emptySelection;
  window.localStorage = {
    getItem: () => null,
    setItem: () => {},
    removeItem: () => {},
  };

  const saved = new Map();
  for (const key of GLOBAL_KEYS) {
    saved.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
  }
  // Some hosts expose a global as a getter-only accessor (`navigator` on
  // Node), so assignment fails; redefining the property works instead.
  const setGlobal = (key, value) => {
    try {
      Object.defineProperty(globalThis, key, {
        value,
        writable: true,
        enumerable: true,
        configurable: true,
      });
    } catch {
      // A non-configurable host global stays as it is; the world does not
      // depend on it.
    }
  };
  // A browser reports one navigator object, with a language, every time it is
  // asked. linkedom hands out a fresh one per access and none of them has
  // `language`, so a module that reads it while it loads crashes on
  // `undefined` before any test can say anything about it.
  const navigatorObject = { ...window.navigator, language: window.navigator.language ?? 'en-US' };
  try {
    Object.defineProperty(window, 'navigator', {
      value: navigatorObject,
      configurable: true,
      enumerable: true,
      writable: true,
    });
  } catch {
    // A window that refuses the write keeps its own; the global below is what
    // the bundled modules read.
  }
  setGlobal('window', window);
  setGlobal('document', document);
  setGlobal('navigator', navigatorObject);
  for (const key of [
    'HTMLElement',
    'HTMLInputElement',
    'HTMLTextAreaElement',
    'HTMLButtonElement',
    'Element',
    'Node',
    'Event',
    'CustomEvent',
    'MutationObserver',
  ]) {
    if (window[key] !== undefined) {
      setGlobal(key, window[key]);
    }
  }
  setGlobal('getComputedStyle', window.getComputedStyle);
  setGlobal('ResizeObserver', InertResizeObserver);
  setGlobal('requestAnimationFrame', window.requestAnimationFrame);
  setGlobal('cancelAnimationFrame', window.cancelAnimationFrame);
  setGlobal('localStorage', window.localStorage);
  setGlobal('IS_REACT_ACT_ENVIRONMENT', true);

  const restore = () => {
    for (const [key, descriptor] of saved) {
      if (descriptor) {
        Object.defineProperty(globalThis, key, descriptor);
      } else {
        delete globalThis[key];
      }
    }
  };

  function makeEvent(type, properties = {}) {
    const event = new window.Event(type, { bubbles: true, cancelable: true });
    for (const [name, value] of Object.entries(properties)) {
      Object.defineProperty(event, name, { value, enumerable: true, configurable: true });
    }
    return event;
  }

  return {
    React,
    act,
    window,
    document,
    restore,

    mount(element, container = document.getElementById('root')) {
      const { createRoot } = loadReactDomForWorld();
      const root = createRoot(container);
      act(() => {
        root.render(element);
      });
      return {
        rerender(next) {
          act(() => {
            root.render(next);
          });
        },
        unmount() {
          act(() => {
            root.unmount();
          });
        },
      };
    },

    activeElement() {
      return document.activeElement;
    },

    /** A keydown that reaches both React handlers and native document listeners. */
    keydown(target, key, properties = {}) {
      const event = makeEvent('keydown', {
        key,
        keyCode: KEY_CODES[key] ?? 0,
        which: KEY_CODES[key] ?? 0,
        shiftKey: false,
        ctrlKey: false,
        altKey: false,
        metaKey: false,
        isComposing: false,
        ...properties,
      });
      act(() => {
        target.dispatchEvent(event);
      });
      return event;
    },

    click(target) {
      const event = makeEvent('click', { button: 0, detail: 1 });
      act(() => {
        target.dispatchEvent(event);
      });
      return event;
    },

    /** Replaces a field's value the way a keystroke would, so React sees a change. */
    type(target, text) {
      const descriptor =
        Object.getOwnPropertyDescriptor(Object.getPrototypeOf(target), 'value') ??
        Object.getOwnPropertyDescriptor(target.constructor.prototype, 'value');
      if (descriptor?.set) {
        descriptor.set.call(target, text);
      } else {
        target.value = text;
      }
      const event = makeEvent('input', { data: text, inputType: 'insertText' });
      act(() => {
        target.dispatchEvent(event);
      });
      return event;
    },

    /** Lets queued microtasks (requestAnimationFrame callbacks) run inside act. */
    async flush() {
      await act(async () => {
        await Promise.resolve();
      });
    },
  };
}

module.exports = { createDomWorld, React, act };
