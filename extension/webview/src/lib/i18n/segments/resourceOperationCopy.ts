/** §十五: resource operation failure copy in eight languages (no zh/en binary). */

import type { ComposerLanguage } from "../../types";

/**
 * Failure copy for a resource upload or an index pass that only partly
 * finished. Both locales name the same two situations: the import left work
 * behind, and the indexer left work behind.
 */
export type ResourceOperationFailureCopy = {
  upload: string;
  index: string;
};

/** Copy for an import or an index pass that stopped before finishing. */
export const RESOURCE_OPERATION_FAILURE_COPY: Record<
  ComposerLanguage,
  ResourceOperationFailureCopy
> = {
  "zh-CN": {
    upload: "资料没有完全导入。已导入的资料仍可使用；到“资料”页刷新后重试未完成的项目。",
    index: "有些资料还没有完成整理。已完成的资料可以继续使用；刷新索引会重试其余项目。",
  },
  "en-US": {
    upload: "The import did not finish for every resource. The imported items are still available; refresh Resources to retry the rest.",
    index: "Some resources did not finish processing. The completed items are still available; refresh the index to retry the rest.",
  },
  "es-ES": {
    upload: "La importación no terminó para todos los recursos. Los elementos importados siguen disponibles; actualiza Recursos para reintentar los demás.",
    index: "Algunos recursos no terminaron de procesarse. Los elementos listos siguen disponibles; actualiza el índice para reintentar los demás.",
  },
  "fr-FR": {
    upload: "Tous les éléments n'ont pas été importés. Les éléments importés restent disponibles ; actualisez Ressources pour réessayer les autres.",
    index: "Certaines ressources n'ont pas terminé leur traitement. Les éléments prêts restent disponibles ; actualisez l'index pour réessayer les autres.",
  },
  "de-DE": {
    upload: "Nicht alle Materialien wurden importiert. Die importierten Elemente bleiben verfügbar; aktualisiere Materialien, um die anderen erneut zu versuchen.",
    index: "Einige Materialien wurden nicht fertig verarbeitet. Die fertigen Elemente bleiben verfügbar; aktualisiere den Index, um die anderen erneut zu versuchen.",
  },
  "ja-JP": {
    upload: "一部の資料の取り込みが完了しませんでした。取り込み済みの資料はそのまま使えます。資料を更新して、残りをやり直してください。",
    index: "一部の資料の整理が完了しませんでした。整理済みの資料はそのまま使えます。インデックスを更新して、残りをやり直してください。",
  },
  "ko-KR": {
    upload: "일부 자료는 가져오기가 완료되지 않았습니다. 가져온 자료는 그대로 사용할 수 있습니다. 자료를 새로 고쳐 남은 작업을 다시 시도하세요.",
    index: "일부 자료는 처리가 완료되지 않았습니다. 처리가 끝난 자료는 그대로 사용할 수 있습니다. 색인을 새로 고쳐 남은 작업을 다시 시도하세요.",
  },
  "pt-BR": {
    upload: "A importação não foi concluída para todos os recursos. Os itens importados continuam disponíveis; atualize Recursos para tentar os demais novamente.",
    index: "Alguns recursos não terminaram de ser processados. Os itens prontos continuam disponíveis; atualize o índice para tentar os demais novamente.",
  },
};

/**
 * Copy for a deletion that only partly succeeded.
 *
 * `deleted` and `failed` are the two sentences of the message. Each one
 * carries its own "{s}" plural marker, because the deleted count and the
 * failed count can differ and the marker cannot be shared between them.
 * `summary` is the optional third sentence, shown when the library summary
 * did not refresh.
 */
export type PartialResourceDeletionCopy = {
  deleted: string;
  failed: string;
  summary: string;
};

/** Copy for a deletion that only partly succeeded. */
export const PARTIAL_RESOURCE_DELETION_COPY: Record<
  ComposerLanguage,
  PartialResourceDeletionCopy
> = {
  "zh-CN": {
    deleted: "已删除 {deleted} 项资料；",
    failed: "{failed} 项未能删除。",
    summary: "资料库摘要尚未刷新，请重新打开资料库确认当前状态。",
  },
  "en-US": {
    deleted: "Deleted {deleted} resource{s}. ",
    failed: "{failed} could not be deleted. ",
    summary: "The resource summary did not refresh. Reopen Resources to verify the current state.",
  },
  "es-ES": {
    deleted: "Se eliminó {deleted} recurso{s}. ",
    failed: "No se pudo eliminar {failed} recurso{s}. ",
    summary: "El resumen de la biblioteca no se actualizó. Vuelve a abrir Recursos para comprobar el estado actual.",
  },
  "fr-FR": {
    deleted: "Suppression de {deleted} ressource{s} effectuée. ",
    failed: "Échec de la suppression de {failed} ressource{s}. ",
    summary: "Le résumé de la bibliothèque n'a pas été actualisé. Rouvrez Ressources pour vérifier l'état actuel.",
  },
  "de-DE": {
    deleted: "Gelöschte Materialien: {deleted}. ",
    failed: "Nicht gelöschte Materialien: {failed}. ",
    summary: "Die Übersicht der Bibliothek wurde nicht aktualisiert. Öffne Materialien erneut, um den aktuellen Stand zu prüfen.",
  },
  "ja-JP": {
    deleted: "{deleted} 件の資料を削除しました。",
    failed: "{failed} 件を削除できませんでした。",
    summary: "資料庫の概要が更新されていません。資料を開き直して現在の状態を確認してください。",
  },
  "ko-KR": {
    deleted: "자료 {deleted}개를 삭제했습니다. ",
    failed: "자료 {failed}개를 삭제하지 못했습니다. ",
    summary: "자료실 요약이 갱신되지 않았습니다. 자료실을 다시 열어 현재 상태를 확인하세요.",
  },
  "pt-BR": {
    deleted: "A remoção de {deleted} recurso{s} foi concluída. ",
    failed: "Não foi possível remover {failed} recurso{s}. ",
    summary: "O resumo da biblioteca não foi atualizado. Reabra Recursos para verificar o estado atual.",
  },
};

/** The counts a partly failed deletion reports. */
export type PartialResourceDeletionFailure = {
  deletedCount: number;
  failedCount: number;
  summaryRefreshFailed: boolean;
};

/** Fill one count slot and its plural marker. */
function fillCount(template: string, slot: "deleted" | "failed", count: number): string {
  return template
    .replace(`{${slot}}`, String(count))
    .replace("{s}", count === 1 ? "" : "s");
}

/**
 * The message a partly failed deletion shows, in the learner's language.
 *
 * The Latin sentences end with a period and a space so the optional summary
 * sentence joins them; the Chinese and Japanese sentences end with their own
 * full stop and take no space.
 */
export function partialResourceDeletionFailureMessage(
  { deletedCount, failedCount, summaryRefreshFailed }: PartialResourceDeletionFailure,
  language: ComposerLanguage,
): string {
  const copy = PARTIAL_RESOURCE_DELETION_COPY[language];
  const deleted = fillCount(copy.deleted, "deleted", deletedCount);
  const failed = fillCount(copy.failed, "failed", failedCount);
  const summary = summaryRefreshFailed ? copy.summary : "";
  return `${deleted}${failed}${summary}`.trim();
}

/** The upload or index failure copy for the learner's language. */
export function resourceOperationFailureCopy(
  language: ComposerLanguage,
): ResourceOperationFailureCopy {
  return RESOURCE_OPERATION_FAILURE_COPY[language];
}
