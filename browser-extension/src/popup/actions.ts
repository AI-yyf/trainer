import type { PopupState } from "../types/capture";
import {
  disarmQueueClearConfirm,
  disarmRevokeConfirm,
  elements,
  getTC,
  popupState,
  renderState,
  renderTabLine,
  send,
  setFeedback,
  t,
} from "./domAndState";

export async function refreshStateFromHost(): Promise<void> {
  const refreshed = await send({ type: "trainer:refresh" });
  renderState(((refreshed && refreshed.state) || (await send({ type: "trainer:state" }))) as PopupState);
}

export async function capturePage(): Promise<void> {
  disarmRevokeConfirm();
  const { url, title } = popupState.currentTab;
  elements.capturePage.disabled = true;
  setFeedback(elements.captureResult, t("captureBusy"), "");
  const result = await send({
    type: "trainer:capture",
    url,
    kind: getTC().detectKind(url),
    title: title || "",
  });
  const failed = result.status === "failed" || result.status === "unpaired";
  setFeedback(elements.captureResult, String(result.message || ""), failed ? "error" : "success");
  await refreshStateFromHost();
  await renderTabLine();
}

export async function downloadToProject(): Promise<void> {
  const target = String(elements.downloadTarget.textContent || "").trim() || getTC().DEFAULT_TARGET_DIR;
  elements.captureDownload.disabled = true;
  setFeedback(elements.downloadFeedback, t("downloadBusy"), "");
  const result = await send({
    type: "trainer:capture-tab",
    download: true,
    targetDir: target,
  });
  const failed = result.status === "failed" || result.status === "unpaired";
  setFeedback(elements.downloadFeedback, String(result.message || ""), failed ? "error" : "success");
  await refreshStateFromHost();
  await renderTabLine();
}

export async function deliverUnscopedQueue(): Promise<void> {
  if (!elements.queueDeliver || !elements.queueFeedback) return;
  disarmQueueClearConfirm();
  elements.queueDeliver.disabled = true;
  setFeedback(elements.queueFeedback, t("captureBusy"), "");
  const result = await send({ type: "trainer:deliver-unscoped" });
  elements.queueDeliver.disabled = false;
  const tone = result && result.ok ? "success" : "error";
  setFeedback(elements.queueFeedback, String((result && result.message) || ""), tone);
  renderState(((result && result.state) || (await send({ type: "trainer:state" }))) as PopupState);
}

export async function clearPendingQueue(): Promise<void> {
  if (!elements.queueClear || !elements.queueFeedback) return;
  // Inline two-click confirmation avoids native modal dialogs that close MV3 popups.
  if (!popupState.pendingQueueClearConfirm) {
    popupState.pendingQueueClearConfirm = true;
    elements.queueClear.classList.add("pill--danger");
    elements.queueClear.setAttribute("aria-pressed", "true");
    setFeedback(elements.queueFeedback, t("queueClearConfirm"), "warn");
    popupState.pendingQueueClearTimer = window.setTimeout(() => {
      disarmQueueClearConfirm();
    }, 6000);
    return;
  }
  disarmQueueClearConfirm();
  elements.queueClear.disabled = true;
  const result = await send({ type: "trainer:clear-queue" });
  elements.queueClear.disabled = false;
  setFeedback(elements.queueFeedback, String((result && result.message) || t("queueCleared")), "success");
  renderState(((result && result.state) || (await send({ type: "trainer:state" }))) as PopupState);
}

export async function disconnectAndRepair(): Promise<void> {
  if (!elements.revoke || !elements.captureResult) return;
  // Inline two-click confirmation avoids native modal dialogs that close MV3 popups.
  if (!popupState.pendingRevokeConfirm) {
    popupState.pendingRevokeConfirm = true;
    elements.revoke.classList.add("iconbtn--danger");
    elements.revoke.setAttribute("aria-pressed", "true");
    setFeedback(elements.captureResult, t("pairRevokeHint"), "warn");
    popupState.pendingRevokeTimer = window.setTimeout(() => {
      disarmRevokeConfirm();
      if (elements.captureResult && elements.captureResult.textContent === t("pairRevokeHint")) {
        setFeedback(elements.captureResult, "", "");
      }
    }, 6000);
    return;
  }
  disarmRevokeConfirm();
  elements.revoke.disabled = true;
  try {
    const result = await send({ type: "trainer:revoke" });
    renderState(((result && result.state) || (await send({ type: "trainer:state" }))) as PopupState);
    setFeedback(elements.captureResult, String((result && result.message) || t("pairRevokeDone")), "");
    await renderTabLine();
  } finally {
    elements.revoke.disabled = false;
  }
}

export async function pairWithCode(event: Event): Promise<void> {
  event.preventDefault();
  const code = getTC().normalizePairCode(elements.pairCode.value);
  elements.pairSubmit.disabled = true;
  elements.pairCode.setAttribute("aria-invalid", "false");
  const result = await send({ type: "trainer:pair-with-code", code });
  const failed = !result || result.ok !== true;
  if (failed) {
    elements.pairCode.setAttribute("aria-invalid", "true");
    setFeedback(elements.pairFeedback, String((result && result.message) || t("pairCodeRejected")), "error");
  } else {
    elements.pairCode.value = "";
    setFeedback(elements.pairFeedback, t("pairSuccess"), "");
  }
  elements.pairSubmit.disabled = false;
  if (!failed) {
    renderState(((result && result.state) || (await send({ type: "trainer:state" }))) as PopupState);
  }
}

export function connectPopupPort(): void {
  if (typeof chrome === "undefined" || !chrome.runtime || typeof chrome.runtime.connect !== "function") {
    return;
  }
  try {
    const port = chrome.runtime.connect({ name: "trainer-popup" });
    port.onMessage?.addListener((msg) => {
      if (msg && (msg.type === "trainer:update-ready" || msg.type === "trainer:update-cleared")) {
        void send({ type: "trainer:state" }).then((next) => {
          if (next && typeof next.paired === "boolean") renderState(next as PopupState);
        });
      }
    });
  } catch {
    /* ignore during reload boundary */
  }
}
