export type SidebarControlCommandId =
  | "open-coach"
  | "open-plan"
  | "open-resources"
  | "open-training"
  | "open-settings"
  | "lang-zh"
  | "lang-en"
  | "mode-auto"
  | "mode-coach"
  | "mode-balanced"
  | "mode-direct"
  | "detail-focused"
  | "detail-balanced"
  | "detail-full"
  | "attach-all"
  | "attach-none"
  | "file-on"
  | "file-off"
  | "selection-on"
  | "selection-off"
  | "diagnostics-on"
  | "diagnostics-off"
  | "related-on"
  | "related-off"
  | "follow-on"
  | "follow-off";

import type { ComposerLanguage } from "./types";

interface SidebarControlCommandDefinition {
  id: SidebarControlCommandId;
  aliases: string[];
  primaryLabel: Record<ComposerLanguage, string>;
}

const definitions: SidebarControlCommandDefinition[] = [
  command(
    "open-coach",
    ["/open coach", "/view coach", "/打开 教练"],
    {
      "zh-CN": "/打开 教练",
      "en-US": "/open coach",
      "es-ES": "/abrir coach",
      "fr-FR": "/ouvrir coach",
      "de-DE": "/Coach öffnen",
      "ja-JP": "/開く コーチ",
      "ko-KR": "/열기 코치",
      "pt-BR": "/abrir coach",
    },
  ),
  command(
    "open-plan",
    ["/open plan", "/view plan", "/打开 计划"],
    {
      "zh-CN": "/打开 计划",
      "en-US": "/open plan",
      "es-ES": "/abrir plan",
      "fr-FR": "/ouvrir plan",
      "de-DE": "/Plan öffnen",
      "ja-JP": "/開く 計画",
      "ko-KR": "/열기 계획",
      "pt-BR": "/abrir plano",
    },
  ),
  command(
    "open-resources",
    ["/open resources", "/view resources", "/打开 资源"],
    {
      "zh-CN": "/打开 资源",
      "en-US": "/open resources",
      "es-ES": "/abrir recursos",
      "fr-FR": "/ouvrir ressources",
      "de-DE": "/Materialien öffnen",
      "ja-JP": "/開く 資料",
      "ko-KR": "/열기 자료",
      "pt-BR": "/abrir recursos",
    },
  ),
  command(
    "open-training",
    ["/open training", "/view training", "/打开 训练"],
    {
      "zh-CN": "/打开 训练",
      "en-US": "/open training",
      "es-ES": "/abrir entrenamiento",
      "fr-FR": "/ouvrir entraînement",
      "de-DE": "/Training öffnen",
      "ja-JP": "/開く トレーニング",
      "ko-KR": "/열기 훈련",
      "pt-BR": "/abrir treino",
    },
  ),
  command(
    "open-settings",
    ["/open settings", "/view settings", "/打开 设置"],
    {
      "zh-CN": "/打开 设置",
      "en-US": "/open settings",
      "es-ES": "/abrir ajustes",
      "fr-FR": "/ouvrir réglages",
      "de-DE": "/Einstellungen öffnen",
      "ja-JP": "/開く 設定",
      "ko-KR": "/열기 설정",
      "pt-BR": "/abrir configurações",
    },
  ),
  command(
    "lang-zh",
    ["/lang zh", "/lang chinese", "/语言 中文"],
    {
      "zh-CN": "/语言 中文",
      "en-US": "/lang zh",
      "es-ES": "/idioma chino",
      "fr-FR": "/langue chinois",
      "de-DE": "/Sprache Chinesisch",
      "ja-JP": "/言語 中国語",
      "ko-KR": "/언어 중국어",
      "pt-BR": "/idioma chinês",
    },
  ),
  command(
    "lang-en",
    ["/lang en", "/lang english", "/语言 英文"],
    {
      "zh-CN": "/语言 英文",
      "en-US": "/lang en",
      "es-ES": "/idioma inglés",
      "fr-FR": "/langue anglais",
      "de-DE": "/Sprache Englisch",
      "ja-JP": "/言語 英語",
      "ko-KR": "/언어 영어",
      "pt-BR": "/idioma inglês",
    },
  ),
  command(
    "mode-auto",
    ["/mode auto", "/mode 自动"],
    {
      "zh-CN": "/mode 自动",
      "en-US": "/mode auto",
      "es-ES": "/modo automático",
      "fr-FR": "/mode auto",
      "de-DE": "/Modus Auto",
      "ja-JP": "/モード 自動",
      "ko-KR": "/모드 자동",
      "pt-BR": "/modo automático",
    },
  ),
  command(
    "mode-coach",
    ["/mode coach", "/模式 引导"],
    {
      "zh-CN": "/模式 引导",
      "en-US": "/mode coach",
      "es-ES": "/modo guiado",
      "fr-FR": "/mode guidé",
      "de-DE": "/Modus Geführt",
      "ja-JP": "/モード ガイド",
      "ko-KR": "/모드 가이드",
      "pt-BR": "/modo guiado",
    },
  ),
  command(
    "mode-balanced",
    ["/mode balanced", "/模式 平衡"],
    {
      "zh-CN": "/模式 平衡",
      "en-US": "/mode balanced",
      "es-ES": "/modo equilibrado",
      "fr-FR": "/mode équilibré",
      "de-DE": "/Modus Ausgewogen",
      "ja-JP": "/モード バランス",
      "ko-KR": "/모드 균형",
      "pt-BR": "/modo equilibrado",
    },
  ),
  command(
    "mode-direct",
    ["/mode direct", "/模式 直接"],
    {
      "zh-CN": "/模式 直接",
      "en-US": "/mode direct",
      "es-ES": "/modo directo",
      "fr-FR": "/mode direct",
      "de-DE": "/Modus Direkt",
      "ja-JP": "/モード 直接",
      "ko-KR": "/모드 직접",
      "pt-BR": "/modo direto",
    },
  ),
  command(
    "detail-focused",
    ["/detail focused", "/强度 聚焦"],
    {
      "zh-CN": "/强度 聚焦",
      "en-US": "/detail focused",
      "es-ES": "/detalle enfocado",
      "fr-FR": "/détail focalisé",
      "de-DE": "/Detail Fokussiert",
      "ja-JP": "/詳細 フォーカス",
      "ko-KR": "/상세 집중",
      "pt-BR": "/detalhe focado",
    },
  ),
  command(
    "detail-balanced",
    ["/detail balanced", "/强度 标准"],
    {
      "zh-CN": "/强度 标准",
      "en-US": "/detail balanced",
      "es-ES": "/detalle estándar",
      "fr-FR": "/détail standard",
      "de-DE": "/Detail Standard",
      "ja-JP": "/詳細 標準",
      "ko-KR": "/상세 표준",
      "pt-BR": "/detalhe padrão",
    },
  ),
  command(
    "detail-full",
    ["/detail full", "/强度 完整"],
    {
      "zh-CN": "/强度 完整",
      "en-US": "/detail full",
      "es-ES": "/detalle completo",
      "fr-FR": "/détail complet",
      "de-DE": "/Detail Vollständig",
      "ja-JP": "/詳細 完全",
      "ko-KR": "/상세 완전",
      "pt-BR": "/detalhe completo",
    },
  ),
  command(
    "attach-all",
    ["/attach all", "/附带 全部"],
    {
      "zh-CN": "/附带 全部",
      "en-US": "/attach all",
      "es-ES": "/adjuntar todo",
      "fr-FR": "/attacher tout",
      "de-DE": "/Alle Anhänge",
      "ja-JP": "/添付 すべて",
      "ko-KR": "/첨부 전체",
      "pt-BR": "/anexar tudo",
    },
  ),
  command(
    "attach-none",
    ["/attach none", "/附带 关闭"],
    {
      "zh-CN": "/附带 关闭",
      "en-US": "/attach none",
      "es-ES": "/adjuntar nada",
      "fr-FR": "/attacher aucune",
      "de-DE": "/Keine Anhänge",
      "ja-JP": "/添付 なし",
      "ko-KR": "/첨부 없음",
      "pt-BR": "/anexar nada",
    },
  ),
  command(
    "file-on",
    ["/file on", "/文件 开"],
    {
      "zh-CN": "/文件 开",
      "en-US": "/file on",
      "es-ES": "/archivo activado",
      "fr-FR": "/fichier activé",
      "de-DE": "/Datei An",
      "ja-JP": "/ファイル オン",
      "ko-KR": "/파일 켬",
      "pt-BR": "/arquivo ligado",
    },
  ),
  command(
    "file-off",
    ["/file off", "/文件 关"],
    {
      "zh-CN": "/文件 关",
      "en-US": "/file off",
      "es-ES": "/archivo desactivado",
      "fr-FR": "/fichier désactivé",
      "de-DE": "/Datei Aus",
      "ja-JP": "/ファイル オフ",
      "ko-KR": "/파일 끔",
      "pt-BR": "/arquivo desligado",
    },
  ),
  command(
    "selection-on",
    ["/selection on", "/选区 开"],
    {
      "zh-CN": "/选区 开",
      "en-US": "/selection on",
      "es-ES": "/selección activada",
      "fr-FR": "/sélection activée",
      "de-DE": "/Auswahl An",
      "ja-JP": "/選択 オン",
      "ko-KR": "/선택 영역 켬",
      "pt-BR": "/seleção ligada",
    },
  ),
  command(
    "selection-off",
    ["/selection off", "/选区 关"],
    {
      "zh-CN": "/选区 关",
      "en-US": "/selection off",
      "es-ES": "/selección desactivada",
      "fr-FR": "/sélection désactivée",
      "de-DE": "/Auswahl Aus",
      "ja-JP": "/選択 オフ",
      "ko-KR": "/선택 영역 끔",
      "pt-BR": "/seleção desligada",
    },
  ),
  command(
    "diagnostics-on",
    ["/diagnostics on", "/诊断 开"],
    {
      "zh-CN": "/诊断 开",
      "en-US": "/diagnostics on",
      "es-ES": "/diagnósticos activados",
      "fr-FR": "/diagnostics activés",
      "de-DE": "/Diagnosen An",
      "ja-JP": "/診断 オン",
      "ko-KR": "/진단 켬",
      "pt-BR": "/diagnósticos ligados",
    },
  ),
  command(
    "diagnostics-off",
    ["/diagnostics off", "/诊断 关"],
    {
      "zh-CN": "/诊断 关",
      "en-US": "/diagnostics off",
      "es-ES": "/diagnósticos desactivados",
      "fr-FR": "/diagnostics désactivés",
      "de-DE": "/Diagnosen Aus",
      "ja-JP": "/診断 オフ",
      "ko-KR": "/진단 끔",
      "pt-BR": "/diagnósticos desligados",
    },
  ),
  command(
    "related-on",
    ["/related on", "/相关 开"],
    {
      "zh-CN": "/相关 开",
      "en-US": "/related on",
      "es-ES": "/archivos relacionados activados",
      "fr-FR": "/fichiers associés activés",
      "de-DE": "/Zugehörige Dateien An",
      "ja-JP": "/関連ファイル オン",
      "ko-KR": "/관련 파일 켬",
      "pt-BR": "/arquivos relacionados ligados",
    },
  ),
  command(
    "related-off",
    ["/related off", "/相关 关"],
    {
      "zh-CN": "/相关 关",
      "en-US": "/related off",
      "es-ES": "/archivos relacionados desactivados",
      "fr-FR": "/fichiers associés désactivés",
      "de-DE": "/Zugehörige Dateien Aus",
      "ja-JP": "/関連ファイル オフ",
      "ko-KR": "/관련 파일 끔",
      "pt-BR": "/arquivos relacionados desligados",
    },
  ),
  command(
    "follow-on",
    ["/follow on", "/跟随 开"],
    {
      "zh-CN": "/跟随 开",
      "en-US": "/follow on",
      "es-ES": "/seguimiento en vivo activado",
      "fr-FR": "/suivi en direct activé",
      "de-DE": "/Live-Verfolgung An",
      "ja-JP": "/ライブフォロー オン",
      "ko-KR": "/실시간 추적 켬",
      "pt-BR": "/acompanhamento em tempo real ligado",
    },
  ),
  command(
    "follow-off",
    ["/follow off", "/跟随 关"],
    {
      "zh-CN": "/跟随 关",
      "en-US": "/follow off",
      "es-ES": "/seguimiento en vivo desactivado",
      "fr-FR": "/suivi en direct désactivé",
      "de-DE": "/Live-Verfolgung Aus",
      "ja-JP": "/ライブフォロー オフ",
      "ko-KR": "/실시간 추적 끔",
      "pt-BR": "/acompanhamento em tempo real desligado",
    },
  ),
];

