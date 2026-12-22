import { asRecord } from "../../../../../shared/src/snapshotMapper";
import { nonEmptyString } from "../chromeSidePanelHelpers";
import { classifyBrowserPageUrl, isDisplayableBrowserPageUrl, isReadableWebPageUrl } from "../sidePanelPagePolicy";
import type { BrowserTabLiveSummary } from "../sidecarSnapshotMapper";
import { getChromeApi } from "./chromeStorage";
import type { SidePanelCoreServices, SidePanelMutableState } from "./types";

function parseUrlPageFragment(rawUrl: string): number | undefined {
  try {
    const frag = new URL(rawUrl).hash.replace(/^#/, "");
    const match = /(?:^|&)(?:page|p)=(\d+)(?:&|$)/i.exec(frag) ?? /^(\d+)$/.exec(frag);
    const parsed = match ? Number.parseInt(match[1], 10) : NaN;
    return Number.isFinite(parsed) && parsed >= 1 ? parsed : undefined;
  } catch {
    return undefined;
  }
}

export type ExtractedBrowserTabSummary = BrowserTabLiveSummary & {
  kind?: "pdf";
  page?: number;
};

export interface SidePanelPageContextManager {
  effectiveSelection: () => { selection: string; url?: string; title?: string; anchor?: string } | null;
  readPassiveActiveTab: () => Promise<{ id?: number; windowId?: number; url: string; title: string } | null>;
  extractTabContextOnDemand: () => Promise<ExtractedBrowserTabSummary | undefined>;
  emitPageContext: (extra?: { includePage?: boolean }) => void;
  urlWithoutHash: (raw: string | undefined | null) => string;
  takeStagedSelection: () => Promise<{ autoIncludePage: boolean; autoCaptureScreenshot?: boolean; url?: string }>;
  captureVisibleScreenshot: () => Promise<void>;
}

export function createSidePanelPageContextManager(
  state: SidePanelMutableState,
  services: SidePanelCoreServices,
): SidePanelPageContextManager {
  const effectiveSelection = () => state.stagedSelection ?? state.liveSelection;

  const readPassiveActiveTab = async (): Promise<{ id?: number; windowId?: number; url: string; title: string } | null> => {
    try {
      const tab = services.platform?.queryActiveTab
        ? await services.platform.queryActiveTab()
        : (await getChromeApi()?.tabs?.query?.({ active: true, currentWindow: true }))?.[0];
      if (!tab || !isDisplayableBrowserPageUrl(tab.url)) {
        state.activeTabMeta = null;
        return null;
      }
      state.activeTabMeta = {
        id: typeof tab.id === "number" ? tab.id : undefined,
        windowId: typeof tab.windowId === "number" ? tab.windowId : undefined,
        url: tab.url,
        title: typeof tab.title === "string" ? tab.title : tab.url,
      };
      return state.activeTabMeta;
    } catch {
      state.activeTabMeta = null;
      return null;
    }
  };

  const extractTabContextOnDemand = async (): Promise<ExtractedBrowserTabSummary | undefined> => {
    const tab = await readPassiveActiveTab();
    if (!tab) return undefined;
    const pageClass = classifyBrowserPageUrl(tab.url);
    if (!pageClass.readable) return undefined;
    const fallbackPage = pageClass.kind === "http-pdf" || pageClass.kind === "local-pdf" ? parseUrlPageFragment(tab.url) : undefined;
    if (!pageClass.domReadable) {
      return {
        url: tab.url,
        title: tab.title,
        kind: "pdf",
        ...(fallbackPage ? { page: fallbackPage } : {}),
      };
    }
    if (typeof tab.id !== "number") return { url: tab.url, title: tab.title };
    const extracted = await services.sendToRuntime({
      type: "trainer:extract-tab-context",
      tabId: tab.id,
      url: tab.url,
    });
    const pageContext = asRecord(extracted.pageContext);
    const selection = nonEmptyString(pageContext?.selection);
    const content = nonEmptyString(pageContext?.content);
    const anchor = nonEmptyString(pageContext?.anchor);
    const kind = pageContext?.kind === "pdf" ? "pdf" : undefined;
    const rawPage = typeof pageContext?.page === "number" && pageContext.page >= 1 ? Math.floor(pageContext.page) : undefined;
    return {
      url:
        typeof pageContext?.url === "string" && isReadableWebPageUrl(pageContext.url)
          ? pageContext.url
          : tab.url,
      title: nonEmptyString(pageContext?.title) ?? tab.title,
      ...(kind ? { kind } : {}),
      ...(rawPage ? { page: rawPage } : {}),
      ...(selection ? { selection } : {}),
      ...(content ? { content } : {}),
      ...(anchor ? { anchor } : {}),
    };
  };

  const emitPageContext = (extra?: { includePage?: boolean }): void => {
    const activeSel = effectiveSelection();
    services.emitHostMessage({
      type: "ui/pageContext",
      payload: {
        ...(activeSel ? { selection: activeSel.selection } : {}),
        ...(typeof extra?.includePage === "boolean" ? { includePage: extra.includePage } : {}),
        title: state.activeTabMeta?.title ?? "",
        url: state.activeTabMeta?.url ?? "",
      },
    });
  };

  const urlWithoutHash = (raw: string | undefined | null): string => {
    const trimmed = typeof raw === "string" ? raw.trim() : "";
    if (!trimmed) return "";
    const hashIdx = trimmed.indexOf("#");
    return hashIdx >= 0 ? trimmed.slice(0, hashIdx) : trimmed;
  };

  const takeStagedSelection = async (): Promise<{ autoIncludePage: boolean; autoCaptureScreenshot?: boolean; url?: string }> => {
    try {
      // The staged question belongs to this panel's tab: another window's
      // question must not land here.
      const taken = (await services.sendToRuntime({
        type: "trainer:take-pending-question",
        tabId: state.activeTabMeta?.id,
      })) as
        | { question?: { selection?: unknown; url?: unknown; title?: unknown; autoIncludePage?: unknown; autoCaptureScreenshot?: unknown } }
        | undefined;
      const questionObj = taken?.question && typeof taken.question === "object" ? taken.question : undefined;
      const selection = nonEmptyString(questionObj?.selection);
      const questionUrl = nonEmptyString(questionObj?.url);
      if (selection) {
        state.stagedSelection = {
          selection,
          ...(questionUrl ? { url: questionUrl } : {}),
          ...(typeof questionObj?.title === "string" ? { title: questionObj.title } : {}),
        };
      }
      return {
        autoIncludePage: Boolean(questionObj && questionObj.autoIncludePage === true && !selection),
        ...(questionObj?.autoCaptureScreenshot === true ? { autoCaptureScreenshot: true } : {}),
        ...(questionUrl ? { url: questionUrl } : {}),
      };
    } catch {
      // Without a runtime the panel reads the page on demand.
      return { autoIncludePage: false };
    }
  };

  const captureVisibleScreenshot = async (): Promise<void> => {
    try {
      const reply = (await services.sendToRuntime({
        type: "trainer:capture-visible-screenshot",
        ...(state.activeTabMeta?.id !== undefined ? { tabId: state.activeTabMeta.id } : {}),
      })) as { ok?: boolean; dataUrl?: string; title?: string; url?: string; message?: string } | undefined;
      if (reply?.ok && typeof reply.dataUrl === "string" && reply.dataUrl.startsWith("data:image/")) {
        services.emitHostMessage({
          type: "ui/screenshotCaptured",
          payload: {
            dataUrl: reply.dataUrl,
            ...(typeof reply.title === "string" ? { title: reply.title } : {}),
            ...(typeof reply.url === "string" ? { url: reply.url } : {}),
          },
        });
        return;
      }
      services.emitOperationStatus("error", String(reply?.message || "Could not capture the current tab."));
    } catch (error) {
      services.emitOperationStatus("error", String((error as Error)?.message || error || "Could not capture the current tab."));
    }
  };

  return {
    effectiveSelection,
    readPassiveActiveTab,
    extractTabContextOnDemand,
    emitPageContext,
    urlWithoutHash,
    takeStagedSelection,
    captureVisibleScreenshot,
  };
}
