import { asRecord } from "../../../../../shared/src/snapshotMapper";
import { nonEmptyString, resolveCurrentLanguage } from "../chromeSidePanelHelpers";
import {
  classifyBrowserPageUrl,
  isDisplayableBrowserPageUrl,
  isReadableWebPageUrl,
  lookupInlinePdfBlobMeta,
} from "../sidePanelPagePolicy";
import type { BrowserTabLiveSummary } from "../sidecarSnapshotMapper";
import type { ComposerLanguage } from "../types";
import { getChromeApi, settleChromeAsync } from "./chromeStorage";
import type { SidePanelCoreServices, SidePanelMutableState } from "./types";

interface ChromePermissionsApi {
  contains?: (details: { origins: string[] }, callback?: (result: boolean) => void) => Promise<boolean> | void;
  request?: (details: { origins: string[] }, callback?: (granted: boolean) => void) => Promise<boolean> | void;
}

const SCREENSHOT_PERMISSION_COPY: Record<ComposerLanguage, { prompt: string; denied: string; fileAccess: string }> = {
  "zh-CN": {
    prompt: "请点击一次“截图”按钮以授权访问 {origin} 并截取当前页面。",
    denied: "未获得 {origin} 的截图权限。请再次点击“截图”并允许访问。",
    fileAccess: "无法截取本地 PDF。请在 chrome://extensions 中开启 Trainer 的“允许访问文件网址”，或先将 PDF 导入资料库。",
  },
  "en-US": {
    prompt: "Click Screenshot once to allow access to {origin} and capture this page.",
    denied: "Screenshot access for {origin} was not granted. Click Screenshot again to allow it.",
    fileAccess: "Cannot capture a local PDF yet. Enable 'Allow access to file URLs' for Trainer in chrome://extensions, or import the PDF into Library.",
  },
  "es-ES": {
    prompt: "Pulsa Captura una vez para permitir acceso a {origin} y capturar esta página.",
    denied: "No se concedió acceso de captura para {origin}. Pulsa Captura de nuevo para permitirlo.",
    fileAccess: "No se puede capturar un PDF local aún. Activa 'Permitir acceso a URL de archivo' para Trainer en chrome://extensions o impórtalo en la biblioteca.",
  },
  "fr-FR": {
    prompt: "Cliquez une fois sur Capture pour autoriser l'accès à {origin} et capturer cette page.",
    denied: "L'accès capture pour {origin} a été refusé. Cliquez à nouveau sur Capture pour l'autoriser.",
    fileAccess: "Impossible de capturer un PDF local. Activez « Autoriser l'accès aux URL de fichier » pour Trainer dans chrome://extensions, ou importez-le dans la bibliothèque.",
  },
  "de-DE": {
    prompt: "Klicke einmal auf Screenshot, um den Zugriff auf {origin} zu erlauben und diese Seite aufzunehmen.",
    denied: "Screenshot-Zugriff für {origin} wurde nicht erteilt. Klicke erneut auf Screenshot, um ihn zu erlauben.",
    fileAccess: "Lokale PDFs können noch nicht erfasst werden. Aktiviere in chrome://extensions 'Zugriff auf Datei-URLs zulassen' für Trainer oder importiere das PDF.",
  },
  "ja-JP": {
    prompt: "「スクリーンショット」を一度クリックして {origin} へのアクセスを許可し、このページを撮影してください。",
    denied: "{origin} へのスクリーンショット権限が許可されませんでした。もう一度クリックして許可してください。",
    fileAccess: "ローカル PDF を撮影できません。chrome://extensions で Trainer の「ファイルの URL へのアクセスを許可する」を有効にするか、ライブラリに取り込んでください。",
  },
  "ko-KR": {
    prompt: "스크린샷 버튼을 한 번 클릭해 {origin} 접근을 허용하고 현재 페이지를 캡처하세요.",
    denied: "{origin}의 스크린샷 권한이 허용되지 않았습니다. 다시 클릭해 허용하세요.",
    fileAccess: "로컬 PDF를 캡처할 수 없습니다. chrome://extensions에서 Trainer의 '파일 URL에 대한 액세스 허용'을 켜거나 라이브러리에 가져오세요.",
  },
  "pt-BR": {
    prompt: "Clique em Captura uma vez para permitir acesso a {origin} e capturar esta página.",
    denied: "O acesso de captura para {origin} não foi concedido. Clique novamente para permitir.",
    fileAccess: "Não é possível capturar um PDF local ainda. Ative 'Permitir acesso a URLs de arquivo' para o Trainer em chrome://extensions ou importe o PDF para a biblioteca.",
  },
};

export function extractOptionalOriginPattern(rawUrl: string | undefined): string | undefined {
  const trimmed = nonEmptyString(rawUrl);
  if (!trimmed) return undefined;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return undefined;
    if (parsed.protocol === "http:" && (parsed.hostname === "127.0.0.1" || parsed.hostname === "localhost")) {
      return undefined;
    }
    return `${parsed.protocol}//${parsed.hostname}/*`;
  } catch {
    return undefined;
  }
}

