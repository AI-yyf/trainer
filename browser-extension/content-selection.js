'use strict';

/**
 * Passive zero-DOM-intrusion selection listener for Trainer Side Panel.
 * Injects zero elements or styles into the host page; forwards debounced
 * text selection updates to the extension worker so an open Side Panel can
 * offer instant 1-click "Quote selection (N chars)" without right-clicking.
 */
(function registerTrainerPassiveSelectionSync() {
  if (typeof window === 'undefined' || typeof document === 'undefined') {
    return;
  }
  if (document.contentType === 'application/pdf') {
    return;
  }
  if (typeof chrome === 'undefined' || !chrome.runtime || typeof chrome.runtime.sendMessage !== 'function') {
    return;
  }

  let timer = null;
  let lastSentKey = '';
  let hasSentNonEmpty = false;
  let tornDown = false;
  let lastKnownHref = String((window.location && window.location.href) || '');

  function teardownListeners() {
    if (tornDown) return;
    tornDown = true;
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
    if (typeof document.removeEventListener === 'function') {
      document.removeEventListener('selectionchange', scheduleFlush);
      document.removeEventListener('mouseup', scheduleFlush);
      document.removeEventListener('keyup', scheduleFlush);
    }
    if (typeof window.removeEventListener === 'function') {
      window.removeEventListener('popstate', handleRouteChange);
      window.removeEventListener('hashchange', handleRouteChange);
    }
  }

  function isEditableTarget(node) {
    if (!node || typeof node !== 'object') {
      return false;
    }
    const el = node instanceof Element ? node : node.parentElement;
    if (!el) {
      return false;
    }
    const tag = String(el.tagName || '').toUpperCase();
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') {
      return true;
    }
    if (el.isContentEditable) {
      return true;
    }
    if (typeof el.closest === 'function') {
      return Boolean(
        el.closest(
          'input, textarea, [contenteditable=""], [contenteditable="true"], [contenteditable="plaintext-only"], [role="textbox"], .monaco-editor, .cm-editor, .cm-content, .ace_editor',
        ),
      );
    }
    return false;
  }

  function readSelectionSnapshot() {
    let sel = null;
    try {
      sel = window.getSelection();
    } catch (_err) {
      return { selection: '', anchor: '', editableRedacted: false };
    }
    const raw = sel ? String(sel.toString() || '').trim() : '';
    if (isEditableTarget(document.activeElement)) {
      return { selection: '', anchor: '', editableRedacted: Boolean(raw) };
    }
    if (!raw) {
      return { selection: '', anchor: '', editableRedacted: false };
    }
    let anchor = '';
    try {
      if (sel.rangeCount >= 1) {
        const common = sel.getRangeAt(0).commonAncestorContainer;
        if (isEditableTarget(common)) {
          return { selection: '', anchor: '', editableRedacted: true };
        }
        const el = common instanceof Element ? common : common ? common.parentElement : null;
        const anchorEl = el && typeof el.closest === 'function' ? el.closest('[id]') : null;
        if (anchorEl && anchorEl.id && String(anchorEl.id).length <= 200) {
          anchor = String(anchorEl.id);
        }
      }
    } catch (_err) {
      anchor = '';
    }
    return {
      selection: raw.slice(0, 4000),
      anchor,
      editableRedacted: false,
    };
  }

  function flushSelection() {
    timer = null;
    if (document.visibilityState === 'hidden') {
      return;
    }
    const href = String(window.location && window.location.href ? window.location.href : '');
    if (!/^https?:\/\//i.test(href)) {
      return;
    }
    const snap = readSelectionSnapshot();
    if (!snap.selection && !hasSentNonEmpty && !snap.editableRedacted) {
      return;
    }
    const dedupKey = `${href}|${snap.anchor}|${snap.selection}`;
    if (dedupKey === lastSentKey) {
      return;
    }
    lastSentKey = dedupKey;
    hasSentNonEmpty = Boolean(snap.selection);
    try {
      chrome.runtime.sendMessage(
        {
          type: 'trainer:live-selection',
          url: href,
          title: String(document.title || ''),
          selection: snap.selection,
          anchor: snap.anchor,
        },
        () => {
          void chrome.runtime.lastError;
        },
      );
    } catch (_err) {
      // Extension context invalidated on reload; stop listening cleanly.
      teardownListeners();
    }
  }

  function scheduleFlush() {
    checkSpaUrlDrift();
    if (timer !== null) {
      clearTimeout(timer);
    }
    timer = setTimeout(flushSelection, 200);
  }

  function extractVisiblePageContent() {
    try {
      const SKIP_TAGS = new Set([
        'SCRIPT', 'STYLE', 'NOSCRIPT', 'SVG', 'CANVAS',
        'NAV', 'FOOTER', 'HEADER', 'ASIDE', 'TEMPLATE', 'IFRAME',
      ]);
      const BLOCK_TAGS = new Set([
        'ADDRESS', 'ARTICLE', 'BLOCKQUOTE', 'DD', 'DETAILS', 'DIALOG', 'DIV', 'DL', 'DT',
        'FIELDSET', 'FIGCAPTION', 'FIGURE', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'HR', 'LI',
        'MAIN', 'OL', 'P', 'PRE', 'SECTION', 'SUMMARY', 'TABLE', 'TR', 'UL',
      ]);
      const walkVisible = (rootNode) => {
        const chunks = [];
        let charCount = 0;
        const LIMIT = 28000;
        const push = (piece) => {
          if (!piece || charCount >= LIMIT) return;
          chunks.push(piece);
          charCount += piece.length;
        };
        const walk = (node, inPre) => {
          if (!node || charCount >= LIMIT) return;
          if (node.nodeType === 3) {
            const raw = String(node.nodeValue || '');
            const text = inPre ? raw : raw.replace(/\s+/g, ' ');
            if (text) push(text);
            return;
          }
          if (node.nodeType !== 1) return;
          const tag = node.tagName;
          if (SKIP_TAGS.has(tag)) return;
          if (node.hidden || node.getAttribute('aria-hidden') === 'true') return;
          if (typeof window.getComputedStyle === 'function') {
            const style = window.getComputedStyle(node);
            if (style && (style.display === 'none' || style.visibility === 'hidden' || style.visibility === 'collapse')) {
              return;
            }
          }
          if (tag === 'BR') { push('\n'); return; }
          const isBlock = BLOCK_TAGS.has(tag);
          const isCell = tag === 'TD' || tag === 'TH';
          if (isBlock) push('\n');
          const nextPre = inPre || tag === 'PRE';
          for (let child = node.firstChild; child && charCount < LIMIT; child = child.nextSibling) {
            walk(child, nextPre);
          }
          if (isCell) push('\t');
          else if (isBlock) push('\n');
        };
        walk(rootNode, false);
        return chunks.join('').replace(/\r\n/g, '\n').replace(/[ \t]+\n/g, '\n').replace(/\n[ \t]+/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
      };
      const rootCandidate =
        document.querySelector('article') ||
        document.querySelector('main') ||
        document.querySelector('[role="main"]') ||
        document.body;
      if (!rootCandidate) return '';
      const rawText = walkVisible(rootCandidate);
      const fallbackBody = document.body
        ? String(document.body.innerText || '').replace(/\r\n/g, '\n').replace(/[ \t]+\n/g, '\n').replace(/\n[ \t]+/g, '\n').replace(/\n{3,}/g, '\n\n').trim()
        : '';
      return (rawText.length >= 160 ? rawText : fallbackBody || rawText).slice(0, 24000);
    } catch (_domErr) {
      return '';
    }
  }

  function handleRouteChange() {
    const href = String((window.location && window.location.href) || '');
    lastKnownHref = href;
    if (!hasSentNonEmpty || !/^https?:\/\//i.test(href)) {
      return;
    }
    lastSentKey = `${href}||`;
    hasSentNonEmpty = false;
    try {
      chrome.runtime.sendMessage(
        { type: 'trainer:live-selection', url: href, title: String(document.title || ''), selection: '', anchor: '' },
        () => { void chrome.runtime.lastError; },
      );
    } catch (_err) {
      teardownListeners();
    }
  }

  function checkSpaUrlDrift() {
    const href = String((window.location && window.location.href) || '');
    if (href && href !== lastKnownHref) {
      handleRouteChange();
    }
  }

  if (chrome.runtime && chrome.runtime.onMessage && typeof chrome.runtime.onMessage.addListener === 'function') {
    chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
      if (!message || message.type !== 'trainer:read-page-context') {
        return false;
      }
      const expectedUrl = typeof message.expectedUrl === 'string' ? message.expectedUrl : '';
      if (expectedUrl && window.location.href !== expectedUrl) {
        sendResponse(null);
        return false;
      }
      const snap = readSelectionSnapshot();
      sendResponse({
        selection: snap.selection,
        anchor: snap.anchor || undefined,
        content: extractVisiblePageContent(),
      });
      return false;
    });
  }

  document.addEventListener('selectionchange', scheduleFlush, { passive: true });
  document.addEventListener('mouseup', scheduleFlush, { passive: true });
  document.addEventListener('keyup', scheduleFlush, { passive: true });
  if (typeof window.addEventListener === 'function') {
    window.addEventListener('popstate', handleRouteChange, { passive: true });
    window.addEventListener('hashchange', handleRouteChange, { passive: true });
  }
})();
