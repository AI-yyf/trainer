import { useEffect, useState } from "react";
import type { ComposerLanguage } from "../../lib/types";
import {
  isBrowserSidePanelSurface,
  postMessage as postWebviewMessage,
  subscribeToHostMessages,
} from "../../lib/vscode";

export interface BrowserCompanionStatus {
  prepared: boolean;
  paired: boolean;
  version?: string;
  capturedCount?: number | null;
  targetDir?: string;
  zipPath?: string;
}

export interface BrowserSyncStatusCopy {
  connectedAutoSync: string;
  manage: string;
  autoSyncSummary: string;
  resyncFolder: string;
  setupStepsToggle: string;
  sidePanelWorkspaceTitle: string;
  sidePanelWorkspaceHint: string;
  openSettingsInVsCode: string;
}

const BROWSER_SYNC_STATUS_COPY: Record<ComposerLanguage, BrowserSyncStatusCopy> = {
  "zh-CN": {
    connectedAutoSync: "已连接 · 自动同步",
    manage: "管理",
    autoSyncSummary: "已与当前浏览器保持连接。以后升级 VS Code 中的 Trainer，浏览器扩展会自动同步更新，无需手动重装。",
    resyncFolder: "立即同步目录",
    setupStepsToggle: "查看安装步骤与备选方式",
    sidePanelWorkspaceTitle: "工作区由 VS Code 管理",
    sidePanelWorkspaceHint: "文件夹根目录、备份迁移与本地项目连接请在 VS Code 的 Trainer 设置中管理。",
    openSettingsInVsCode: "在 VS Code 中打开设置",
  },
  "en-US": {
    connectedAutoSync: "Connected · Auto-sync",
    manage: "Manage",
    autoSyncSummary: "Your browser companion is connected. Future Trainer updates in VS Code sync to the browser automatically — no manual reload needed.",
    resyncFolder: "Sync folder now",
    setupStepsToggle: "Show setup steps & fallback options",
    sidePanelWorkspaceTitle: "Workspace managed in VS Code",
    sidePanelWorkspaceHint: "Manage workspace folders, backups, and local project roots from Trainer Settings in VS Code.",
    openSettingsInVsCode: "Open Settings in VS Code",
  },
  "es-ES": {
    connectedAutoSync: "Conectada · Sincro auto",
    manage: "Gestionar",
    autoSyncSummary: "La extensión del navegador está conectada. Las futuras actualizaciones de Trainer en VS Code se sincronizan automáticamente.",
    resyncFolder: "Sincronizar carpeta",
    setupStepsToggle: "Ver pasos de instalación y alternativas",
    sidePanelWorkspaceTitle: "Espacio gestionado en VS Code",
    sidePanelWorkspaceHint: "Gestiona carpetas raíz, copias de seguridad y proyectos locales desde los ajustes de Trainer en VS Code.",
    openSettingsInVsCode: "Abrir ajustes en VS Code",
  },
  "fr-FR": {
    connectedAutoSync: "Connectée · Synchro auto",
    manage: "Gérer",
    autoSyncSummary: "L'extension navigateur est connectée. Les prochaines mises à jour de Trainer dans VS Code se synchronisent automatiquement.",
    resyncFolder: "Synchroniser le dossier",
    setupStepsToggle: "Afficher les étapes d'installation et secours",
    sidePanelWorkspaceTitle: "Espace géré dans VS Code",
    sidePanelWorkspaceHint: "Gérez les dossiers racine, sauvegardes et projets locaux depuis les réglages Trainer dans VS Code.",
    openSettingsInVsCode: "Ouvrir les réglages dans VS Code",
  },
  "de-DE": {
    connectedAutoSync: "Verbunden · Auto-Sync",
    manage: "Verwalten",
    autoSyncSummary: "Die Browser-Erweiterung ist verbunden. Künftige Trainer-Updates in VS Code werden automatisch synchronisiert.",
    resyncFolder: "Ordner jetzt synchronisieren",
    setupStepsToggle: "Installationsschritte & Alternativen anzeigen",
    sidePanelWorkspaceTitle: "Arbeitsbereich in VS Code verwaltet",
    sidePanelWorkspaceHint: "Verwalte Arbeitsbereichsordner, Backups und lokale Projekte in den Trainer-Einstellungen in VS Code.",
    openSettingsInVsCode: "Einstellungen in VS Code öffnen",
  },
  "ja-JP": {
    connectedAutoSync: "接続済み · 自動同期",
    manage: "管理",
    autoSyncSummary: "ブラウザ拡張と接続済みです。今後 VS Code の Trainer を更新すると、ブラウザ側も自動で同期されます。",
    resyncFolder: "フォルダーを今すぐ同期",
    setupStepsToggle: "導入手順と代替方法を表示",
    sidePanelWorkspaceTitle: "ワークスペースは VS Code で管理",
    sidePanelWorkspaceHint: "ワークスペースフォルダーやバックアップ・ローカルプロジェクトの設定は VS Code の Trainer 設定から行えます。",
    openSettingsInVsCode: "VS Code で設定を開く",
  },
  "ko-KR": {
    connectedAutoSync: "연결됨 · 자동 동기화",
    manage: "관리",
    autoSyncSummary: "브라우저 확장 프로그램이 연결되어 있습니다. 앞으로 VS Code에서 Trainer가 업데이트되면 브라우저도 자동으로 동기화됩니다.",
    resyncFolder: "폴더 지금 동기화",
    setupStepsToggle: "설치 단계 및 대체 방법 보기",
    sidePanelWorkspaceTitle: "VS Code에서 작업 공간 관리",
    sidePanelWorkspaceHint: "작업 공간 폴더, 백업 및 로컬 프로젝트 설정은 VS Code의 Trainer 설정에서 관리할 수 있습니다.",
    openSettingsInVsCode: "VS Code에서 설정 열기",
  },
  "pt-BR": {
    connectedAutoSync: "Conectada · Sincro auto",
    manage: "Gerenciar",
    autoSyncSummary: "A extensão do navegador está conectada. Futuras atualizações do Trainer no VS Code sincronizam automaticamente.",
    resyncFolder: "Sincronizar pasta agora",
    setupStepsToggle: "Mostrar etapas de instalação e alternativas",
    sidePanelWorkspaceTitle: "Espaço gerenciado no VS Code",
    sidePanelWorkspaceHint: "Gerencie pastas raiz, backups e projetos locais nas configurações do Trainer no VS Code.",
    openSettingsInVsCode: "Abrir configurações no VS Code",
  },
};

