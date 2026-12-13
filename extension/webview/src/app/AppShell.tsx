import { createContext, useContext, useEffect, useId, useMemo, useRef, useState, type ReactNode } from "react";
import { formatGlobalShortcut } from "../components/coach/StreamRecoveryActions";
import { ChevronLeftIcon, CloseIcon, HistoryIcon, LearningNavIcon, ResourcesIcon, SettingsIcon } from "../components/icons";
import { firstEnabledInput, useModalFocus } from "../lib/modalFocus";
import type { ActiveWorkbenchView, ComposerLanguage } from "../lib/types";
import { viewLabels } from "../lib/viewLabels";
import { primaryDestinationForRoute } from "../lib/composerDock";

const BACK_TO_CHAT_LABEL: Record<ComposerLanguage, string> = {
  "zh-CN": "返回对话", "en-US": "Back to Chat", "es-ES": "Volver al chat", "fr-FR": "Retour au chat",
  "de-DE": "Zurück zum Chat", "ja-JP": "チャットに戻る", "ko-KR": "채팅으로 돌아가기", "pt-BR": "Voltar ao chat",
};

const LEARNING_LABEL: Record<ComposerLanguage, string> = {
  "zh-CN": "学习", "en-US": "Learning", "es-ES": "Aprendizaje", "fr-FR": "Apprentissage",
  "de-DE": "Lernen", "ja-JP": "学習", "ko-KR": "학습", "pt-BR": "Aprendizado",
};

const HISTORY_LABEL: Record<ComposerLanguage, string> = {
  "zh-CN": "会话历史", "en-US": "History", "es-ES": "Historial", "fr-FR": "Historique",
  "de-DE": "Verlauf", "ja-JP": "履歴", "ko-KR": "기록", "pt-BR": "Histórico",
};

type UtilityOverlayKind = "history" | "learning";

/**
 * The header toggles and the overlay panels are separate components in this
 * module, so the panel ids travel from the shell to the overlay through this
 * context instead of a document-wide constant.
 */
const UtilityOverlayPanelIdsContext = createContext<Record<UtilityOverlayKind, string> | null>(null);

interface AppShellProps {
  language: ComposerLanguage;
  direction: "ltr" | "rtl";
  activeView: ActiveWorkbenchView;
  context?: string;
  /** Replaces the static context label when the context is something to act on. */
  contextControl?: ReactNode;
  historyOpen: boolean;
  onHistory: () => void;
  learningOpen?: boolean;
  onLearning?: () => void;
  onNavigate: (view: ActiveWorkbenchView) => void;
  /**
   * Surface control supplied by the app: on the editor-panel surface this is
   * the "back to sidebar" action; the sidebar surface passes nothing.
   */
  surfaceControl?: ReactNode;
  children: ReactNode;
}

