import type { PopupState } from "../types/capture";
import {
  capturePage,
  clearPendingQueue,
  connectPopupPort,
  deliverUnscopedQueue,
  disconnectAndRepair,
  downloadToProject,
  pairWithCode,
} from "./actions";
import {
  applyCopy,
  elements,
  popupState,
  renderState,
  renderTabLine,
  send,
  setFeedback,
  setMoreOpen,
  t,
} from "./domAndState";

async function init(): Promise<void> {
  applyCopy();
  connectPopupPort();
  elements.capturePanel.hidden = false;
  const [state] = await Promise.all([send({ type: "trainer:state" }), renderTabLine()]);
  renderState(state as PopupState);
  if (state && state.paired) {
    const refreshed = await send({ type: "trainer:refresh" });
    renderState(((refreshed && refreshed.state) || state) as PopupState);
  }
  window.setInterval(async () => {
    const next = await send({ type: "trainer:state" });
    if (next && next.state) renderState(next.state as PopupState);
    else if (next && typeof next.paired === "boolean") renderState(next as PopupState);
  }, 4000);
}

elements.capturePage.addEventListener("click", () => void capturePage());
elements.captureDownload.addEventListener("click", () => void downloadToProject());
elements.revoke.addEventListener("click", () => void disconnectAndRepair());

if (elements.pairAuto) {
  elements.pairAuto.addEventListener("click", () => {
    void (async () => {
      elements.pairAuto!.disabled = true;
      setFeedback(elements.pairFeedback, t("autoConnecting"), "");
      const result = await send({ type: "trainer:auto-pair" });
      elements.pairAuto!.disabled = false;
      if (result && result.ok) {
        setFeedback(elements.pairFeedback, t("pairSuccess"), "");
        renderState((result.state || (await send({ type: "trainer:state" }))) as PopupState);
      } else {
        setFeedback(elements.pairFeedback, String((result && result.message) || t("pairCodeHint")), "warn");
      }
    })();
  });
}

elements.pairForm.addEventListener("submit", (event) => void pairWithCode(event));
elements.pairCode.addEventListener("input", () => {
  const digits = elements.pairCode.value.replace(/[^0-9]/g, "").slice(0, 6);
  if (elements.pairCode.value !== digits) elements.pairCode.value = digits;
});

elements.moreToggle.addEventListener("click", () => setMoreOpen(elements.moreOptions.hidden));

document.addEventListener("keydown", (event) => {
  if (event.key === "Escape" && !elements.moreOptions.hidden) {
    event.preventDefault();
    setMoreOpen(false);
    elements.moreToggle.focus();
  }
});

if (elements.close) {
  elements.close.addEventListener("click", () => window.close());
}

elements.openTrainer.addEventListener("click", async () => {
  const tabId = popupState.currentTab.id;
  try {
    if (typeof chrome.sidePanel?.open === "function") {
      const target =
        typeof tabId === "number" && Number.isInteger(tabId)
          ? { tabId }
          : { windowId: chrome.windows?.WINDOW_ID_CURRENT };
      await chrome.sidePanel.open(target);
      void send({ type: "trainer:open-ask-panel", tabId, alreadyOpened: true });
    } else {
      const result = await send({ type: "trainer:open-ask-panel", tabId });
      if (!result?.ok) throw new Error(String(result?.message || "Side panel unavailable"));
    }
    window.close();
  } catch (error) {
    console.warn("Trainer side panel could not open:", error);
    setFeedback(elements.captureResult, t("openPanelFailed"), "error");
  }
});

if (elements.panelActionToggle) {
  elements.panelActionToggle.addEventListener("change", () => {
    const enabled = Boolean(elements.panelActionToggle!.checked);
    void send({
      type: "trainer:set-panel-behavior",
      openPanelOnActionClick: enabled,
    });
  });
}

if (elements.queueDeliver) {
  elements.queueDeliver.addEventListener("click", () => {
    void deliverUnscopedQueue();
  });
}

if (elements.queueClear) {
  elements.queueClear.addEventListener("click", () => {
    void clearPendingQueue();
  });
}

if (elements.reloadExtension) {
  elements.reloadExtension.addEventListener("click", async () => {
    elements.reloadExtension!.disabled = true;
    const result = await send({ type: "trainer:reload-extension" });
    if (result && result.ok) window.close();
    else elements.reloadExtension!.disabled = false;
  });
}

document.addEventListener("DOMContentLoaded", () => {
  void init();
});

// Expose renderState on globalThis for Node VM popup rendering tests.
(globalThis as Record<string, unknown>).renderState = renderState;
