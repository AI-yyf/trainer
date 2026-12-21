import { isComposerLanguage } from "../../../../../shared/src/types";
import { SystemState } from "../../components/common/WorkbenchStateBlocks";
import { isBrowserSidePanelSurface } from "../../lib/hostTransport";
import { appUiCopy } from "../../lib/i18n/appUiCopy";
import type { TextDirection } from "../../lib/i18n/context";
import type { ActiveWorkbenchView, ComposerLanguage } from "../../lib/types";
import { announceReady, inVsCodeWebview, postMessage } from "../../lib/vscode";
import { lazy } from "react";

export const CoachPlanView = lazy(async () => {
  const module = await import("../../components/plan/CoachPlanView");
  return { default: module.CoachPlanView };
});
export const CoachSettingsView = lazy(async () => {
  const module = await import("../../components/settings/CoachSettingsView");
  return { default: module.CoachSettingsView };
});
export const ResourcesWorkbenchView = lazy(async () => {
  const module = await import("../../components/resources/ResourcesWorkbenchView");
  return { default: module.ResourcesWorkbenchView };
});
export const TrainingWorkbenchView = lazy(async () => {
  const module = await import("../../components/training/TrainingWorkbenchView");
  return { default: module.TrainingWorkbenchView };
});

let bootstrapRequestSent = false;

export function resetBootstrapRequestSent(): void {
  bootstrapRequestSent = false;
}

export function inBrowserPreviewEnvironment(): boolean {
  // The browser side panel is a real host: it talks to a live sidecar over the
  // paired credential. Treating it as the preview makes the workbench take
  // fixture paths — no new conversation, no session switch, and a file import
  // that silently captures the current tab instead.
  return (
    typeof window !== "undefined" &&
    (window.__TRAINER_BROWSER_PREVIEW__ === true ||
      (!inVsCodeWebview() && !isBrowserSidePanelSurface()))
  );
}

export function readBrowserPreviewLocationOverrides(): {
  activeView?: ActiveWorkbenchView;
  composerLanguage?: ComposerLanguage;
  direction?: TextDirection;
} {
  if (!inBrowserPreviewEnvironment() || typeof window === "undefined") {
    return {};
  }

  const search = new URLSearchParams(window.location.search);
  const requestedLanguage = search.get("lang");
  const requestedView = search.get("view");
  const requestedDirection = search.get("dir");

  return {
    composerLanguage: isComposerLanguage(requestedLanguage) ? requestedLanguage : undefined,
    direction:
      requestedDirection === "rtl" || requestedDirection === "ltr"
        ? requestedDirection
        : undefined,
    activeView:
      requestedView === "coach" ||
      requestedView === "plan" ||
      requestedView === "resources" ||
      requestedView === "training" ||
      requestedView === "progress" ||
      requestedView === "settings"
        ? requestedView
        : requestedView === "practice"
          ? "training"
          : undefined,
  };
}

export function requestBootstrapOnce(force = false): void {
  if (force) {
    bootstrapRequestSent = false;
  }
  if (bootstrapRequestSent) {
    return;
  }
  bootstrapRequestSent = true;
  announceReady();
  postMessage({ type: "request/bootstrap" });
}

export function syncBootstrapLifecycleOnVisible(hasReceivedHostState: boolean): void {
  bootstrapRequestSent = false;
  if (!hasReceivedHostState) {
    requestBootstrapOnce(true);
  } else {
    announceReady();
  }
}

export function ViewFallback({
  label,
  language,
}: {
  label: string;
  language: ComposerLanguage;
}) {
  return (
    <SystemState kind="loading" title={appUiCopy(language, "正在加载{v}…").replace("{v}", label)} />
  );
}