/** Compact 40px single-row header: Chat-first identity/back + single Resources icon & utility icons. */
export function AppShell({
  language,
  direction,
  activeView,
  context,
  contextControl,
  historyOpen,
  onHistory,
  learningOpen,
  onLearning,
  onNavigate,
  surfaceControl,
  children,
}: AppShellProps) {
  const selected = primaryDestinationForRoute(activeView);
  const inSubView = activeView === "resources" || activeView === "settings";
  const trimmedContext = context?.trim();
  const overlayBaseId = useId();
  const overlayPanelIds = useMemo(
    () => ({
      history: `${overlayBaseId}-overlay-history`,
      learning: `${overlayBaseId}-overlay-learning`,
    }),
    [overlayBaseId],
  );

  useEffect(() => {
    if (!inSubView || historyOpen || learningOpen) {
      return;
    }
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented) {
        return;
      }
      const target = event.target as HTMLElement | null;
      if (target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.tagName === "SELECT" || target.isContentEditable)) {
        return;
      }
      event.preventDefault();
      onNavigate("coach");
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [historyOpen, inSubView, learningOpen, onNavigate]);

  return (
    <div className="trainer-shell" lang={language} dir={direction} data-text-direction={direction} data-template="AppShell">
      <header className="app-shell-header">
        <div className="app-shell-header__identity">
          {contextControl ? (
            inSubView ? (
              <>
                <button
                  type="button"
                  className="app-shell-header__utility app-shell-header__back-icon"
                  data-testid="trainer-view-nav-coach"
                  aria-label={viewLabels[language].coach}
                  title={BACK_TO_CHAT_LABEL[language]}
                  onClick={() => onNavigate("coach")}
                >
                  <ChevronLeftIcon size={14} aria-hidden="true" />
                </button>
                {contextControl}
              </>
            ) : (
              <span
                className="app-shell-header__identity-slot"
                data-testid="trainer-view-nav-coach"
                aria-label={viewLabels[language].coach}
                aria-current="page"
              >
                {contextControl}
              </span>
            )
          ) : (
            <button
              type="button"
              className={`app-shell-header__identity-btn${inSubView ? " is-back" : ""}`}
              data-testid="trainer-view-nav-coach"
              aria-label={viewLabels[language].coach}
              title={inSubView ? BACK_TO_CHAT_LABEL[language] : (trimmedContext || viewLabels[language].coach)}
              aria-current={selected === "coach" ? "page" : undefined}
              onClick={() => onNavigate("coach")}
            >
              {inSubView ? (
                <>
                  <ChevronLeftIcon size={14} aria-hidden="true" />
                  <span className="app-shell-header__context">{BACK_TO_CHAT_LABEL[language]}</span>
                </>
              ) : (
                <>
                  <span className="app-shell-header__project-dot" aria-hidden="true" />
                  <span className="app-shell-header__context">{trimmedContext || viewLabels[language].coach}</span>
                </>
              )}
            </button>
          )}
        </div>
        <div className="app-shell-header__utilities">
          <button
            type="button"
            className="app-shell-header__utility"
            data-testid="trainer-view-nav-resources"
            aria-label={viewLabels[language].resources}
            title={viewLabels[language].resources}
            aria-pressed={activeView === "resources"}
            aria-current={activeView === "resources" ? "page" : undefined}
            onClick={() => onNavigate(activeView === "resources" ? "coach" : "resources")}
          >
            <ResourcesIcon size={16} aria-hidden="true" />
          </button>
          {onLearning ? (
            <button
              type="button"
              className="app-shell-header__utility"
              data-testid="trainer-learning-toggle"
              aria-label={LEARNING_LABEL[language]}
              title={`${LEARNING_LABEL[language]} (${formatGlobalShortcut("⇧⌘L", "Ctrl+Shift+L")})`}
              aria-haspopup="dialog"
              aria-expanded={learningOpen === true}
              aria-controls={learningOpen === true ? overlayPanelIds.learning : undefined}
              aria-pressed={learningOpen === true}
              onClick={onLearning}
            >
              <LearningNavIcon size={16} active={learningOpen === true} aria-hidden="true" />
            </button>
          ) : null}
          <button
            type="button"
            className="app-shell-header__utility"
            data-testid="trainer-history-toggle"
            aria-label={HISTORY_LABEL[language]}
            title={`${HISTORY_LABEL[language]} (${formatGlobalShortcut("⇧⌘H", "Ctrl+Shift+H")})`}
            aria-haspopup="dialog"
            aria-expanded={historyOpen}
            aria-controls={historyOpen ? overlayPanelIds.history : undefined}
            aria-pressed={historyOpen}
            onClick={onHistory}
          >
            <HistoryIcon size={16} aria-hidden="true" />
          </button>
          <button
            type="button"
            className="app-shell-header__utility"
            data-testid="trainer-view-nav-settings"
            aria-label={viewLabels[language].settings}
            title={viewLabels[language].settings}
            aria-pressed={activeView === "settings"}
            aria-current={activeView === "settings" ? "page" : undefined}
            onClick={() => onNavigate(activeView === "settings" ? "coach" : "settings")}
          >
            <SettingsIcon size={16} aria-hidden="true" />
          </button>
          {surfaceControl ? <span className="app-shell-header__surface">{surfaceControl}</span> : null}
        </div>
      </header>
      <UtilityOverlayPanelIdsContext.Provider value={overlayPanelIds}>
        {children}
      </UtilityOverlayPanelIdsContext.Provider>
    </div>
  );
}

const OVERLAY_EXIT_MS = 160;

function prefersReducedMotion(): boolean {
  return (
    typeof window !== "undefined" &&
    typeof window.matchMedia === "function" &&
    window.matchMedia("(prefers-reduced-motion: reduce)").matches
  );
}

/** AppShell utilities keep focus inside the dialog and return it to their entry. */
export function UtilityOverlay({
  open = true,
  label,
  closeLabel,
  onClose,
  overlay = "history",
  panelClassName,
  children,
}: {
  open?: boolean;
  label: string;
  closeLabel: string;
  onClose: () => void;
  overlay?: "history" | "learning";
  panelClassName?: string;
  children: ReactNode;
}) {
  const [mounted, setMounted] = useState(open);
  const [closing, setClosing] = useState(false);
  const overlayPanelIds = useContext(UtilityOverlayPanelIdsContext);
  const panelId = overlayPanelIds ? overlayPanelIds[overlay] : undefined;
  const rootRef = useRef<HTMLDivElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const close = useRef(onClose);
  close.current = onClose;

  useEffect(() => {
    if (open) {
      setMounted(true);
      setClosing(false);
      return;
    }
    if (!mounted) {
      return;
    }
    if (prefersReducedMotion()) {
      setClosing(false);
      setMounted(false);
      return;
    }
    setClosing(true);
    const timer = window.setTimeout(() => {
      setMounted(false);
      setClosing(false);
    }, OVERLAY_EXIT_MS);
    return () => window.clearTimeout(timer);
  }, [mounted, open]);

  useModalFocus({
    containerRef: panel,
    active: open && mounted,
    onEscape: () => close.current(),
    reopenKey: overlay,
    resolveInitialFocus: (element, controls) =>
      firstEnabledInput(element) ?? (overlay === "learning" ? element : controls[0] ?? element),
  });

  if (!mounted) {
    return null;
  }

  return (
    <div
      ref={rootRef}
      className="app-shell-overlay"
      data-overlay={overlay}
      data-state={closing ? "closing" : "open"}
    >
      <button
        type="button"
        tabIndex={-1}
        className="app-shell-overlay__backdrop"
        aria-label={closeLabel}
        onClick={onClose}
      />
      <div
        ref={panel}
        id={panelId}
        className={`app-shell-overlay__panel${panelClassName ? ` ${panelClassName}` : ""}`}
        role="dialog"
        aria-modal="true"
        aria-label={label}
        tabIndex={-1}
      >
        <button
          type="button"
          className="app-shell-overlay__close"
          aria-label={closeLabel}
          title={closeLabel}
          onClick={onClose}
        >
          <CloseIcon size={14} />
        </button>
        {children}
      </div>
    </div>
  );
}
