'use strict';

/**
 * Minimal PDF-only dual-action pill: mounted strictly on HTTP(S) PDF URLs
 * so normal web pages never pay floating UI overhead. Offers both 1-click
 * capture into the Trainer Library and opening the Coach Side Panel.
 */
(function mountTrainerPdfAffordance() {
  const BAR_ID = 'trainer-capture-pdf-float';
  if (typeof document === 'undefined' || !document || document.contentType !== 'application/pdf') {
    return;
  }
  if (document.getElementById(BAR_ID)) {
    return;
  }
  if (typeof chrome === 'undefined' || !chrome.runtime || typeof chrome.runtime.sendMessage !== 'function') {
    return;
  }

  const locale = String((typeof navigator !== 'undefined' && navigator.language) || 'en').toLowerCase();
  const isZh = locale.startsWith('zh');
  const labels = isZh
    ? {
        idle: '加入资料库',
        title: '将当前 PDF 收录到配对的 Trainer 资料库',
        ask: '问教练',
        askTitle: '打开 Trainer 侧边栏并结合当前 PDF 提问',
        askFallback: '请点扩展图标打开',
        working: '正在收录…',
        done: '已加入资料库',
        duplicate: '已在资料库中',
        queued: '已离线暂存',
        needsPair: '请先在扩展弹窗配对',
        failed: '收录失败，点击重试',
      }
    : {
        idle: 'Save PDF',
        title: 'Capture this PDF into the paired Trainer library',
        ask: 'Ask Coach',
        askTitle: 'Open Trainer Side Panel for this PDF',
        askFallback: 'Click toolbar icon',
        working: 'Saving…',
        done: 'Saved',
        duplicate: 'In library',
        queued: 'Queued offline',
        needsPair: 'Pair Trainer first',
        failed: 'Retry save',
      };

  function createBar() {
    const bar = document.createElement('div');
    bar.id = BAR_ID;
    bar.setAttribute('role', 'group');
    bar.style.cssText = [
      'position: fixed',
      'right: 18px',
      'bottom: 18px',
      'z-index: 2147483647',
      'display: inline-flex',
      'align-items: center',
      'gap: 2px',
      'padding: 3px',
      'border: 1px solid rgba(15, 23, 42, 0.22)',
      'border-radius: 999px',
      'background: rgba(15, 23, 42, 0.88)',
      'backdrop-filter: blur(8px)',
      'box-shadow: 0 8px 22px rgba(15, 23, 42, 0.32)',
      'font: 600 12px/1.2 -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", sans-serif',
    ].join('; ');

    const saveBtn = document.createElement('button');
    saveBtn.type = 'button';
    saveBtn.textContent = labels.idle;
    saveBtn.title = labels.title;
    saveBtn.setAttribute('aria-label', labels.title);
    saveBtn.style.cssText = [
      'padding: 6px 12px',
      'border: none',
      'border-radius: 999px',
      'background: #2563eb',
      'color: #ffffff',
      'font: inherit',
      'cursor: pointer',
    ].join('; ');

    const askBtn = document.createElement('button');
    askBtn.type = 'button';
    askBtn.textContent = labels.ask;
    askBtn.title = labels.askTitle;
    askBtn.setAttribute('aria-label', labels.askTitle);
    askBtn.style.cssText = [
      'padding: 6px 11px',
      'border: none',
      'border-radius: 999px',
      'background: transparent',
      'color: #e2e8f0',
      'font: inherit',
      'cursor: pointer',
    ].join('; ');

    let busy = false;
    const settle = (text, disable) => {
      saveBtn.textContent = text;
      if (disable) {
        saveBtn.disabled = true;
        saveBtn.style.cursor = 'default';
        saveBtn.style.opacity = '0.88';
      }
    };

    saveBtn.addEventListener('click', () => {
      if (busy || saveBtn.disabled) return;
      busy = true;
      saveBtn.textContent = labels.working;
      chrome.runtime.sendMessage(
        { type: 'trainer:pdf-capture', url: location.href, title: document.title || '' },
        (response) => {
          busy = false;
          if (chrome.runtime.lastError) {
            settle(labels.failed, false);
            return;
          }
          const status = response && response.status ? String(response.status) : 'failed';
          if (status === 'ok') return settle(labels.done, true);
          if (status === 'duplicated' || status === 'duplicate-local') return settle(labels.duplicate, true);
          if (status === 'queued') return settle(labels.queued, false);
          if (status === 'unpaired') return settle(labels.needsPair, false);
          settle(labels.failed, false);
        },
      );
    });

    let askResetTimer = null;
    askBtn.addEventListener('click', () => {
      chrome.runtime.sendMessage(
        { type: 'trainer:open-ask-panel', url: location.href, title: document.title || '' },
        (response) => {
          const failed = Boolean(chrome.runtime.lastError) || !response || response.ok !== true;
          if (!failed) {
            return;
          }
          askBtn.textContent = labels.askFallback;
          if (askResetTimer !== null) {
            clearTimeout(askResetTimer);
          }
          askResetTimer = setTimeout(() => {
            askBtn.textContent = labels.ask;
            askResetTimer = null;
          }, 2600);
        },
      );
    });

    bar.appendChild(saveBtn);
    bar.appendChild(askBtn);
    return bar;
  }

  const attach = () => {
    const root = document.body || document.documentElement;
    if (root && !document.getElementById(BAR_ID)) {
      root.appendChild(createBar());
    }
  };

  if (document.body) {
    attach();
  } else {
    document.addEventListener('DOMContentLoaded', attach, { once: true });
  }
})();
