import { ensureAutoPair } from "./autoPair";
import {
  applyPendingExtensionUpdate,
  handleStagedExtensionSignal,
  recordRuntimePanelActivity,
} from "./autoSync";
import { runCapture } from "./captureRunner";
import { setPanelBehaviorOnActionClick, takePendingQuestion } from "./coachDraftsAndPanel";
import { isOwnExtensionDocumentTabSender } from "./menusAndSecurity";
import { dict, openDeepLink, updateBadge, withQueueLock } from "./notificationsAndBadge";
import { extractTabSelectionOnDemand } from "./pageExtraction";
import {
  listProjects,
  loadPinnedWorkspaceId,
  loadPinnedWorkspaceName,
  resetAutoPairCache,
  resolveEffectiveBrowserHome,
  savePinnedWorkspaceId,
} from "./pairingHelpers";
import {
  activeTab,
  buildState,
  captureActiveTab,
  getCaptureDeps,
  pairWithCode,
  refreshState,
  revokePairing,
} from "./pairingState";
import { flushQueue } from "./queueFlush";
import { rememberSidePanelTab } from "./relayAndCommands";
import { bgState, getTC } from "./state";

export type BackgroundMessageHandler = (
  message: Record<string, unknown>,
  sender: ChromeMessageSender,
) => Promise<unknown> | unknown;