const legacyAliasRedirects = new Map<string, SidebarControlCommandId>([
  ["/open task", "open-coach"],
  ["/view task", "open-coach"],
  ["/打开 任务", "open-coach"],
  ["/open review", "open-coach"],
  ["/view review", "open-coach"],
  ["/打开 评审", "open-coach"],
  ["/open memory", "open-coach"],
  ["/view memory", "open-coach"],
  ["/打开 记忆", "open-coach"],
  ["/open research", "open-coach"],
  ["/view research", "open-coach"],
  ["/打开 研究", "open-coach"],
]);

const definitionMap = new Map(definitions.map((definition) => [definition.id, definition]));

export function normalizeSidebarCommandInput(value: string): string {
  return value.trim().replace(/\s+/g, " ").toLowerCase();
}

export function findSidebarControlCommand(
  value: string,
): SidebarControlCommandDefinition | undefined {
  const normalized = normalizeSidebarCommandInput(value);
  if (!normalized.startsWith("/")) {
    return undefined;
  }
  const redirectedId = legacyAliasRedirects.get(normalized);
  if (redirectedId) {
    const redirected = definitionMap.get(redirectedId);
    if (redirected) {
      return { ...redirected, aliases: [...redirected.aliases] };
    }
  }
  return definitions.find((definition) =>
    definition.aliases.some((alias) => normalizeSidebarCommandInput(alias) === normalized),
  );
}

