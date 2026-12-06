import type { ComposerLanguage } from '../../../../shared/src/types';

/**
 * Localized fallbacks for learner-visible placeholders.
 *
 * The sidecar sometimes omits a title or a label, and the host then renders a
 * placeholder in its place. Those placeholders are read by the learner, so
 * they ship per language, mirroring `DEFAULT_BOOTSTRAP_COPY`: one stable key
 * per string, every locale present, and the same `{placeholder}` interpolation.
 *
 * Terminology follows the wording already shipped in the webview copy table
 * (资源 / resource, 阶段 / stage) and in the host copy tables. The product name
 * `Trainer` stays untranslated.
 */
export const WORKBENCH_FALLBACK_COPY = {
  "resourceTitle": {
    "zh-CN": "资源",
    "en-US": "Resource",
    "es-ES": "Recurso",
    "fr-FR": "Ressource",
    "de-DE": "Ressource",
    "ja-JP": "リソース",
    "ko-KR": "리소스",
    "pt-BR": "Recurso",
  },
  "planStageTitle": {
    "zh-CN": "阶段 {index}",
    "en-US": "Stage {index}",
    "es-ES": "Etapa {index}",
    "fr-FR": "Étape {index}",
    "de-DE": "Phase {index}",
    "ja-JP": "ステージ {index}",
    "ko-KR": "단계 {index}",
    "pt-BR": "Etapa {index}",
  },
  "subplanTitle": {
    "zh-CN": "子计划 {index}",
    "en-US": "Sub-plan {index}",
    "es-ES": "Subplan {index}",
    "fr-FR": "Sous-plan {index}",
    "de-DE": "Teilplan {index}",
    "ja-JP": "サブプラン {index}",
    "ko-KR": "하위 계획 {index}",
    "pt-BR": "Subplano {index}",
  },
  "evaluationCheckLabel": {
    "zh-CN": "检查项 {index}",
    "en-US": "Check {index}",
    "es-ES": "Comprobación {index}",
    "fr-FR": "Vérification {index}",
    "de-DE": "Prüfung {index}",
    "ja-JP": "チェック {index}",
    "ko-KR": "검사 항목 {index}",
    "pt-BR": "Verificação {index}",
  },
  "projectIdeaTitle": {
    "zh-CN": "项目创意",
    "en-US": "Project idea",
    "es-ES": "Idea de proyecto",
    "fr-FR": "Idée de projet",
    "de-DE": "Projektidee",
    "ja-JP": "プロジェクトのアイデア",
    "ko-KR": "프로젝트 아이디어",
    "pt-BR": "Ideia de projeto",
  },
  "planStageObjective": {
    "zh-CN": "继续推进当前训练计划。",
    "en-US": "Keep moving the current training plan forward.",
    "es-ES": "Sigue avanzando con el plan de entrenamiento actual.",
    "fr-FR": "Continuez à faire avancer le plan d’entraînement actuel.",
    "de-DE": "Bringe den aktuellen Trainingsplan weiter.",
    "ja-JP": "現在のトレーニングプランを前に進めてください。",
    "ko-KR": "현재 훈련 계획을 계속 진행해 주세요.",
    "pt-BR": "Continue avançando o plano de treino atual.",
  },
  "taskNextActionLabel": {
    "zh-CN": "评估当前文件",
    "en-US": "Evaluate the current file",
    "es-ES": "Evaluar el archivo actual",
    "fr-FR": "Évaluer le fichier actuel",
    "de-DE": "Aktuelle Datei bewerten",
    "ja-JP": "現在のファイルを評価する",
    "ko-KR": "현재 파일 평가하기",
    "pt-BR": "Avaliar o arquivo atual",
  },
  // The headline shipped as one English sentence for every locale, so the
  // default-locale row keeps that wording verbatim and the other locales get
  // their own sentence around the same two numbers.
  "evaluationChecksPassedHeadline": {
    "zh-CN": "{passed}/{total} 项检查已通过",
    "en-US": "{passed} of {total} checks passed",
    "es-ES": "{passed} de {total} comprobaciones superadas",
    "fr-FR": "{passed} sur {total} vérifications réussies",
    "de-DE": "{passed} von {total} Prüfungen bestanden",
    "ja-JP": "{passed}/{total} チェックが合格",
    "ko-KR": "{passed}/{total} 검사 항목 통과",
    "pt-BR": "{passed} de {total} verificações aprovadas",
  },
} as const satisfies Record<string, Record<ComposerLanguage, string>>;

export type WorkbenchFallbackCopyKey = keyof typeof WORKBENCH_FALLBACK_COPY;

/**
 * Language used when a caller cannot resolve one. The zh-CN text is the
 * shipped default of this product, so legacy callers that predate the
 * language argument keep rendering exactly what they rendered before.
 */
export const WORKBENCH_FALLBACK_COPY_LANGUAGE: ComposerLanguage = "zh-CN";

export function workbenchFallbackCopy(
  language: ComposerLanguage | undefined,
  key: WorkbenchFallbackCopyKey,
  params?: Record<string, string | number>,
): string {
  const entry = WORKBENCH_FALLBACK_COPY[key];
  let text: string = entry[language ?? "en-US"] ?? entry["en-US"];
  if (params) {
    for (const [name, value] of Object.entries(params)) {
      text = text.split(`{${name}}`).join(String(value));
    }
  }
  return text;
}
