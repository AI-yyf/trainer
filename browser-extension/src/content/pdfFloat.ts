/**
 * Minimal PDF-only action pill mounted strictly on PDF tabs. Offers 1-click
 * capture into the Trainer Library, opening the Coach Side Panel, and
 * capturing the current PDF page as a screenshot for multimodal questions.
 */
import { resolvePdfFloatCopy } from "./pdfFloatCopy";

(function mountTrainerPdfAffordance() {
  const BAR_ID = "trainer-capture-pdf-float";
  if (typeof document === "undefined" || !document || document.contentType !== "application/pdf") return;
  if (document.getElementById(BAR_ID)) return;
  if (typeof chrome === "undefined" || !chrome.runtime || typeof chrome.runtime.sendMessage !== "function") {
    return;
  }

  const { labels, dismissLabel } = resolvePdfFloatCopy(typeof navigator !== "undefined" ? navigator.language : "");

  function createBar(): HTMLDivElement {
    const bar = document.createElement("div");
    bar.id = BAR_ID;
    bar.setAttribute("role", "group");
    bar.style.cssText = [
      "position: fixed", "right: 22px", "bottom: 26px", "max-width: calc(100vw - 32px)",
      "z-index: 2147483647", "display: inline-flex", "align-items: stretch", "gap: 0", "padding: 0",
      "overflow: hidden", "border: 1px solid rgba(15, 23, 42, 0.22)", "border-radius: 999px",
      "background: rgba(15, 23, 42, 0.90)", "backdrop-filter: blur(8px)",
      "box-shadow: 0 8px 22px rgba(15, 23, 42, 0.32)",
      'font: 600 12px/1.2 -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", sans-serif',
    ].join("; ");

    const mkBtn = (text: string, title: string, primary = false): HTMLButtonElement => {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.textContent = text;
      btn.title = title;
      btn.setAttribute("aria-label", title);
      btn.style.cssText = primary
        ? "padding: 7px 13px; border: none; border-radius: 0; background: #2563eb; color: #ffffff; font: inherit; cursor: pointer"
        : "padding: 7px 12px; border: none; border-left: 1px solid rgba(255, 255, 255, 0.16); border-radius: 0; background: transparent; color: #e2e8f0; font: inherit; cursor: pointer";
      return btn;
    };

    const saveBtn = mkBtn(labels.idle, labels.title, true);
    const askBtn = mkBtn(labels.ask, labels.askTitle);
    const snapBtn = mkBtn(labels.snap, labels.snapTitle);

    let busy = false;
    let saveResetTimer: ReturnType<typeof setTimeout> | null = null;
    const clearSaveResetTimer = () => {
      if (saveResetTimer !== null) { clearTimeout(saveResetTimer); saveResetTimer = null; }
    };
    const settle = (text: string, disable: boolean, autoReset: boolean) => {
      clearSaveResetTimer();
      saveBtn.textContent = text;
      if (disable) {
        saveBtn.disabled = true;
        saveBtn.style.cursor = "default";
        saveBtn.style.opacity = "0.88";
      } else if (autoReset) {
        saveResetTimer = setTimeout(() => {
          if (!busy && !saveBtn.disabled) saveBtn.textContent = labels.idle;
          saveResetTimer = null;
        }, 4500);
      }
    };

    saveBtn.addEventListener("click", () => {
      if (busy || saveBtn.disabled) return;
      clearSaveResetTimer();
      busy = true;
      saveBtn.textContent = labels.working;
      try {
        chrome.runtime!.sendMessage(
          { type: "trainer:pdf-capture", url: location.href, title: document.title || "" },
          (response) => {
            busy = false;
            if (chrome.runtime!.lastError) { settle(labels.failed, false, true); return; }
            const status = response && response.status ? String(response.status) : "failed";
            if (status === "ok") return settle(labels.done, true, false);
            if (status === "duplicated" || status === "duplicate-local") return settle(labels.duplicate, true, false);
            if (status === "queued") return settle(labels.queued, false, true);
            if (status === "unpaired") return settle(labels.needsPair, false, true);
            settle(labels.failed, false, true);
          },
        );
      } catch {
        busy = false;
        settle(labels.failed, false, true);
      }
    });

    let askResetTimer: ReturnType<typeof setTimeout> | null = null;
    const showAskFallback = (targetBtn: HTMLButtonElement, defaultText: string) => {
      targetBtn.textContent = labels.askFallback;
      if (askResetTimer !== null) clearTimeout(askResetTimer);
      askResetTimer = setTimeout(() => {
        targetBtn.textContent = defaultText;
        askResetTimer = null;
      }, 2600);
    };
    const openPanel = (captureScreenshot: boolean, targetBtn: HTMLButtonElement, defaultText: string) => {
      try {
        chrome.runtime!.sendMessage(
          {
            type: "trainer:open-ask-panel",
            url: location.href,
            title: document.title || "",
            ...(captureScreenshot ? { captureScreenshot: true } : {}),
          },
          (response) => {
            if (Boolean(chrome.runtime!.lastError) || !response || response.ok !== true) {
              showAskFallback(targetBtn, defaultText);
            }
          },
        );
      } catch {
        showAskFallback(targetBtn, defaultText);
      }
    };
    askBtn.addEventListener("click", () => openPanel(false, askBtn, labels.ask));
    snapBtn.addEventListener("click", () => openPanel(true, snapBtn, labels.snap));

    const dismissBtn = document.createElement("span");
    dismissBtn.setAttribute("role", "button");
    dismissBtn.setAttribute("tabindex", "0");
    dismissBtn.setAttribute("data-trainer-pdf-dismiss", "true");
    dismissBtn.textContent = "×";
    dismissBtn.title = dismissLabel;
    dismissBtn.setAttribute("aria-label", dismissLabel);
    dismissBtn.style.cssText =
      "display: inline-flex; align-items: center; padding: 7px 10px; border: none; border-left: 1px solid rgba(255, 255, 255, 0.14); border-radius: 0; background: transparent; color: #94a3b8; font: inherit; cursor: pointer; user-select: none";
    const dismissBar = () => {
      clearSaveResetTimer();
      if (askResetTimer !== null) { clearTimeout(askResetTimer); askResetTimer = null; }
      if (typeof bar.remove === "function") bar.remove();
      else bar.parentNode?.removeChild?.(bar);
    };
    dismissBtn.addEventListener("click", dismissBar);
    dismissBtn.addEventListener("keydown", (event) => {
      if (event && (event.key === "Enter" || event.key === " ")) { event.preventDefault?.(); dismissBar(); }
    });

    bar.appendChild(saveBtn);
    bar.appendChild(askBtn);
    bar.appendChild(snapBtn);
    bar.appendChild(dismissBtn);
    return bar;
  }

  const attach = () => {
    const root = document.body || document.documentElement;
    if (root && !document.getElementById(BAR_ID)) root.appendChild(createBar());
  };
  if (document.body) attach();
  else document.addEventListener("DOMContentLoaded", attach, { once: true });
})();
