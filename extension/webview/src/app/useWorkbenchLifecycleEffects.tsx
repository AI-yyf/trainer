import {
  useEffect,
  useRef
} from "react";
import {
  recoverableFailureMessage
} from "../lib/operationMessageGovernance";
import { applyWorkbenchTheme } from "../lib/theme";
import type {
  BootstrapData
} from "../lib/types";
import {
  getInjectedBootstrapState,
  postMessage,
  subscribeToHostMessages
} from "../lib/vscode";
import { useCoachAutoScroll } from "./useCoachAutoScroll";
import { useSurfaceScroll } from "./useSurfaceScroll";
import { useWorkbenchState } from "./useWorkbenchState";

// ContextMenu type imported from useMenuState
import {
  type WorkbenchCtxAfterK1
} from "./App";
import {
  requestBootstrapOnce,
  requireBrowserPreviewAdapter,
  syncBootstrapLifecycleOnVisible
} from "./appHelpers";

export function useWorkbenchLifecycleEffects(ctx: WorkbenchCtxAfterK1) {
  const {
    data,
    layout,
    hasReceivedHostState,
    setComposerDraft,
    operationMessage,
    setOperationMessage,
    optimisticTurns,
    previewSessionId,
    setPreviewSessionId,
    streaming,
    openMenu,
    setOpenMenu,
    setSelectedCommandIndex,
    setDismissedComposerDeck,
    isBrowserPreview,
    activeView,
    composerSessionKey,
    hostMessageSequenceRef,
    composerModelSearchRef,
    viewContentRef,
    applyHostMessageRef,
    coachAutoScrollPinnedRef,
    injectedPreviewBootstrapHydratedRef,
    pendingLivePlanTaskMintRef,
    resolvedTheme,
    applyHostMessage,
    normalizedDraft,
    applyBrowserPreviewLocationOverrides,
    setComposerModelQuery,
  } = ctx;

  useEffect(() => {
    const pending = pendingLivePlanTaskMintRef.current;
    if (!pending || !operationMessage) {
      return;
    }
    if (operationMessage.tone === "info") {
      return;
    }
    pendingLivePlanTaskMintRef.current = undefined;
    if (operationMessage.tone === "success" && pending.scope) {
      const current = useWorkbenchState.getState().layout;
      const text = current.composerDraftScope === pending.scope ? current.composerDraft : current.composerDrafts?.[pending.scope];
      if (text === pending.draft) setComposerDraft("", pending.scope);
      setDismissedComposerDeck(undefined);
    }
  }, [operationMessage, setComposerDraft]);

  useEffect(() => {
    applyWorkbenchTheme(resolvedTheme, layout.themePreference === "system");
  }, [resolvedTheme, layout.themePreference]);

  // The host-message dispatch changes identity whenever layout values or
  // settings action state change. Keep the subscription and the one-shot
  // bootstrap request out of that churn: re-running this effect used to call
  // `requestBootstrapOnce` again after the bootstrap guard re-armed, which
  // re-posted `request/bootstrap` and produced a continuous
  // POST /memory/settings + GET /memory/summary loop against the sidecar.
  useEffect(() => {
    applyHostMessageRef.current = applyHostMessage;
  }, [applyHostMessage]);

  useEffect(() => {
    const unsubscribe = subscribeToHostMessages((message) => {
      applyHostMessageRef.current(message);
    });
    requestBootstrapOnce();
    return unsubscribe;
  }, []);

  useEffect(() => {
    if (isBrowserPreview || hasReceivedHostState) {
      return;
    }

    const timer = window.setTimeout(() => {
      requestBootstrapOnce(true);
    }, 1800);

    return () => {
      window.clearTimeout(timer);
    };
  }, [hasReceivedHostState, isBrowserPreview]);

  useEffect(() => {
    if (isBrowserPreview) {
      return;
    }

    const handleVisibility = () => {
      if (document.visibilityState !== "visible") {
        return;
      }
      // With host state already in the store, refocusing is free: the host
      // pushes incremental patches and the runtime is never re-initialized.
      if (!hasReceivedHostState) {
        syncBootstrapLifecycleOnVisible(hasReceivedHostState);
      }
    };

    window.addEventListener("focus", handleVisibility);
    document.addEventListener("visibilitychange", handleVisibility);
    return () => {
      window.removeEventListener("focus", handleVisibility);
      document.removeEventListener("visibilitychange", handleVisibility);
    };
  }, [hasReceivedHostState, isBrowserPreview]);

  useEffect(() => {
    if (!isBrowserPreview) {
      return;
    }
    applyBrowserPreviewLocationOverrides();
  }, [applyBrowserPreviewLocationOverrides, isBrowserPreview]);

  // Bootstrap the live browser preview at most once per mount. The callbacks
  // below change identity on every layout/settings state change, so they are
  // read through a ref: keying this effect on them refetched the full
  // POST /memory/settings + GET /memory/summary bootstrap on every churn, and
  // `previewSessionId` resolving from undefined to a session id doubled it.
  const browserPreviewBootstrapDepsRef = useRef({
    applyHostMessage,
    applyBrowserPreviewLocationOverrides,
    setOperationMessage,
    composerLanguage: layout.composerLanguage,
    previewSessionId,
  });
  useEffect(() => {
    browserPreviewBootstrapDepsRef.current = {
      applyHostMessage,
      applyBrowserPreviewLocationOverrides,
      setOperationMessage,
      composerLanguage: layout.composerLanguage,
      previewSessionId,
    };
  });
  useEffect(() => {
    if (!isBrowserPreview) {
      return;
    }

    const {
      applyHostMessage: dispatchHostMessage,
      applyBrowserPreviewLocationOverrides: applyLocationOverrides,
      setOperationMessage: reportOperationMessage,
      composerLanguage,
      previewSessionId: bootstrapSessionId,
    } = browserPreviewBootstrapDepsRef.current;

    const injectedPreviewBootstrap = getInjectedBootstrapState<BootstrapData>();
    if (injectedPreviewBootstrap && typeof injectedPreviewBootstrap === "object") {
      if (injectedPreviewBootstrapHydratedRef.current) {
        return;
      }
      injectedPreviewBootstrapHydratedRef.current = true;
      dispatchHostMessage({
        type: "bootstrap",
        payload: structuredClone(injectedPreviewBootstrap),
      });
      applyLocationOverrides();
      return;
    }

    let cancelled = false;
    const requestSequence = hostMessageSequenceRef.current;
    void requireBrowserPreviewAdapter()
      .then((browserPreview) => browserPreview.fetchBrowserPreviewBootstrap(bootstrapSessionId))
      .then(({ sessionId, message }) => {
        if (cancelled) {
          return;
        }
        if (hostMessageSequenceRef.current !== requestSequence) {
          return;
        }
        setPreviewSessionId(sessionId);
        dispatchHostMessage(message);
        applyLocationOverrides();
      })
      .catch(() => {
        if (cancelled) {
          return;
        }
        reportOperationMessage({
          tone: "error",
          message: recoverableFailureMessage("bootstrap", composerLanguage),
        });
      });

    return () => {
      cancelled = true;
    };
  }, [isBrowserPreview]);

  useEffect(() => {
    if (isBrowserPreview) {
      return;
    }

    postMessage({
      type: "ui/liveFollow",
      payload: { enabled: layout.followCurrentFile },
    });
  }, [isBrowserPreview, layout.followCurrentFile]);

  useEffect(() => {
    setOpenMenu(undefined);
  }, [layout.activeView]);

  // Restart the view entrance animation on every view change without
  // remounting the container (remounting would drop child state).
  useEffect(() => {
    const node = viewContentRef.current;
    if (!node) {
      return;
    }
    node.classList.remove("view-content--enter");
    void node.offsetWidth;
    node.classList.add("view-content--enter");
  }, [activeView]);

  useEffect(() => {
    if (openMenu !== "model") {
      setComposerModelQuery("");
      return;
    }

    window.requestAnimationFrame(() => {
      composerModelSearchRef.current?.focus();
    });
  }, [openMenu]);

  useEffect(() => {
    setSelectedCommandIndex(0);
  }, [normalizedDraft]);

  const restoringSavedPosition = useSurfaceScroll(viewContentRef, activeView, composerSessionKey);

  useCoachAutoScroll({
    viewContentRef, activeView, scope: composerSessionKey,
    conversationLength: data.conversation.length,
    lastMessageRole: data.conversation[data.conversation.length - 1]?.role,
    optimisticLength: optimisticTurns.length, isStreaming: streaming.isStreaming,
    coachAutoScrollPinnedRef, restoringSavedPosition,
  });

  return {};
}
