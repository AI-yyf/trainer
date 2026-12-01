import type { ComposerLanguage } from "../types";

export type ResourceOrganizationConfirmCopy = {
  message: string;
  messageWithCount: string;
  confirm: string;
  cancel: string;
};

const resourceOrganizationConfirmCopy: Record<ComposerLanguage, ResourceOrganizationConfirmCopy> = {
  "zh-CN": {
    message: "整理方案待确认。确认后才会改动资料库结构。",
    messageWithCount: "整理方案待确认（{count} 项）。确认后才会改动资料库结构。",
    confirm: "确认整理",
    cancel: "取消",
  },
  "en-US": {
    message: "Organization proposal ready. Confirm before any library changes.",
    messageWithCount: "Organization proposal ready ({count} changes). Confirm before any library changes.",
    confirm: "Confirm organize",
    cancel: "Cancel",
  },
  "es-ES": {
    message: "Propuesta de organización lista. Confirma antes de cambiar la biblioteca.",
    messageWithCount: "Propuesta de organización lista ({count} cambios). Confirma antes de cambiar la biblioteca.",
    confirm: "Confirmar organización",
    cancel: "Cancelar",
  },
  "fr-FR": {
    message: "Proposition d'organisation prête. Confirmez avant toute modification.",
    messageWithCount: "Proposition d'organisation prête ({count} changements). Confirmez avant toute modification.",
    confirm: "Confirmer l'organisation",
    cancel: "Annuler",
  },
  "de-DE": {
    message: "Organisationsvorschlag bereit. Bestätigen, bevor die Bibliothek geändert wird.",
    messageWithCount: "Organisationsvorschlag bereit ({count} Änderungen). Bestätigen, bevor die Bibliothek geändert wird.",
    confirm: "Organisation bestätigen",
    cancel: "Abbrechen",
  },
  "ja-JP": {
    message: "整理案の確認待ちです。確認するまで資料庫は変わりません。",
    messageWithCount: "整理案の確認待ちです（{count} 件）。確認するまで資料庫は変わりません。",
    confirm: "整理を確定",
    cancel: "キャンセル",
  },
  "ko-KR": {
    message: "정리 제안이 준비되었습니다. 확인 후에만 자료실이 바뀝니다.",
    messageWithCount: "정리 제안이 준비되었습니다({count}개). 확인 후에만 자료실이 바뀝니다.",
    confirm: "정리 확인",
    cancel: "취소",
  },
  "pt-BR": {
    message: "Proposta de organização pronta. Confirme antes de alterar a biblioteca.",
    messageWithCount: "Proposta de organização pronta ({count} alterações). Confirme antes de alterar a biblioteca.",
    confirm: "Confirmar organização",
    cancel: "Cancelar",
  },
};

export function resolveResourceOrganizationConfirmCopy(
  language: ComposerLanguage,
): ResourceOrganizationConfirmCopy {
  return resourceOrganizationConfirmCopy[language] ?? resourceOrganizationConfirmCopy["en-US"];
}
