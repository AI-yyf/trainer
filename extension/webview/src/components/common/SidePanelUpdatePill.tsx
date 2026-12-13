import { useEffect, useState } from "react";
import {
  getSidePanelUpdateReadyState,
  reportSidePanelUiActivity,
  subscribeSidePanelUpdateReady,
  triggerSidePanelApplyUpdate,
  type SidePanelUpdateReadyState,
} from "../../lib/sidePanelAutoSyncBridge";
import type { ComposerLanguage } from "../../lib/types";
import { isBrowserSidePanelSurface } from "../../lib/vscode";

interface SidePanelUpdatePillCopy {
  label: string;
  labelWithVersion: string;
  reloadAction: string;
  reloading: string;
  reloadTooltip: string;
}

const UPDATE_PILL_COPY: Record<ComposerLanguage, SidePanelUpdatePillCopy> = {
  "zh-CN": {
    label: "扩展有新版本 · 重新加载以应用",
    labelWithVersion: "扩展已更新至 v{v} · 重新加载以应用",
    reloadAction: "重新加载扩展",
    reloading: "正在重新加载…",
    reloadTooltip: "重新加载扩展会短暂关闭侧边栏，再次点击扩展图标即可恢复当前对话与草稿。",
  },
  "en-US": {
    label: "Extension update ready · Reload to apply",
    labelWithVersion: "Extension updated to v{v} · Reload to apply",
    reloadAction: "Reload extension",
    reloading: "Reloading…",
    reloadTooltip: "Reloading briefly closes the side panel; click the Trainer icon to reopen with your chat and draft preserved.",
  },
  "es-ES": {
    label: "Actualización lista · Recargar extensión",
    labelWithVersion: "Extensión actualizada a v{v} · Recargar para aplicar",
    reloadAction: "Recargar extensión",
    reloading: "Recargando…",
    reloadTooltip: "Recargar cierra brevemente el panel lateral; vuelve a abrir el icono de Trainer para continuar con tu borrador y chat.",
  },
  "fr-FR": {
    label: "Mise à jour prête · Recharger l'extension",
    labelWithVersion: "Extension mise à jour (v{v}) · Recharger pour appliquer",
    reloadAction: "Recharger l'extension",
    reloading: "Rechargement…",
    reloadTooltip: "Le rechargement ferme brièvement le panneau latéral ; cliquez sur l'icône Trainer pour retrouver votre brouillon et discussion.",
  },
  "de-DE": {
    label: "Erweiterungs-Update bereit · Neu laden",
    labelWithVersion: "Update v{v} bereit · Zum Anwenden neu laden",
    reloadAction: "Erweiterung neu laden",
    reloading: "Wird neu geladen…",
    reloadTooltip: "Beim Neuladen schließt sich die Seitenleiste kurz; klicke das Trainer-Symbol, um mit Entwurf und Chat fortzufahren.",
  },
  "ja-JP": {
    label: "拡張機能の更新あり · 再読み込みして適用",
    labelWithVersion: "v{v} の更新あり · 再読み込みして適用",
    reloadAction: "拡張を再読み込み",
    reloading: "再読み込み中…",
    reloadTooltip: "再読み込みでサイドパネルが一時的に閉じます。アイコンをクリックすると下書きと会話を復元して再開できます。",
  },
  "ko-KR": {
    label: "확장 업데이트 준비됨 · 다시 로드하여 적용",
    labelWithVersion: "v{v} 업데이트 준비됨 · 다시 로드하여 적용",
    reloadAction: "확장 다시 로드",
    reloading: "다시 로드 중…",
    reloadTooltip: "다시 로드하면 사이드 패널이 잠시 닫히며, 아이콘을 다시 누르면 초안과 대화가 그대로 복원됩니다.",
  },
  "pt-BR": {
    label: "Atualização pronta · Recarregar extensão",
    labelWithVersion: "Extensão atualizada para v{v} · Recarregar para aplicar",
    reloadAction: "Recarregar extensão",
    reloading: "Recarregando…",
    reloadTooltip: "Recarregar fecha brevemente o painel lateral; clique no ícone do Trainer para reabrir com seu rascunho e conversa.",
  },
};

/**
 * Tracks Side Panel activity (streaming / unsent draft / visibility) so the
 * browser extension only auto-reloads at safe boundaries, and renders an honest
 * one-click reload pill if an update is deferred during a long active session.
 */
export function SidePanelUpdatePill({
  language,
  isStreaming,
  hasDraft,
}: {
  language: ComposerLanguage;
  isStreaming: boolean;
  hasDraft: boolean;
}) {
  const inSidePanel = isBrowserSidePanelSurface();
  const [updateReady, setUpdateReady] = useState<SidePanelUpdateReadyState | null>(() =>
    inSidePanel ? getSidePanelUpdateReadyState() : null,
  );
  const [applying, setApplying] = useState(false);

  useEffect(() => {
    if (!inSidePanel) {
      return;
    }
    return subscribeSidePanelUpdateReady((next) => {
      setUpdateReady(next);
      if (!next) {
        setApplying(false);
      }
    });
  }, [inSidePanel]);

  useEffect(() => {
    if (!inSidePanel) {
      return;
    }
    const sync = () => {
      reportSidePanelUiActivity({
        streaming: isStreaming,
        hasDraft,
        hidden: typeof document !== "undefined" ? document.visibilityState !== "visible" : false,
      });
    };
    sync();
    if (typeof document === "undefined" || typeof document.addEventListener !== "function") {
      return;
    }
    document.addEventListener("visibilitychange", sync);
    return () => {
      document.removeEventListener?.("visibilitychange", sync);
    };
  }, [hasDraft, inSidePanel, isStreaming]);

  if (!inSidePanel || !updateReady) {
    return null;
  }

  const copy = UPDATE_PILL_COPY[language] ?? UPDATE_PILL_COPY["en-US"];
  const label = updateReady.version
    ? copy.labelWithVersion.replace("{v}", updateReady.version)
    : copy.label;

  return (
    <div
      className="side-panel-update-pill"
      role="status"
      data-testid="sidepanel-update-ready-pill"
      title={copy.reloadTooltip}
    >
      <span className="side-panel-update-pill__dot" aria-hidden="true" />
      <span className="side-panel-update-pill__text">{label}</span>
      <button
        type="button"
        className="button button--ghost button--compact side-panel-update-pill__action"
        data-testid="sidepanel-update-apply"
        disabled={applying}
        title={copy.reloadTooltip}
        onClick={() => {
          if (applying) return;
          setApplying(true);
          void triggerSidePanelApplyUpdate();
        }}
      >
        {applying ? copy.reloading : copy.reloadAction}
      </button>
    </div>
  );
}