export function browserSyncStatusCopy(language: ComposerLanguage): BrowserSyncStatusCopy {
  return BROWSER_SYNC_STATUS_COPY[language] ?? BROWSER_SYNC_STATUS_COPY["en-US"];
}

export function useBrowserCompanionStatus(): BrowserCompanionStatus {
  const [status, setStatus] = useState<BrowserCompanionStatus>({
    prepared: false,
    paired: false,
  });

  useEffect(() => {
    if (isBrowserSidePanelSurface()) {
      return;
    }
    const unsubscribe = subscribeToHostMessages((message) => {
      if (message.type === "browserCapture/statusResult") {
        setStatus((current) => ({
          prepared: message.payload.prepared,
          paired: message.payload.paired,
          version: message.payload.version ?? current.version,
          capturedCount: message.payload.capturedCount ?? current.capturedCount,
          targetDir: message.payload.targetDir ?? current.targetDir,
          zipPath: message.payload.zipPath ?? current.zipPath,
        }));
      } else if (message.type === "browserCapture/installResult" && message.payload.ok) {
        setStatus((current) => ({
          ...current,
          prepared: true,
          version: message.payload.version ?? current.version,
          targetDir: message.payload.targetDir ?? current.targetDir,
          zipPath: message.payload.zipPath ?? current.zipPath,
        }));
      }
    });
    try {
      postWebviewMessage({
        type: "command/execute",
        payload: { commandId: "trainer.browserCapture.status" },
      });
    } catch {
      // Ignore in static preview/test environments without host transport.
    }
    return unsubscribe;
  }, []);

  return status;
}
