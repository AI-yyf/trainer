import type { PopupState } from "../types/capture";

export const getTC = (): typeof TrainerCapture => {
  if (typeof self !== "undefined" && (self as unknown as { TrainerCapture?: typeof TrainerCapture }).TrainerCapture) {
    return (self as unknown as { TrainerCapture: typeof TrainerCapture }).TrainerCapture;
  }
  return (globalThis as { TrainerCapture: typeof TrainerCapture }).TrainerCapture;
};

export const elements = {
  capturePanel: document.getElementById("capture-panel") as HTMLElement,
  pageLine: document.getElementById("page-line") as HTMLElement,
  destination: document.getElementById("capture-destination") as HTMLElement,
  capturePage: document.getElementById("capture-page") as HTMLButtonElement,
  captureResult: document.getElementById("capture-result") as HTMLElement,
  downloadBlock: document.getElementById("download-block") as HTMLElement,
  downloadTarget: document.getElementById("download-target") as HTMLElement,
  captureDownload: document.getElementById("capture-download") as HTMLButtonElement,
  downloadFeedback: document.getElementById("download-feedback") as HTMLElement,
  pairPanel: document.getElementById("pair-panel") as HTMLElement,
  pairAuto: document.getElementById("pair-auto") as HTMLButtonElement | null,
  pairForm: document.getElementById("pair-form") as HTMLFormElement,
  pairCode: document.getElementById("pair-code") as HTMLInputElement,
  pairSubmit: document.getElementById("pair-submit") as HTMLButtonElement,
  pairFeedback: document.getElementById("pair-feedback") as HTMLElement,
  revoke: document.getElementById("revoke") as HTMLButtonElement,
  openTrainer: document.getElementById("open-trainer") as HTMLButtonElement,
  panelActionToggle: document.getElementById("panel-action-toggle") as HTMLInputElement | null,
  queuePanel: document.getElementById("queue-panel") as HTMLElement | null,
  queueSummary: document.getElementById("queue-summary") as HTMLElement | null,
  queueDeliver: document.getElementById("queue-deliver") as HTMLButtonElement | null,
  queueClear: document.getElementById("queue-clear") as HTMLButtonElement | null,
  queueFeedback: document.getElementById("queue-feedback") as HTMLElement | null,
  updateBanner: document.getElementById("update-banner") as HTMLElement | null,
  updateSummary: document.getElementById("update-summary") as HTMLElement | null,
  reloadExtension: document.getElementById("reload-extension") as HTMLButtonElement | null,
  notice: document.getElementById("notice") as HTMLElement,
  moreToggle: document.getElementById("more-toggle") as HTMLButtonElement,
  moreOptions: document.getElementById("more-options") as HTMLElement,
  close: document.getElementById("popup-close") as HTMLButtonElement | null,
};

export const copy = getTC().copyFor(getTC().browserLocale());

export const popupState = {
  currentTab: { id: undefined as number | undefined, url: "", title: "", kind: "web" },
  pendingQueueClearConfirm: false,
  pendingQueueClearTimer: null as number | null,
  pendingRevokeConfirm: false,
  pendingRevokeTimer: null as number | null,
};

export function disarmQueueClearConfirm(): void {
  popupState.pendingQueueClearConfirm = false;
  if (popupState.pendingQueueClearTimer !== null) {
    window.clearTimeout(popupState.pendingQueueClearTimer);
    popupState.pendingQueueClearTimer = null;
  }
  if (elements.queueClear) {
    elements.queueClear.classList.remove("pill--danger");
    elements.queueClear.setAttribute("aria-pressed", "false");
  }
}

export function disarmRevokeConfirm(): void {
  popupState.pendingRevokeConfirm = false;
  if (popupState.pendingRevokeTimer !== null) {
    window.clearTimeout(popupState.pendingRevokeTimer);
    popupState.pendingRevokeTimer = null;
  }
  if (elements.revoke) {
    elements.revoke.classList.remove("iconbtn--danger");
    elements.revoke.setAttribute("aria-pressed", "false");
  }
}

export function t(key: string, values?: Record<string, unknown>): string {
  return getTC().formatCopy(copy[key] || "", values);
}

export function applyCopy(): void {
  const tc = getTC();
  document.documentElement.lang = tc.resolveLanguageTag(tc.browserLocale());
  document.title = t("appTitle");
  for (const node of document.querySelectorAll("[data-copy]")) {
    node.textContent = t(node.getAttribute("data-copy") || "");
  }
  for (const node of document.querySelectorAll("[data-copy-placeholder]")) {
    node.setAttribute("placeholder", t(node.getAttribute("data-copy-placeholder") || ""));
  }
  for (const node of document.querySelectorAll("[data-copy-title]")) {
    node.setAttribute("title", t(node.getAttribute("data-copy-title") || ""));
  }
  for (const node of document.querySelectorAll("[data-copy-label]")) {
    const label = t(node.getAttribute("data-copy-label") || "");
    node.setAttribute("aria-label", label);
    node.setAttribute("title", label);
  }
}

export function send(message: Record<string, unknown>): Promise<Record<string, unknown>> {
  return new Promise((resolve) => {
    chrome.runtime!.sendMessage(message, (response) => {
      const error = chrome.runtime!.lastError;
      if (error) {
        resolve({ ok: false, status: "failed", message: String(error.message || "") });
        return;
      }
      resolve(response || {});
    });
  });
}

