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

  // ---------------------------------------------------------------------------
  // Localized labels (eight languages)
  //
  // This file is injected into every PDF page, so it must not pull the whole
  // multi-thousand-line shared.js module into the page context just to
  // translate eleven strings. It therefore carries its own compact table,
  // mirroring the eight locales of shared.js (zh, en, es, fr, de, ja, ko, pt)
  // with the same prefix-match + en-fallback resolution.
  // ---------------------------------------------------------------------------

  const PDF_FLOAT_COPY = {
    zh: {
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
    },
    en: {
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
    },
    es: {
      idle: 'Guardar PDF',
      title: 'Captura este PDF en la biblioteca de aprendizaje emparejada de Trainer',
      ask: 'Preguntar al Coach',
      askTitle: 'Abrir el panel lateral de Trainer para este PDF',
      askFallback: 'Haz clic en el icono de la barra de herramientas',
      working: 'Guardando…',
      done: 'Guardado',
      duplicate: 'En la biblioteca',
      queued: 'En cola sin conexión',
      needsPair: 'Empareja Trainer primero',
      failed: 'Reintentar el guardado',
    },
    fr: {
      idle: 'Enregistrer le PDF',
      title: 'Capturer ce PDF dans la bibliothèque d’apprentissage appairée de Trainer',
      ask: 'Demander au Coach',
      askTitle: 'Ouvrir le panneau latéral Trainer pour ce PDF',
      askFallback: 'Cliquez sur l’icône de la barre d’outils',
      working: 'Enregistrement…',
      done: 'Enregistré',
      duplicate: 'Dans la bibliothèque',
      queued: 'Mis en attente hors ligne',
      needsPair: 'Appairez d’abord Trainer',
      failed: 'Réessayer l’enregistrement',
    },
    de: {
      idle: 'PDF speichern',
      title: 'Dieses PDF in die gekoppelte Trainer-Lernbibliothek aufnehmen',
      ask: 'Coach fragen',
      askTitle: 'Trainer-Seitenleiste für dieses PDF öffnen',
      askFallback: 'Symbol in der Symbolleiste anklicken',
      working: 'Wird gespeichert…',
      done: 'Gespeichert',
      duplicate: 'In der Bibliothek',
      queued: 'Offline in der Warteschlange',
      needsPair: 'Trainer zuerst koppeln',
      failed: 'Speichern wiederholen',
    },
    ja: {
      idle: 'PDFを収録',
      title: 'このPDFをペアリング済みのTrainerライブラリに収録します',
      ask: 'Coachに質問',
      askTitle: 'このPDFでTrainerの学習サイドパネルを開きます',
      askFallback: 'ツールバーのアイコンをクリックしてください',
      working: '収録中…',
      done: '収録しました',
      duplicate: 'ライブラリにあります',
      queued: 'オフラインで待機中',
      needsPair: '先にTrainerをペアリングしてください',
      failed: '収録に失敗しました。再試行してください',
    },
    ko: {
      idle: 'PDF 수록',
      title: '이 PDF를 페어링된 Trainer 학습 라이브러리에 수록합니다',
      ask: 'Coach에게 질문',
      askTitle: '이 PDF로 Trainer 학습 사이드 패널을 엽니다',
      askFallback: '툴바 아이콘을 클릭하세요',
      working: '수록 중…',
      done: '수록했습니다',
      duplicate: '라이브러리에 있습니다',
      queued: '오프라인 대기열에 넣음',
      needsPair: '먼저 Trainer를 페어링하세요',
      failed: '수록에 실패했습니다. 다시 시도하세요',
    },
    pt: {
      idle: 'Salvar PDF',
      title: 'Capture este PDF na biblioteca de aprendizado pareada do Trainer',
      ask: 'Perguntar ao Coach',
      askTitle: 'Abrir o painel lateral do Trainer para este PDF',
      askFallback: 'Clique no ícone da barra de ferramentas',
      working: 'Salvando…',
      done: 'Salvo',
      duplicate: 'Na biblioteca',
      queued: 'Na fila offline',
      needsPair: 'Emparelhe o Trainer primeiro',
      failed: 'Tentar salvar novamente',
    },
  };

  const PDF_FLOAT_LOCALE_PREFIXES = ['zh', 'en', 'es', 'fr', 'de', 'ja', 'ko', 'pt'];

  /**
   * BCP 47 prefix match on the browser locale: zh-TW → zh, en-GB → en,
   * es-419 → es, pt-PT → pt, ja → ja. Anything unrecognized falls back to en.
   */
  function resolvePdfFloatLocale(language) {
    const value = String(language || '').trim().toLowerCase();
    if (!value) {
      return 'en';
    }
    for (const prefix of PDF_FLOAT_LOCALE_PREFIXES) {
      if (value === prefix || value.indexOf(`${prefix}-`) === 0 || value.indexOf(`${prefix}_`) === 0) {
        return prefix;
      }
    }
    return 'en';
  }

  const PDF_FLOAT_DISMISS = {
    zh: '隐藏此工具条',
    en: 'Hide this bar',
    es: 'Ocultar esta barra',
    fr: 'Masquer cette barre',
    de: 'Diese Leiste ausblenden',
    ja: 'このバーを隠す',
    ko: '이 막대 숨기기',
    pt: 'Ocultar esta barra',
  };

  const locale = resolvePdfFloatLocale(typeof navigator !== 'undefined' ? navigator.language : '');
  const labels = Object.assign({}, PDF_FLOAT_COPY.en, PDF_FLOAT_COPY[locale]);
  const dismissLabel = PDF_FLOAT_DISMISS[locale] || PDF_FLOAT_DISMISS.en;

  function createBar() {
    const bar = document.createElement('div');
    bar.id = BAR_ID;
    bar.setAttribute('role', 'group');
    bar.style.cssText = [
      'position: fixed',
      'right: 22px',
      'bottom: 26px',
      'max-width: calc(100vw - 32px)',
      'z-index: 2147483647',
      'display: inline-flex',
      'align-items: stretch',
      'gap: 0',
      'padding: 0',
      'overflow: hidden',
      'border: 1px solid rgba(15, 23, 42, 0.22)',
      'border-radius: 999px',
      'background: rgba(15, 23, 42, 0.90)',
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
      'padding: 7px 13px',
      'border: none',
      'border-radius: 0',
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
      'padding: 7px 12px',
      'border: none',
      'border-left: 1px solid rgba(255, 255, 255, 0.16)',
      'border-radius: 0',
      'background: transparent',
      'color: #e2e8f0',
      'font: inherit',
      'cursor: pointer',
    ].join('; ');

    let busy = false;
    let saveResetTimer = null;
    const clearSaveResetTimer = () => {
      if (saveResetTimer !== null) {
        clearTimeout(saveResetTimer);
        saveResetTimer = null;
      }
    };
    const settle = (text, disable, autoReset) => {
      clearSaveResetTimer();
      saveBtn.textContent = text;
      if (disable) {
        saveBtn.disabled = true;
        saveBtn.style.cursor = 'default';
        saveBtn.style.opacity = '0.88';
      } else if (autoReset) {
        saveResetTimer = setTimeout(() => {
          if (!busy && !saveBtn.disabled) saveBtn.textContent = labels.idle;
          saveResetTimer = null;
        }, 4500);
      }
    };

    saveBtn.addEventListener('click', () => {
      if (busy || saveBtn.disabled) return;
      clearSaveResetTimer();
      busy = true;
      saveBtn.textContent = labels.working;
      try {
        chrome.runtime.sendMessage(
          { type: 'trainer:pdf-capture', url: location.href, title: document.title || '' },
          (response) => {
            busy = false;
            if (chrome.runtime.lastError) {
              settle(labels.failed, false, true);
              return;
            }
            const status = response && response.status ? String(response.status) : 'failed';
            if (status === 'ok') return settle(labels.done, true, false);
            if (status === 'duplicated' || status === 'duplicate-local') return settle(labels.duplicate, true, false);
            if (status === 'queued') return settle(labels.queued, false, true);
            if (status === 'unpaired') return settle(labels.needsPair, false, true);
            settle(labels.failed, false, true);
          },
        );
      } catch (_err) {
        busy = false;
        settle(labels.failed, false, true);
      }
    });

    let askResetTimer = null;
    const showAskFallback = () => {
      askBtn.textContent = labels.askFallback;
      if (askResetTimer !== null) {
        clearTimeout(askResetTimer);
      }
      askResetTimer = setTimeout(() => {
        askBtn.textContent = labels.ask;
        askResetTimer = null;
      }, 2600);
    };
    askBtn.addEventListener('click', () => {
      try {
        chrome.runtime.sendMessage(
          { type: 'trainer:open-ask-panel', url: location.href, title: document.title || '' },
          (response) => {
            const failed = Boolean(chrome.runtime.lastError) || !response || response.ok !== true;
            if (failed) {
              showAskFallback();
            }
          },
        );
      } catch (_err) {
        showAskFallback();
      }
    });

    const dismissBtn = document.createElement('span');
    dismissBtn.setAttribute('role', 'button');
    dismissBtn.setAttribute('tabindex', '0');
    dismissBtn.setAttribute('data-trainer-pdf-dismiss', 'true');
    dismissBtn.textContent = '×';
    dismissBtn.title = dismissLabel;
    dismissBtn.setAttribute('aria-label', dismissLabel);
    dismissBtn.style.cssText = [
      'display: inline-flex',
      'align-items: center',
      'padding: 7px 10px',
      'border: none',
      'border-left: 1px solid rgba(255, 255, 255, 0.14)',
      'border-radius: 0',
      'background: transparent',
      'color: #94a3b8',
      'font: inherit',
      'cursor: pointer',
      'user-select: none',
    ].join('; ');
    const dismissBar = () => {
      clearSaveResetTimer();
      if (askResetTimer !== null) {
        clearTimeout(askResetTimer);
        askResetTimer = null;
      }
      if (typeof bar.remove === 'function') bar.remove();
      else if (bar.parentNode && typeof bar.parentNode.removeChild === 'function') bar.parentNode.removeChild(bar);
    };
    dismissBtn.addEventListener('click', dismissBar);
    dismissBtn.addEventListener('keydown', (event) => {
      if (event && (event.key === 'Enter' || event.key === ' ')) {
        event.preventDefault?.();
        dismissBar();
      }
    });

    bar.appendChild(saveBtn);
    bar.appendChild(askBtn);
    bar.appendChild(dismissBtn);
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