export const MESSAGE_HANDLERS: Record<string, BackgroundMessageHandler> = {
  "trainer:state": async () => buildState(),
  "trainer:browser-home": async () => {
    const home = await resolveEffectiveBrowserHome();
    return home ? { workspaceId: home.workspaceId, workspaceName: home.workspaceName, baseUrl: home.baseUrl } : {};
  },
  "trainer:auto-pair": async (message) => {
    const tc = getTC();
    const forceRePair = Boolean(message && message.forceRePair);
    const staleCredential = typeof message?.staleCredential === "string" ? message.staleCredential.trim() : "";
    await chrome.storage!.local.set({ [tc.STORAGE_KEYS.autoPairDisabled]: false });
    bgState.lastAutoPairAt = 0;
    bgState.lastAutoPairResult = null;
    const result = await ensureAutoPair({ force: true, forceRePair, staleCredential });
    return {
      ok: result.ok,
      needsPairing: result.needsPairing === true,
      message: result.message || "",
      state: await buildState(),
    };
  },
  "trainer:pair-with-code": async (message) => {
    const result = await pairWithCode(message && message.code);
    return {
      ok: result.ok,
      reason: "reason" in result ? result.reason || "" : "",
      message: "message" in result ? result.message || "" : "",
      state: await buildState({ skipAutoPair: result.ok }),
    };
  },
  "trainer:refresh": async () => ({ ok: true, state: await refreshState() }),
  "trainer:reload-extension": async () => applyPendingExtensionUpdate(),
  "trainer:apply-update": async () => applyPendingExtensionUpdate(),
  "trainer:staged-update-hint": async (message) => handleStagedExtensionSignal(message),
  "trainer:panel-activity": async (message, sender) => recordRuntimePanelActivity(message, sender),
  "trainer:deliver-unscoped": async () => {
    const result = await flushQueue({ notify: false, allowUnscopedBind: true }, getCaptureDeps());
    return { ...result, state: await buildState() };
  },
  "trainer:flush-queue": async (message) => {
    const result = await flushQueue(
      { notify: false, allowUnscopedBind: Boolean(message && message.allowUnscopedBind) },
      getCaptureDeps(),
    );
    return { ...result, state: await buildState() };
  },
  "trainer:clear-queue": async (message) => {
    const tc = getTC();
    const scope = message && message.scope === "unscoped" ? "unscoped" : "all";
    const cleared = await withQueueLock(async () => {
      const [queue, drafts] = await Promise.all([tc.loadQueue(), tc.loadDraftQueue()]);
      const nextQueue = scope === "unscoped" ? queue.filter((entry) => Boolean(entry.workspaceId)) : tc.clearQueue();
      const nextDrafts = scope === "unscoped" ? drafts.filter((entry) => Boolean(entry.workspaceId)) : [];
      const removed = queue.length - nextQueue.length + (drafts.length - nextDrafts.length);
      await tc.saveQueue(nextQueue);
      await tc.saveDraftQueue(nextDrafts);
      return removed;
    });
    await tc.clearNotice();
    await updateBadge();
    return { ok: true, cleared, message: dict().queueCleared, state: await buildState() };
  },
  "trainer:projects": async () => {
    const tc = getTC();
    const { existing, projects } = await listProjects();
    const connection = await tc.loadConnection();
    return {
      ok: true,
      projects,
      pinnedWorkspaceId: await loadPinnedWorkspaceId(),
      pinnedWorkspaceName: await loadPinnedWorkspaceName(),
      activeWorkspaceId: existing.credential && existing.baseUrl ? existing.workspaceId : "",
      workspaceName: (await tc.loadWorkspaceName()) || "",
      connected: Boolean(existing.credential && existing.baseUrl && connection === "ok"),
      paired: Boolean(existing.credential && existing.baseUrl),
    };
  },
  "trainer:pin-project": async (message) => {
    const tc = getTC();
    if (await resolveEffectiveBrowserHome()) return { ok: false };
    const workspaceId = String((message && message.workspaceId) || "").trim();
    const existing = await tc.loadAuth();
    if (workspaceId && existing.workspaceId !== workspaceId) {
      await tc.clearAuth();
      resetAutoPairCache();
    }
    await savePinnedWorkspaceId(
      workspaceId,
      String((message && message.workspaceName) || "") ||
        (existing.workspaceId === workspaceId ? await tc.loadWorkspaceName() : ""),
    );
    const result = workspaceId ? await ensureAutoPair({ force: true }) : { ok: true };
    return {
      ok: true,
      pairedToPinned: Boolean(
        workspaceId && result.ok && "auth" in result && result.auth && result.auth.workspaceId === workspaceId,
      ),
      needsPairing: "needsPairing" in result && result.needsPairing === true,
      state: await buildState(),
    };
  },
  "trainer:follow-focus": async () => {
    const tc = getTC();
    if (await resolveEffectiveBrowserHome()) return { ok: true, changed: false };
    if (await loadPinnedWorkspaceId()) return { ok: true, changed: false, pinned: true };
    const before = await tc.loadAuth();
    const result = await ensureAutoPair({ force: true });
    const after = await tc.loadAuth();
    return {
      ok: result.ok,
      changed: Boolean(
        (after.workspaceId && after.workspaceId !== before.workspaceId) ||
          (after.baseUrl && after.baseUrl !== before.baseUrl),
      ),
    };
  },
  "trainer:extract-tab-context": async (message) => {
    const tc = getTC();
    const tabId = message?.tabId;
    const url = message?.url;
    const copy = dict();
    const isLocalPdfUrl = (raw: string): boolean => {
      try {
        const parsed = new URL(raw);
        return parsed.protocol === "file:" && parsed.pathname.toLowerCase().endsWith(".pdf");
      } catch {
        return false;
      }
    };
    const isPdfRefUrl = (raw: string): boolean => {
      try {
        const parsed = new URL(raw);
        const p = parsed.pathname.toLowerCase();
        const h = parsed.hostname.toLowerCase();
        return (
          p.endsWith(".pdf") ||
          (h.endsWith("arxiv.org") && p.startsWith("/pdf/")) ||
          (h.endsWith("openreview.net") && (p.startsWith("/pdf") || p.startsWith("/attachment")))
        );
      } catch {
        return false;
      }
    };
    const parseHashPage = (raw: string): number | undefined => {
      try {
        const frag = new URL(raw).hash.replace(/^#/, "");
        const m = /(?:^|&)(?:page|p)=(\d+)(?:&|$)/i.exec(frag) ?? /^(\d+)$/.exec(frag);
        const n = m ? Number.parseInt(m[1], 10) : NaN;
        return Number.isFinite(n) && n >= 1 ? n : undefined;
      } catch {
        return undefined;
      }
    };
    const isLocalPdf = typeof url === "string" && isLocalPdfUrl(url);
    if (
      typeof tabId !== "number" ||
      !Number.isInteger(tabId) ||
      typeof url !== "string" ||
      (!tc.httpUrlOnly(url) && !isLocalPdf)
    ) {
      return { ok: false, status: "failed", message: copy.captureNoUrl };
    }
    const tab = await chrome.tabs!.get(tabId).catch(() => undefined);
    if (!tab?.active || tab.url !== url) {
      return { ok: false, status: "failed", message: copy.askPanelPageChanged };
    }
    if (isLocalPdf || isPdfRefUrl(url)) {
      const page = parseHashPage(url);
      return {
        ok: true,
        status: "ok",
        pageContext: {
          url,
          title: String(tab.title || url),
          kind: "pdf",
          ...(page ? { page } : {}),
          selection: "",
          content: "",
        },
      };
    }
    const context = await extractTabSelectionOnDemand(tabId, url);
    const current = await chrome.tabs!.get(tabId).catch(() => undefined);
    if (!current?.active || current.url !== url) {
      return { ok: false, status: "failed", message: copy.askPanelPageChanged };
    }
    const source = new URL(url);
    if (!source.hash && typeof context?.anchor === "string" && context.anchor) {
      source.hash = encodeURIComponent(context.anchor);
    }
    const isPdfContentType = String(context?.contentType || "").toLowerCase().startsWith("application/pdf");
    const page = isPdfContentType ? parseHashPage(source.href) : undefined;
    return {
      ok: true,
      status: "ok",
      pageContext: {
        url: source.href,
        title: String(current.title || source.href),
        ...(isPdfContentType ? { kind: "pdf", ...(page ? { page } : {}) } : {}),
        selection: typeof context?.selection === "string" ? context.selection : "",
        content: isPdfContentType ? "" : typeof context?.content === "string" ? context.content : "",
      },
    };
  },
  "trainer:live-selection": async (message, sender) => {
    const tc = getTC();
    const senderTab = sender && sender.tab ? sender.tab : null;
    const url = senderTab && typeof senderTab.url === "string" ? senderTab.url.trim() : "";
    if (!senderTab || !Number.isInteger(senderTab.id) || !tc.httpUrlOnly(url)) return { ok: false };
    const payload = {
      type: "trainer:tab-selection-changed",
      tabId: senderTab.id,
      windowId: senderTab.windowId,
      url,
      title: String(senderTab.title || (message && message.title) || ""),
      selection: typeof message.selection === "string" ? message.selection.slice(0, 4000) : "",
      anchor: typeof message.anchor === "string" ? message.anchor.slice(0, 200) : "",
    };
    try {
      const maybePromise = chrome.runtime!.sendMessage(payload);
      if (maybePromise && typeof maybePromise.catch === "function") void maybePromise.catch(() => {});
    } catch {
      /* no open sidepanel listener yet */
    }
    return { ok: true };
  },
  "trainer:open-ask-panel": async (message, sender) => {
    const tc = getTC();
    if (!chrome.sidePanel || typeof chrome.sidePanel.open !== "function") {
      return { ok: false, message: dict().captureNoUrl };
    }
    const runtimeId =
      typeof chrome !== "undefined" && chrome.runtime && typeof chrome.runtime.id === "string"
        ? chrome.runtime.id
        : "";
    const isContentScriptSender = Boolean(sender && sender.tab && !isOwnExtensionDocumentTabSender(runtimeId, sender));
    const senderTabId = sender && sender.tab && Number.isInteger(sender.tab.id) ? (sender.tab.id as number) : null;
    const requestedTabId = isContentScriptSender
      ? senderTabId
      : typeof message?.tabId === "number" && Number.isInteger(message.tabId)
        ? message.tabId
        : senderTabId;
    const alreadyOpened = !isContentScriptSender && Boolean(message && message.alreadyOpened);
    const explicitUrl = isContentScriptSender
      ? sender?.tab && typeof sender.tab.url === "string"
        ? sender.tab.url.trim()
        : ""
      : typeof message?.url === "string"
        ? message.url.trim()
        : "";
    const explicitTitle = isContentScriptSender
      ? String((sender && sender.tab && sender.tab.title) || "")
      : String((message && message.title) || sender?.tab?.title || "");
    try {
      const open = alreadyOpened
        ? undefined
        : chrome.sidePanel.open(
            requestedTabId !== null
              ? { tabId: requestedTabId }
              : { windowId: chrome.windows?.WINDOW_ID_CURRENT },
          );
      const isLocalPdfUrl = (() => {
        try {
          const parsed = new URL(explicitUrl);
          return parsed.protocol === "file:" && parsed.pathname.toLowerCase().endsWith(".pdf");
        } catch {
          return false;
        }
      })();
      const canStageUrl = tc.httpUrlOnly(explicitUrl) || isLocalPdfUrl;
      const stage = canStageUrl
        ? chrome.storage!.local.set({
            [tc.pendingQuestionKey(requestedTabId)]: {
              autoIncludePage: true,
              url: explicitUrl,
              title: explicitTitle,
              sourceKind: tc.detectKind(explicitUrl),
              stagedAt: Date.now(),
            },
          })
        : undefined;
      await Promise.all([open, stage]);
    } catch (error) {
      return { ok: false, message: String((error as Error)?.message || error) };
    }
    const tab =
      requestedTabId !== null ? { id: requestedTabId, windowId: sender?.tab?.windowId } : await activeTab();
    if (tab && typeof tab.id === "number" && Number.isInteger(tab.id)) {
      await rememberSidePanelTab(tab.id, tab.windowId);
    }
    return { ok: true };
  },
  "trainer:set-panel-behavior": async (message) =>
    setPanelBehaviorOnActionClick(Boolean(message && message.openPanelOnActionClick)),
  "trainer:capture-tab": async (message) =>
    captureActiveTab({
      download: message && message.download === true,
      targetDir: message && message.targetDir ? String(message.targetDir) : "",
    }),
  "trainer:capture": async (message) => {
    const tc = getTC();
    const url = String(message.url || "");
    const kind = String(message.kind || "") || tc.detectKind(url);
    const download = message.download === true && tc.supportsDownload(kind);
    return runCapture(
      {
        url,
        kind,
        title: String(message.title || ""),
        captureMode:
          message.captureMode === "link" || message.captureMode === "selection"
            ? message.captureMode
            : undefined,
        selection: typeof message.selection === "string" ? message.selection : undefined,
        bindFocusId: typeof message.bindFocusId === "string" ? message.bindFocusId : undefined,
        bindPlanId: typeof message.bindPlanId === "string" ? message.bindPlanId : undefined,
        bindPlanRevision:
          typeof message.bindPlanRevision === "number" ? message.bindPlanRevision : undefined,
        download,
        targetDir: download ? String(message.targetDir || "") : "",
      },
      undefined,
      getCaptureDeps(),
    );
  },
  "trainer:revoke": async () => revokePairing(),
  "trainer:take-pending-question": async (message) => {
    const question = await takePendingQuestion(
      typeof message?.tabId === "number" ? message.tabId : undefined,
    );
    return { ok: true, question };
  },
  "trainer:open": async (message) => ({ ok: await openDeepLink(String(message?.url || "")) }),
  "trainer:pdf-capture": async (message, sender) => {
    const tc = getTC();
    const runtimeId =
      typeof chrome !== "undefined" && chrome.runtime && typeof chrome.runtime.id === "string"
        ? chrome.runtime.id
        : "";
    const isContentScriptSender = Boolean(sender && sender.tab && !isOwnExtensionDocumentTabSender(runtimeId, sender));
    const targetUrl = isContentScriptSender
      ? sender?.tab && typeof sender.tab.url === "string"
        ? sender.tab.url.trim()
        : ""
      : typeof message?.url === "string"
        ? message.url.trim()
        : "";
    if (!tc.httpUrlOnly(targetUrl)) return { ok: false, status: "failed", message: dict().captureNoUrl };
    return runCapture(
      {
        url: targetUrl,
        kind: "pdf",
        title: isContentScriptSender
          ? String((sender && sender.tab && sender.tab.title) || "")
          : String((message && message.title) || ""),
      },
      { notify: false },
      getCaptureDeps(),
    );
  },
};