export function setFeedback(node: HTMLElement, message: string, tone: "" | "error" | "warn" | "success"): void {
  node.hidden = false;
  node.textContent = message || "";
  node.classList.remove("feedback--error", "feedback--warn", "feedback--success");
  if (tone === "error") node.classList.add("feedback--error");
  else if (tone === "warn") node.classList.add("feedback--warn");
  else if (tone === "success") node.classList.add("feedback--success");
}

export function renderState(state?: PopupState | null): void {
  const tc = getTC();
  const paired = Boolean(state && state.paired);
  elements.capturePanel.hidden = false;
  elements.revoke.hidden = !paired;
  if (!paired) disarmRevokeConfirm();
  if (elements.panelActionToggle) {
    elements.panelActionToggle.checked = Boolean(state && state.openPanelOnActionClick);
  }
  const needsPairing = Boolean(state && state.needsPairing);
  elements.pairPanel.hidden = !needsPairing;
  elements.pairForm.hidden = !needsPairing;
  const target = String((state && state.downloadTarget) || "");
  elements.downloadTarget.textContent = target;
  elements.captureDownload.title = target ? `${t("downloadAction")} · ${target}` : t("downloadAction");

  const pinned = Boolean(state && state.pinnedWorkspaceId);
  const connected = Boolean(state && state.connected);
  const offline = Boolean(state && state.offline && !needsPairing);
  const project = String((state && (pinned ? state.pinnedWorkspaceName : state.workspaceName)) || "").trim();
  const statusText = offline
    ? pinned && project
      ? `${t("captureDestinationLocked", { name: project })} · ${t("statusOffline")}`
      : t("statusOffline")
    : project
      ? t(pinned ? "captureDestinationLocked" : "captureDestination", { name: project })
      : "";
  elements.destination.hidden = !statusText;
  elements.destination.textContent = statusText;
  elements.destination.setAttribute("data-connection", connected ? "ok" : offline ? "offline" : "idle");

  const queueCount = Number((state && state.queueCount) || 0);
  const unscopedCount = Number((state && state.unscopedCount) || 0);
  if (elements.queuePanel) {
    elements.queuePanel.hidden = queueCount <= 0 || typeof state?.unscopedCount !== "number";
    if (!elements.queuePanel.hidden) {
      if (elements.queueSummary) {
        elements.queueSummary.textContent =
          unscopedCount > 0
            ? t("queueUnscopedSummary", { count: unscopedCount })
            : t("queuePendingSummary", { count: queueCount });
      }
      if (elements.queueDeliver) {
        const canDeliverUnscoped = paired && unscopedCount > 0;
        elements.queueDeliver.hidden = !canDeliverUnscoped;
        if (canDeliverUnscoped) {
          elements.queueDeliver.textContent = project
            ? t("queueDeliverToProject", { name: project })
            : t("queueDeliverCurrent");
        }
      }
    }
  }

  if (elements.updateBanner) {
    const updateReady = Boolean(state && state.autoUpdatePending);
    elements.updateBanner.hidden = !updateReady;
    if (updateReady && elements.updateSummary) {
      const nextVersion = String(state?.autoUpdateVersion || state?.sidecarVersion || "").trim();
      elements.updateSummary.textContent = t("updateReadySummary", {
        version: nextVersion ? `v${nextVersion}` : "",
      });
    }
    if (elements.reloadExtension) elements.reloadExtension.disabled = !updateReady;
  }

  const versionNotice =
    state && state.versionMismatch
      ? tc.formatVersionMismatchNotice(
          {
            compatible: false,
            state: state.versionStatus || (state.sidecarVersion ? "mismatch" : "unversioned"),
            sidecarVersion: state.sidecarVersion || "",
            expectedVersion: state.extensionVersion || tc.extensionVersion(),
          },
          copy,
        )
      : "";
  const noticeText = String((state && state.notice) || versionNotice || "").trim();
  if (noticeText) {
    elements.notice.hidden = false;
    elements.notice.textContent = noticeText;
  } else {
    elements.notice.hidden = true;
    elements.notice.textContent = "";
  }
}

export async function renderTabLine(): Promise<void> {
  const tc = getTC();
  let tab: ChromeTab | null = null;
  try {
    const tabs = await chrome.tabs!.query({ active: true, currentWindow: true });
    tab = tabs && tabs.length ? tabs[0] : null;
  } catch {
    tab = null;
  }
  const url = tab && tab.url ? String(tab.url) : "";
  const title = (tab && tab.title) || url;
  const http = tc.httpUrlOnly(url);
  popupState.currentTab = {
    id: tab?.id,
    url,
    title,
    kind: http ? tc.detectKind(url) : "web",
  };
  elements.pageLine.textContent = http ? title : t("captureNoUrl");
  elements.pageLine.hidden = Boolean(http);
  elements.capturePage.title = elements.pageLine.textContent;
  elements.capturePage.disabled = !http;

  const downloadable = http && tc.supportsDownload(popupState.currentTab.kind);
  elements.downloadBlock.hidden = !downloadable;
  elements.captureDownload.disabled = !downloadable;
}

export function setMoreOpen(open: boolean): void {
  elements.moreOptions.hidden = !open;
  elements.moreToggle.setAttribute("aria-expanded", String(open));
  if (!open && popupState.pendingRevokeConfirm) {
    disarmRevokeConfirm();
    if (elements.captureResult.textContent === t("pairRevokeHint")) {
      setFeedback(elements.captureResult, "", "");
    }
  }
}
