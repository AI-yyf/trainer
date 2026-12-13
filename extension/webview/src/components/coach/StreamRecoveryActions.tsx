import type { ComposerLanguage } from "../../lib/types";

interface StreamRecoveryCopy {
  retry: string;
  switchModel: string;
  openSettings: string;
  shortcutLabel: string;
  shortcutMention: string;
  shortcutCommand: string;
  shortcutSkill: string;
  shortcutFocus: string;
}

const STREAM_RECOVERY_COPY: Record<ComposerLanguage, StreamRecoveryCopy> = {
  "zh-CN": {
    retry: "重试",
    switchModel: "切换模型",
    openSettings: "连接设置",
    shortcutLabel: "快捷输入提示",
    shortcutMention: "@ 引用资料",
    shortcutCommand: "/ 命令",
    shortcutSkill: "$ 技能",
    shortcutFocus: "{mod}K 聚焦输入框",
  },
  "en-US": {
    retry: "Retry",
    switchModel: "Switch model",
    openSettings: "Connection settings",
    shortcutLabel: "Quick input tips",
    shortcutMention: "@ materials",
    shortcutCommand: "/ commands",
    shortcutSkill: "$ skills",
    shortcutFocus: "{mod}K focus input",
  },
  "es-ES": {
    retry: "Reintentar",
    switchModel: "Cambiar modelo",
    openSettings: "Ajustes de conexión",
    shortcutLabel: "Atajos rápidos",
    shortcutMention: "@ materiales",
    shortcutCommand: "/ comandos",
    shortcutSkill: "$ habilidades",
    shortcutFocus: "{mod}K enfocar entrada",
  },
  "fr-FR": {
    retry: "Réessayer",
    switchModel: "Changer de modèle",
    openSettings: "Paramètres de connexion",
    shortcutLabel: "Raccourcis rapides",
    shortcutMention: "@ ressources",
    shortcutCommand: "/ commandes",
    shortcutSkill: "$ compétences",
    shortcutFocus: "{mod}K focus saisie",
  },
  "de-DE": {
    retry: "Erneut versuchen",
    switchModel: "Modell wechseln",
    openSettings: "Verbindungseinstellungen",
    shortcutLabel: "Schnelltipps",
    shortcutMention: "@ Materialien",
    shortcutCommand: "/ Befehle",
    shortcutSkill: "$ Fähigkeiten",
    shortcutFocus: "{mod}K Eingabefeld",
  },
  "ja-JP": {
    retry: "再試行",
    switchModel: "モデル切替",
    openSettings: "接続設定",
    shortcutLabel: "入力ショートカット",
    shortcutMention: "@ 資料引用",
    shortcutCommand: "/ コマンド",
    shortcutSkill: "$ スキル",
    shortcutFocus: "{mod}K 入力欄へ",
  },
  "ko-KR": {
    retry: "다시 시도",
    switchModel: "모델 전환",
    openSettings: "연결 설정",
    shortcutLabel: "빠른 입력 팁",
    shortcutMention: "@ 자료 인용",
    shortcutCommand: "/ 명령어",
    shortcutSkill: "$ 스킬",
    shortcutFocus: "{mod}K 입력창 포커스",
  },
  "pt-BR": {
    retry: "Tentar novamente",
    switchModel: "Trocar modelo",
    openSettings: "Configurações de conexão",
    shortcutLabel: "Dicas rápidas",
    shortcutMention: "@ materiais",
    shortcutCommand: "/ comandos",
    shortcutSkill: "$ habilidades",
    shortcutFocus: "{mod}K focar entrada",
  },
};

function isApplePlatform(): boolean {
  if (typeof navigator === "undefined") {
    return false;
  }
  return /mac|iphone|ipad|ipod/i.test(navigator.platform || navigator.userAgent || "");
}

export function formatGlobalShortcut(
  macLabel: string,
  otherLabel: string,
): string {
  return isApplePlatform() ? macLabel : otherLabel;
}

export function StreamRecoveryActions({
  language,
  canRetry,
  showModelSwitch,
  showSettings,
  onRetry,
  onSwitchModel,
  onOpenSettings,
}: {
  language: ComposerLanguage;
  canRetry: boolean;
  showModelSwitch: boolean;
  showSettings: boolean;
  onRetry: () => void;
  onSwitchModel: () => void;
  onOpenSettings: () => void;
}) {
  const copy = STREAM_RECOVERY_COPY[language] ?? STREAM_RECOVERY_COPY["en-US"];
  if (!canRetry && !showModelSwitch && !showSettings) {
    return null;
  }
  return (
    <span className="stream-recovery-actions" data-testid="stream-recovery-actions">
      {canRetry ? (
        <button
          type="button"
          className="button button--accent button--compact"
          data-testid="stream-recovery-retry"
          onClick={onRetry}
        >
          {copy.retry}
        </button>
      ) : null}
      {showModelSwitch ? (
        <button
          type="button"
          className="button button--ghost button--compact"
          data-testid="stream-recovery-switch-model"
          onClick={onSwitchModel}
        >
          {copy.switchModel}
        </button>
      ) : null}
      {showSettings ? (
        <button
          type="button"
          className="button button--ghost button--compact"
          data-testid="stream-recovery-open-settings"
          onClick={onOpenSettings}
        >
          {copy.openSettings}
        </button>
      ) : null}
    </span>
  );
}

export function CoachWelcomeShortcutHint({ language }: { language: ComposerLanguage }) {
  const copy = STREAM_RECOVERY_COPY[language] ?? STREAM_RECOVERY_COPY["en-US"];
  const mod = formatGlobalShortcut("⌘", "Ctrl+");
  const items = [
    copy.shortcutMention,
    copy.shortcutCommand,
    copy.shortcutSkill,
    copy.shortcutFocus.replace("{mod}", mod),
  ];
  return (
    <p
      className="coach-empty-state__tips"
      data-testid="coach-welcome-shortcut-tips"
      aria-label={copy.shortcutLabel}
    >
      {items.join(" · ")}
    </p>
  );
}
