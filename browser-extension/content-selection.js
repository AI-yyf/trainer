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
        el.closest('input, textarea, [contenteditable=""], [contenteditable="true"], [contenteditable="plaintext-only"]'),
      );
    }
    return false;
  }

  function readSelectionSnapshot() {
    if (isEditableTarget(document.activeElement)) {
      return { selection: '', anchor: '' };
    }
    let sel = null;
    try {
      sel = window.getSelection();
    } catch (_err) {
      return { selection: '', anchor: '' };
    }
    const raw = sel ? String(sel.toString() || '').trim() : '';
    if (!raw) {
      return { selection: '', anchor: '' };
    }
    let anchor = '';
    try {
      if (sel.rangeCount >= 1) {
        const common = sel.getRangeAt(0).commonAncestorContainer;
        if (isEditableTarget(common)) {
          return { selection: '', anchor: '' };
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
    const dedupKey = `${href}|${snap.anchor}|${snap.selection}`;
    if (dedupKey === lastSentKey) {
      return;
    }
    lastSentKey = dedupKey;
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
      // Extension context invalidated on reload; stay silent.
    }
  }

  function scheduleFlush() {
    if (timer !== null) {
      clearTimeout(timer);
    }
    timer = setTimeout(flushSelection, 200);
  }

  document.addEventListener('selectionchange', scheduleFlush, { passive: true });
  document.addEventListener('mouseup', scheduleFlush, { passive: true });
  document.addEventListener('keyup', scheduleFlush, { passive: true });
})();