function getPermissionsApi(): ChromePermissionsApi | undefined {
  const chromeObj = getChromeApi() as unknown as { permissions?: ChromePermissionsApi } | undefined;
  return chromeObj?.permissions;
}

function requestOriginPermission(api: ChromePermissionsApi, origins: string[]): Promise<boolean> {
  if (typeof api.request !== "function") return Promise.resolve(false);
  return settleChromeAsync(
    (finish) => api.request!({ origins }, finish),
    () => false,
    (value) => value === true,
  );
}

function focusScreenshotButton(): void {
  if (typeof document === "undefined" || typeof document.querySelector !== "function") return;
  const btn = document.querySelector('[data-testid="composer-capture-screenshot-btn"], .composer-plus-control__trigger') as HTMLElement | null;
  btn?.focus?.();
}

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
  captureVisibleScreenshot: (options?: { userGesture?: boolean }) => Promise<void>;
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
      const inlineMeta = classifyBrowserPageUrl(tab.url).kind === "inline-pdf" ? lookupInlinePdfBlobMeta(tab.url) : undefined;
      state.activeTabMeta = {
        id: typeof tab.id === "number" ? tab.id : undefined,
        windowId: typeof tab.windowId === "number" ? tab.windowId : undefined,
        url: tab.url,
        title: inlineMeta?.title || (typeof tab.title === "string" && tab.title ? tab.title : tab.url),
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
    const fallbackPage =
      pageClass.kind === "http-pdf" || pageClass.kind === "local-pdf" || pageClass.kind === "inline-pdf"
        ? parseUrlPageFragment(tab.url)
        : undefined;
    if (!pageClass.domReadable) {
      const inlineMeta = pageClass.kind === "inline-pdf" ? lookupInlinePdfBlobMeta(tab.url) : undefined;
      return {
        url: inlineMeta?.source && isReadableWebPageUrl(inlineMeta.source) ? inlineMeta.source : tab.url,
        title: inlineMeta?.title || tab.title,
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

  const captureVisibleScreenshot = async (options?: { userGesture?: boolean }): Promise<void> => {
    const permCopy =
      SCREENSHOT_PERMISSION_COPY[resolveCurrentLanguage(state.persistedState)] ?? SCREENSHOT_PERMISSION_COPY["en-US"];
    const permissions = getPermissionsApi();
    // Call chrome.permissions.request synchronously before ANY await so Chromium's
    // transient user activation is never expired by an IPC round-trip.
    const syncUrl = state.activeTabMeta?.url;
    const syncOrigin = extractOptionalOriginPattern(syncUrl);
    let attemptedPermissionRequest = false;
    let pendingGrant: Promise<boolean> | undefined;
    if (options?.userGesture && permissions?.request) {
      const originsToRequest = syncOrigin
        ? [syncOrigin]
        : !syncUrl
          ? ["https://*/*", "http://*/*"]
          : undefined;
      if (originsToRequest) {
        attemptedPermissionRequest = true;
        pendingGrant = requestOriginPermission(permissions, originsToRequest);
      }
    }
    try {
      if (pendingGrant) {
        const granted = await pendingGrant;
        if (!granted) {
          focusScreenshotButton();
          services.emitOperationStatus("error", permCopy.denied.replace("{origin}", syncOrigin ?? "https://*/*"));
          return;
        }
      }
      const sendCapture = () =>
        services.sendToRuntime({
          type: "trainer:capture-visible-screenshot",
        }) as Promise<
          { ok?: boolean; dataUrl?: string; title?: string; url?: string; message?: string; reason?: string; originPattern?: string } | undefined
        >;
      let reply = await sendCapture();
      if (
        reply?.ok !== true &&
        reply?.reason === "origin_permission_required" &&
        options?.userGesture &&
        !attemptedPermissionRequest &&
        permissions?.request
      ) {
        const neededOrigin = nonEmptyString(reply.originPattern) ?? syncOrigin;
        if (neededOrigin) {
          attemptedPermissionRequest = true;
          const granted = await requestOriginPermission(permissions, [neededOrigin]);
          if (!granted) {
            focusScreenshotButton();
            services.emitOperationStatus("error", permCopy.denied.replace("{origin}", neededOrigin));
            return;
          }
          reply = await sendCapture();
        }
      }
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
      if (reply?.reason === "file_access_required") {
        services.emitOperationStatus("error", permCopy.fileAccess);
        return;
      }
      if (reply?.reason === "origin_permission_required") {
        const neededOrigin = nonEmptyString(reply.originPattern) ?? syncOrigin ?? "this site";
        focusScreenshotButton();
        services.emitOperationStatus("info", permCopy.prompt.replace("{origin}", neededOrigin));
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
