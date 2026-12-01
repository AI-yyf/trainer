import type { ReactNode } from "react";
import { HistoryIcon,LearningNavIcon,SettingsIcon } from "../components/icons";
import type { ActiveWorkbenchView,ComposerLanguage } from "../lib/types";
import { viewLabels } from "../lib/viewLabels";
import { PRIMARY_DESTINATIONS,primaryDestinationForRoute } from "../lib/workbenchDestinations";

const NAV_LABEL: Record<ComposerLanguage, string> = {
  "zh-CN": "主导航", "en-US": "Primary navigation", "es-ES": "Navegación principal", "fr-FR": "Navigation principale",
  "de-DE": "Hauptnavigation", "ja-JP": "メインナビゲーション", "ko-KR": "기본 탐색", "pt-BR": "Navegação principal",
};

const LEARNING_LABEL: Record<ComposerLanguage, string> = {
  "zh-CN": "学习", "en-US": "Learning", "es-ES": "Aprendizaje", "fr-FR": "Apprentissage",
  "de-DE": "Lernen", "ja-JP": "学習", "ko-KR": "학습", "pt-BR": "Aprendizado",
};

const HISTORY_LABEL: Record<ComposerLanguage, string> = {
  "zh-CN": "会话历史", "en-US": "History", "es-ES": "Historial", "fr-FR": "Historique",
  "de-DE": "Verlauf", "ja-JP": "履歴", "ko-KR": "기록", "pt-BR": "Histórico",
};

export interface AppShellProps {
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

/** Compact 40px single-row header: unified project pill + segmented capsule nav + icon utilities. */
export function AppShell({ language, direction, activeView, context, contextControl, historyOpen, onHistory, learningOpen, onLearning, onNavigate, surfaceControl, children }: AppShellProps) {
  const selected = primaryDestinationForRoute(activeView);
  const trimmedContext = context?.trim();
  return (
    <div className="trainer-shell" lang={language} dir={direction} data-text-direction={direction} data-template="AppShell">
      <header className="app-shell-header">
        <div className="app-shell-header__identity">
          {contextControl ?? (trimmedContext ? (
            <span className="app-shell-header__context" title={trimmedContext}>
              <span className="app-shell-header__context-dot" aria-hidden="true" />
              <span className="app-shell-header__context-name">{trimmedContext}</span>
            </span>
          ) : null)}
        </div>
        <nav className="app-shell-nav" aria-label={NAV_LABEL[language]}>
          {PRIMARY_DESTINATIONS.map((view) => (
            <button key={view} type="button" className="app-shell-nav__item" data-testid={`trainer-view-nav-${view}`} aria-label={viewLabels[language][view]} title={viewLabels[language][view]} aria-pressed={selected === view} aria-current={selected === view ? "page" : undefined} onClick={() => onNavigate(view)}>
              <span>{viewLabels[language][view]}</span>
            </button>
          ))}
        </nav>
        <div className="app-shell-header__utilities">
          {onLearning ? (
            <button
              type="button"
              className="app-shell-header__utility"
              data-testid="trainer-learning-toggle"
              aria-label={LEARNING_LABEL[language]}
              title={LEARNING_LABEL[language]}
              aria-haspopup="dialog"
              aria-expanded={learningOpen === true}
              aria-pressed={learningOpen === true}
              onClick={onLearning}
            >
              <LearningNavIcon size={16} active={learningOpen === true} aria-hidden="true" />
            </button>
          ) : null}
          <button type="button" className="app-shell-header__utility" data-testid="trainer-history-toggle" aria-label={HISTORY_LABEL[language]} title={HISTORY_LABEL[language]} aria-expanded={historyOpen} aria-pressed={historyOpen} onClick={onHistory}>
            <HistoryIcon size={16} aria-hidden="true" />
          </button>
          <button type="button" className="app-shell-header__utility" data-testid="trainer-view-nav-settings" aria-label={viewLabels[language].settings} title={viewLabels[language].settings} aria-pressed={activeView === "settings"} aria-current={activeView === "settings" ? "page" : undefined} onClick={() => onNavigate("settings")}>
            <SettingsIcon size={16} aria-hidden="true" />
          </button>
          {surfaceControl ? <span className="app-shell-header__surface">{surfaceControl}</span> : null}
        </div>
      </header>
      {children}
    </div>
  );
}