export function filterSidebarControlCommands(
  value: string,
  limit = 8,
): SidebarControlCommandDefinition[] {
  const normalized = normalizeSidebarCommandInput(value);
  if (!normalized.startsWith("/")) {
    return [];
  }
  const results = definitions
    .filter((definition) =>
      definition.aliases.some((alias) => normalizeSidebarCommandInput(alias).startsWith(normalized)),
    )
    .map((definition) => ({ ...definition, aliases: [...definition.aliases] }));
  const redirectedIds = Array.from(legacyAliasRedirects.entries())
    .filter(([alias]) => alias.startsWith(normalized))
    .map(([, id]) => id);
  for (const redirectedId of redirectedIds) {
    const definition = definitionMap.get(redirectedId);
    if (definition && !results.some((result) => result.id === redirectedId)) {
      results.push({ ...definition, aliases: [...definition.aliases] });
    }
  }
  return results.slice(0, limit);
}

export function sidebarControlCommandLabel(
  id: SidebarControlCommandId,
  language: ComposerLanguage,
): string {
  const definition = definitionMap.get(id);
  if (!definition) {
    return "";
  }
  return definition.primaryLabel[language] ?? definition.primaryLabel["en-US"];
}

function command(
  id: SidebarControlCommandId,
  aliases: string[],
  primaryLabel: Record<ComposerLanguage, string>,
): SidebarControlCommandDefinition {
  return {
    id,
    aliases,
    primaryLabel,
  };
}
