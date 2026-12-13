import { trainerCommands } from "../../../shared/src/commands";
import { normalizeTrainerCustomSkills } from "../../../shared/src/skillCatalog";
import {
  asRecord,
  mergeCanonicalUserProfile,
  normalizeGlobalUserProfile,
} from "../../../shared/src/snapshotMapper";
import { resolveCopy } from "../src/lib/i18n/copy";
import type {
  ActiveWorkbenchView,
  BootstrapData,
  ComposerLanguage,
  GlobalUserProfile,
  LearningPlan,
  PersonalMemoryItem,
  PersonalMemoryKind,
  PersonalMemoryStatus,
  PlanRuntimeStatus,
  PlanStage,
  ResourceRecord,
  TaskSpec,
  TrainerWorkspaceAdmission,
  WebviewAction,
} from "../src/lib/types";

export type BrowserPreviewBootstrap = BootstrapData & {
  hasFormalPlan?: boolean;
  activeView?: ActiveWorkbenchView;
};

export type BrowserPreviewPatch = Partial<BootstrapData> & {
  hasFormalPlan?: boolean;
};

type BrowserPreviewActionResult = {
  patch?: BrowserPreviewPatch;
  tone: "info" | "success" | "error";
  message: string;
};

type PreviewActionCopy = {
  planTitle: (goal: string) => string;
  planSummary: string;
  firstStage: string;
  firstObjective: (goal: string) => string;
  secondStage: string;
  secondObjective: (goal: string) => string;
  thirdStage: string;
  thirdObjective: (goal: string) => string;
  verification: string;
  nextAfterCurrent: string;
  generateSucceeded: string;
  planFrozen: string;
  planResumed: string;
  missingPlan: string;
  taskReady: (stage: string) => string;
  resourceOpened: (title: string) => string;
  resourcesRefreshed: (count: number) => string;
  trainingCardReady: string;
  unsupported: string;
  evaluateCurrentFileMissing: string;
  fallbackGoal: string;
  continueInCoach: string;
  localPreviewTaskConstraint: string;
};

const EN_PREVIEW_ACTION_COPY: PreviewActionCopy = {
  planTitle: (goal) => `Learning path for "${goal}"`,
  planSummary: "Start with one finishable outcome, then practice, verify, and reflect.",
  firstStage: "Define a first-week outcome",
  firstObjective: (goal) => `Write one visible outcome you can finish this week for "${goal}".`,
  secondStage: "Complete one small practice",
  secondObjective: (goal) => `Use a short practice to move "${goal}" into a state you can show.`,
  thirdStage: "Verify and reflect",
  thirdObjective: (goal) => `Verify the result for "${goal}" and record what to adjust next time.`,
  verification: "You can name the first-week outcome, how to verify it, and your available time.",
  nextAfterCurrent: "Return to Coach with the result, then shape the next step.",
  generateSucceeded: "A local preview plan was created from your current goal.",
  planFrozen: "The preview plan is frozen; normal conversation will not rewrite it.",
  planResumed: "The preview plan is editable again.",
  missingPlan: "Create a plan from your goal first.",
  taskReady: (stage) => `The current task is ready: "${stage}".`,
  resourceOpened: (title) => `Located "${title}" in the preview. Use VS Code to open the full resource.`,
  resourcesRefreshed: (count) => `Refreshed local preview status for ${count} resource${count === 1 ? "" : "s"}. Run real file indexing in VS Code.`,
  trainingCardReady: "A local demo training card is ready. It does not change the real workspace.",
  unsupported: "This browser preview action does not change real data. Continue in the VS Code sidebar.",
  evaluateCurrentFileMissing:
    "The browser preview has no current IDE file. Open the file in VS Code, then use Verify current file there.",
  fallbackGoal: "your current learning goal",
  continueInCoach: "Continue in Coach",
  localPreviewTaskConstraint: "This is a local browser-preview task and does not change a real workspace.",
};

const ZH_PREVIEW_ACTION_COPY: PreviewActionCopy = {
  planTitle: (goal) => `\u56f4\u7ed5\u201c${goal}\u201d\u7684\u5b66\u4e60\u8def\u5f84`,
  planSummary: "\u6559\u7ec3\u521a\u521a\u5148\u5b8c\u6210\u4e00\u4e2a\u53ef\u4ea4\u4ed8\u7ed3\u679c\uff0c\u518d\u7ec3\u4e60\u3001\u9a8c\u8bc1\u548c\u590d\u76d8\u3002",
  firstStage: "\u5b9a\u4e49\u7b2c\u4e00\u5468\u7ed3\u679c",
  firstObjective: (goal) => `\u4e3a\u201c${goal}\u201d\u5199\u4e0b\u672c\u5468\u80fd\u5b8c\u6210\u7684\u4e00\u4e2a\u53ef\u89c1\u7ed3\u679c\u3002`,
  secondStage: "\u5b8c\u6210\u4e00\u6b21\u5c0f\u7ec3\u4e60",
  secondObjective: (goal) => `\u7528\u4e00\u6b21\u77ed\u7ec3\u4e60\u628a\u201c${goal}\u201d\u63a8\u8fdb\u5230\u53ef\u5c55\u793a\u72b6\u6001\u3002`,
  thirdStage: "\u9a8c\u8bc1\u5e76\u590d\u76d8",
  thirdObjective: (goal) => `\u9a8c\u8bc1\u201c${goal}\u201d\u7684\u7ed3\u679c\uff0c\u5e76\u8bb0\u5f55\u4e0b\u6b21\u8981\u8c03\u6574\u7684\u5730\u65b9\u3002`,
  verification: "\u4f60\u80fd\u8bf4\u6e05\u7b2c\u4e00\u5468\u7ed3\u679c\u3001\u9a8c\u8bc1\u65b9\u5f0f\u548c\u53ef\u7528\u65f6\u95f4\u3002",
  nextAfterCurrent: "\u5e26\u7740\u7ed3\u679c\u56de\u5230 Coach\uff0c\u518d\u786e\u5b9a\u4e0b\u4e00\u6b65\u3002",
  generateSucceeded: "\u5df2\u6839\u636e\u5f53\u524d\u76ee\u6807\u521b\u5efa\u672c\u5730\u9884\u89c8\u8ba1\u5212\u3002",
  planFrozen: "\u9884\u89c8\u8ba1\u5212\u5df2\u51bb\u7ed3\uff1b\u666e\u901a\u5bf9\u8bdd\u4e0d\u4f1a\u6539\u5199\u5b83\u3002",
  planResumed: "\u9884\u89c8\u8ba1\u5212\u5df2\u6062\u590d\u53ef\u7f16\u8f91\u3002",
  missingPlan: "\u8bf7\u5148\u6839\u636e\u76ee\u6807\u521b\u5efa\u8ba1\u5212\u3002",
  taskReady: (stage) => `\u5f53\u524d\u4efb\u52a1\u5df2\u51c6\u5907\u597d\uff1a\u201c${stage}\u201d\u3002`,
  resourceOpened: (title) => `\u5df2\u5728\u9884\u89c8\u4e2d\u5b9a\u4f4d\u201c${title}\u201d\u3002\u5b8c\u6574\u8d44\u6e90\u8bf7\u5728 VS Code \u4e2d\u6253\u5f00\u3002`,
  resourcesRefreshed: (count) => `\u5df2\u5237\u65b0 ${count} \u4e2a\u8d44\u6599\u7684\u672c\u5730\u9884\u89c8\u72b6\u6001\u3002\u771f\u5b9e\u6587\u4ef6\u7d22\u5f15\u8bf7\u5728 VS Code \u4e2d\u6267\u884c\u3002`,
  trainingCardReady: "\u672c\u5730\u9884\u89c8\u8bad\u7ec3\u5361\u5df2\u51c6\u5907\u597d\uff0c\u4e0d\u4f1a\u4fee\u6539\u771f\u5b9e\u5de5\u4f5c\u533a\u3002",
  unsupported: "\u6b64\u6d4f\u89c8\u5668\u9884\u89c8\u64cd\u4f5c\u4e0d\u4f1a\u4fee\u6539\u771f\u5b9e\u6570\u636e\u3002\u8bf7\u56de\u5230 VS Code \u4fa7\u680f\u7ee7\u7eed\u3002",
  evaluateCurrentFileMissing:
    "\u6d4f\u89c8\u5668\u9884\u89c8\u4e2d\u6ca1\u6709\u5f53\u524d IDE \u6587\u4ef6\u3002\u8bf7\u5148\u5728 VS Code \u4e2d\u6253\u5f00\u8be5\u6587\u4ef6\uff0c\u518d\u5728\u90a3\u91cc\u4f7f\u7528\u201c\u9a8c\u8bc1\u5f53\u524d\u6587\u4ef6\u201d\u3002",
  fallbackGoal: "\u5f53\u524d\u5b66\u4e60\u76ee\u6807",
  continueInCoach: "\u56de\u5230 Coach",
  localPreviewTaskConstraint: "\u6d4f\u89c8\u5668\u9884\u89c8\u53ea\u66f4\u65b0\u6f14\u793a\u72b6\u6001\uff1b\u771f\u5b9e\u6587\u4ef6\u548c\u5de5\u4f5c\u533a\u64cd\u4f5c\u8bf7\u5728 VS Code \u4e2d\u5b8c\u6210\u3002",
};

const ES_PREVIEW_ACTION_COPY: PreviewActionCopy = {
  planTitle: (goal) => `Ruta de aprendizaje para "${goal}"`,
  planSummary: "Empieza con un resultado que puedas entregar y después practica, verifica y repasa.",
  firstStage: "Define un resultado de la primera semana",
  firstObjective: (goal) => `Escribe un resultado visible que puedas terminar esta semana para "${goal}".`,
  secondStage: "Completa una práctica pequeña",
  secondObjective: (goal) => `Usa una práctica breve para llevar "${goal}" a un estado que puedas mostrar.`,
  thirdStage: "Verifica y repasa",
  thirdObjective: (goal) => `Verifica el resultado de "${goal}" y anota qué ajustar la próxima vez.`,
  verification: "Puedes nombrar el resultado de la primera semana, cómo verificarlo y tu tiempo disponible.",
  nextAfterCurrent: "Vuelve al Coach con el resultado y luego define el siguiente paso.",
  generateSucceeded: "Se creó un plan de vista previa local a partir de tu objetivo actual.",
  planFrozen: "El plan de vista previa está congelado; la conversación normal no lo reescribirá.",
  planResumed: "El plan de vista previa vuelve a ser editable.",
  missingPlan: "Primero crea un plan a partir de tu objetivo.",
  taskReady: (stage) => `La tarea actual está lista: "${stage}".`,
  resourceOpened: (title) => `Se localizó "${title}" en la vista previa. Usa VS Code para abrir el recurso completo.`,
  resourcesRefreshed: (count) => `Se actualizó el estado de la vista previa local de ${count} recurso${count === 1 ? "" : "s"}. Ejecuta la indexación real de archivos en VS Code.`,
  trainingCardReady: "Una tarjeta de entrenamiento de demostración local está lista. No cambia el espacio de trabajo real.",
  unsupported: "Esta acción de la vista previa del navegador no cambia datos reales. Continúa en la barra lateral de VS Code.",
  evaluateCurrentFileMissing:
    "La vista previa del navegador no tiene ningún archivo IDE actual. Abre el archivo en VS Code y usa allí \"Verificar archivo actual\".",
  fallbackGoal: "tu objetivo de aprendizaje actual",
  continueInCoach: "Continuar en Coach",
  localPreviewTaskConstraint: "Esta es una tarea local de vista previa del navegador y no cambia un espacio de trabajo real.",
};

const FR_PREVIEW_ACTION_COPY: PreviewActionCopy = {
  planTitle: (goal) => `Parcours d’apprentissage pour « ${goal} »`,
  planSummary: "Commencez par un résultat livrable, puis entraînez-vous, vérifiez et faites le point.",
  firstStage: "Définissez un résultat pour la première semaine",
  firstObjective: (goal) => `Écrivez un résultat visible que vous puissiez terminer cette semaine pour « ${goal} ».`,
  secondStage: "Terminez un petit exercice",
  secondObjective: (goal) => `Utilisez un court exercice pour amener « ${goal} » à un état que vous puissiez montrer.`,
  thirdStage: "Vérifiez et faites le point",
  thirdObjective: (goal) => `Vérifiez le résultat de « ${goal} » et notez ce qu’il faudra ajuster la prochaine fois.`,
  verification: "Vous pouvez nommer le résultat de la première semaine, la façon de le vérifier et votre temps disponible.",
  nextAfterCurrent: "Revenez au Coach avec le résultat, puis définissez l’étape suivante.",
  generateSucceeded: "Un plan d’aperçu local a été créé à partir de votre objectif actuel.",
  planFrozen: "Le plan d’aperçu est gelé ; la conversation normale ne le réécrira pas.",
  planResumed: "Le plan d’aperçu est de nouveau modifiable.",
  missingPlan: "Créez d’abord un plan à partir de votre objectif.",
  taskReady: (stage) => `La tâche actuelle est prête : « ${stage} ».`,
  resourceOpened: (title) => `« ${title} » a été localisé dans l’aperçu. Utilisez VS Code pour ouvrir la ressource complète.`,
  resourcesRefreshed: (count) => `L’aperçu local a été actualisé pour ${count} ressource${count === 1 ? "" : "s"}. Lancez l’indexation réelle des fichiers dans VS Code.`,
  trainingCardReady: "Une carte d’entraînement de démonstration locale est prête. Elle ne modifie pas le workspace réel.",
  unsupported: "Cette action de l’aperçu navigateur ne modifie pas de données réelles. Continuez dans la barre latérale VS Code.",
  evaluateCurrentFileMissing:
    "L’aperçu navigateur n’a pas de fichier IDE actuel. Ouvrez le fichier dans VS Code, puis utilisez « Vérifier le fichier actuel » là.",
  fallbackGoal: "votre objectif d’apprentissage actuel",
  continueInCoach: "Continuer dans Coach",
  localPreviewTaskConstraint: "Il s’agit d’une tâche locale d’aperçu navigateur ; elle ne modifie pas un workspace réel.",
};

const DE_PREVIEW_ACTION_COPY: PreviewActionCopy = {
  planTitle: (goal) => `Lernpfad für „${goal}“`,
  planSummary: "Beginne mit einem abschließbaren Ergebnis und übe dann, prüfe und reflektiere.",
  firstStage: "Definiere ein Ergebnis für die erste Woche",
  firstObjective: (goal) => `Schreibe ein sichtbares Ergebnis auf, das du diese Woche für „${goal}“ abschließen kannst.`,
  secondStage: "Führe eine kurze Übung durch",
  secondObjective: (goal) => `Nutze eine kurze Übung, um „${goal}“ in einen vorzeigbaren Zustand zu bringen.`,
  thirdStage: "Prüfe und reflektiere",
  thirdObjective: (goal) => `Prüfe das Ergebnis für „${goal}“ und halte fest, was du beim nächsten Mal anpassen musst.`,
  verification: "Du kannst das Ergebnis der ersten Woche, die Art der Prüfung und deine verfügbare Zeit benennen.",
  nextAfterCurrent: "Bringe das Ergebnis zum Coach zurück und plane dann den nächsten Schritt.",
  generateSucceeded: "Aus deinem aktuellen Ziel wurde ein lokaler Vorschau-Plan erstellt.",
  planFrozen: "Der Vorschau-Plan ist eingefroren; normale Gespräche überschreiben ihn nicht.",
  planResumed: "Der Vorschau-Plan ist wieder bearbeitbar.",
  missingPlan: "Erstelle zuerst einen Plan aus deinem Ziel.",
  taskReady: (stage) => `Die aktuelle Aufgabe ist bereit: „${stage}“.`,
  resourceOpened: (title) => `„${title}“ wurde in der Vorschau gefunden. Öffne die vollständige Ressource in VS Code.`,
  resourcesRefreshed: (count) => `Der Status der lokalen Vorschau wurde für ${count} Ressource${count === 1 ? "" : "n"} aktualisiert. Führe die echte Dateiindexierung in VS Code aus.`,
  trainingCardReady: "Eine lokale Demo-Trainingskarte ist bereit. Sie ändert den echten Workspace nicht.",
  unsupported: "Diese Aktion der Browser-Vorschau ändert keine echten Daten. Mach in der VS Code-Seitenleiste weiter.",
  evaluateCurrentFileMissing:
    "Die Browser-Vorschau hat keine aktuelle IDE-Datei. Öffne die Datei in VS Code und nutze dort „Aktuelle Datei prüfen“.",
  fallbackGoal: "dein aktuelles Lernziel",
  continueInCoach: "Im Coach fortfahren",
  localPreviewTaskConstraint: "Dies ist eine lokale Aufgabe der Browser-Vorschau und ändert keinen echten Workspace.",
};

const JA_PREVIEW_ACTION_COPY: PreviewActionCopy = {
  planTitle: (goal) => `「${goal}」の学習の道筋`,
  planSummary: "まずは達成できる結果を 1 つ定め、そのあと練習・検証・復習を行います。",
  firstStage: "1 週目の成果を定める",
  firstObjective: (goal) => `「${goal}」のために今週中に達成できる目に見える成果を 1 つ書き出します。`,
  secondStage: "短い練習を 1 回終える",
  secondObjective: (goal) => `短い練習で「${goal}」を示せる状態まで進めます。`,
  thirdStage: "検証して復習する",
  thirdObjective: (goal) => `「${goal}」の結果を検証し、次回調整する内容を記録します。`,
  verification: "1 週目の成果、確認方法、使える時間を説明できます。",
  nextAfterCurrent: "結果を Coach に戻して、次のステップを組み立てます。",
  generateSucceeded: "現在の目標からローカルプレビューの計画を作成しました。",
  planFrozen: "プレビューの計画は凍結済みです。通常の会話では書き換えられません。",
  planResumed: "プレビューの計画を再び編集できます。",
  missingPlan: "まず目標から計画を作成してください。",
  taskReady: (stage) => `現在のタスクの準備ができました：「${stage}」。`,
  resourceOpened: (title) => `プレビューで「${title}」を見つけました。完全な資料は VS Code で開いてください。`,
  resourcesRefreshed: (count) => `ローカルプレビューの状態を ${count} 件分更新しました。実際のファイル索引付けは VS Code で実行してください。`,
  trainingCardReady: "ローカルのデモ訓練カードの準備ができました。実際のワークスペースは変更しません。",
  unsupported: "このブラウザプレビューの操作は実際のデータを変更しません。VS Code のサイドバーで続けてください。",
  evaluateCurrentFileMissing:
    "ブラウザプレビューには現在の IDE ファイルがありません。先に VS Code でそのファイルを開いてから、そこで「現在のファイルを検証」を使ってください。",
  fallbackGoal: "現在の学習目標",
  continueInCoach: "Coach で続ける",
  localPreviewTaskConstraint: "これはブラウザプレビューのローカルタスクであり、実際のワークスペースは変更しません。",
};

const KO_PREVIEW_ACTION_COPY: PreviewActionCopy = {
  planTitle: (goal) => `“${goal}”의 학습 경로`,
  planSummary: "먼저 달성할 수 있는 결과를 하나 정하고, 그다음 연습하고 검증하고 복습합니다.",
  firstStage: "첫째 주 목표 정하기",
  firstObjective: (goal) => `“${goal}”을(를) 위해 이번 주에 끝낼 수 있는 눈에 보이는 결과 하나를 적으세요.`,
  secondStage: "짧은 연습 하나 마치기",
  secondObjective: (goal) => `짧은 연습으로 “${goal}”을(를) 보여 줄 수 있는 상태까지 끌어올립니다.`,
  thirdStage: "검증하고 복습하기",
  thirdObjective: (goal) => `“${goal}”의 결과를 검증하고 다음에 조정할 내용을 기록하세요.`,
  verification: "첫째 주의 성과, 검증 방법, 가능한 시간을 설명할 수 있습니다.",
  nextAfterCurrent: "결과를 Coach에게 가져가 다음 단계를 정합니다.",
  generateSucceeded: "현재 목표에서 로컬 미리보기 계획을 만들었습니다.",
  planFrozen: "미리보기 계획이 동결되어 있습니다. 일반 대화에서는 다시 작성되지 않습니다.",
  planResumed: "미리보기 계획을 다시 편집할 수 있습니다.",
  missingPlan: "먼저 목표에서 계획을 만드세요.",
  taskReady: (stage) => `현재 작업이 준비되었습니다: “${stage}”.`,
  resourceOpened: (title) => `미리보기에서 “${title}”을(를) 찾았습니다. 전체 자료는 VS Code에서 여세요.`,
  resourcesRefreshed: (count) => `로컬 미리보기 상태 ${count}개를 갱신했습니다. 실제 파일 인덱싱은 VS Code에서 실행하세요.`,
  trainingCardReady: "로컬 데모 훈련 카드가 준비되었습니다. 실제 워크스페이스는 변경되지 않습니다.",
  unsupported: "이 브라우저 미리보기 작업은 실제 데이터를 변경하지 않습니다. VS Code 사이드바에서 계속하세요.",
  evaluateCurrentFileMissing:
    "브라우저 미리보기에 현재 IDE 파일이 없습니다. 먼저 VS Code에서 그 파일을 연 다음, 그곳에서 “현재 파일 검증”을 사용하세요.",
  fallbackGoal: "현재 학습 목표",
  continueInCoach: "Coach에서 계속하기",
  localPreviewTaskConstraint: "이것은 브라우저 미리보기의 로컬 작업이며 실제 워크스페이스를 변경하지 않습니다.",
};

const PT_PREVIEW_ACTION_COPY: PreviewActionCopy = {
  planTitle: (goal) => `Trilha de aprendizagem para "${goal}"`,
  planSummary: "Comece com um resultado que você consiga entregar e depois pratique, verifique e reflita.",
  firstStage: "Defina um resultado da primeira semana",
  firstObjective: (goal) => `Escreva um resultado visível que você consiga concluir nesta semana para "${goal}".`,
  secondStage: "Complete uma prática curta",
  secondObjective: (goal) => `Use uma prática curta para levar "${goal}" a um estado que você consiga mostrar.`,
  thirdStage: "Verifique e reflita",
  thirdObjective: (goal) => `Verifique o resultado de "${goal}" e anote o que ajustar na próxima vez.`,
  verification: "Você consegue nomear o resultado da primeira semana, como verificá-lo e seu tempo disponível.",
  nextAfterCurrent: "Volte ao Coach com o resultado e então defina o próximo passo.",
  generateSucceeded: "Um plano de pré-visualização local foi criado a partir do seu objetivo atual.",
  planFrozen: "O plano de pré-visualização está congelado; a conversa normal não o reescreve.",
  planResumed: "O plano de pré-visualização voltou a ser editável.",
  missingPlan: "Primeiro crie um plano a partir do seu objetivo.",
  taskReady: (stage) => `A tarefa atual está pronta: "${stage}".`,
  resourceOpened: (title) => `"${title}" foi localizado na pré-visualização. Use o VS Code para abrir o recurso completo.`,
  resourcesRefreshed: (count) => `O status da pré-visualização local foi atualizado para ${count} recurso${count === 1 ? "" : "s"}. Execute a indexação real de arquivos no VS Code.`,
  trainingCardReady: "Um cartão de treino de demonstração local está pronto. Ele não altera o workspace real.",
  unsupported: "Esta ação da pré-visualização no navegador não altera dados reais. Continue na barra lateral do VS Code.",
  evaluateCurrentFileMissing:
    "A pré-visualização no navegador não tem arquivo IDE atual. Abra o arquivo no VS Code e use \"Verificar arquivo atual\" lá.",
  fallbackGoal: "seu objetivo de aprendizagem atual",
  continueInCoach: "Continuar no Coach",
  localPreviewTaskConstraint: "Esta é uma tarefa local de pré-visualização no navegador e não altera um workspace real.",
};

const PREVIEW_ACTION_COPY: Record<ComposerLanguage, PreviewActionCopy> = {
  "zh-CN": ZH_PREVIEW_ACTION_COPY,
  "en-US": EN_PREVIEW_ACTION_COPY,
  "es-ES": ES_PREVIEW_ACTION_COPY,
  "fr-FR": FR_PREVIEW_ACTION_COPY,
  "de-DE": DE_PREVIEW_ACTION_COPY,
  "ja-JP": JA_PREVIEW_ACTION_COPY,
  "ko-KR": KO_PREVIEW_ACTION_COPY,
  "pt-BR": PT_PREVIEW_ACTION_COPY,
};

function copyFor(language: ComposerLanguage): PreviewActionCopy {
  return PREVIEW_ACTION_COPY[language] ?? PREVIEW_ACTION_COPY["en-US"];
}

/**
 * Learner-visible result copy for browser-preview actions (§十五). Every
 * `message` / `detail` / `summary` the preview returns is rendered to the
 * learner, so it is localized here instead of being hardcoded in English.
 *
 * `en-US` is the byte-for-byte source of truth for the previous hardcoded
 * English wording; every other locale mirrors its structure and tone
 * ("this is a local browser-preview simulation, real data is untouched").
 */
type PreviewResultCopy = {
  simulationPrefix: string;
  localFixtureOnlySuffix: string;
  refreshedCoachingState: string;
  savedCoachingProfile: string;
  savedPersonalSkills: string;
  memoryContentRequired: string;
  savedPersonalMemory: string;
  memoryItemIdRequired: string;
  updatedPersonalMemory: string;
  savedSoul: string;
  markCandidateImportant: (important: boolean) => string;
  setCandidatePriority: (priority: number) => string;
  mergeDuplicateCandidates: string;
  reviewCandidateLibrary: string;
  localTrainingStateOnly: string;
  candidateDecisionRecorded: string;
  candidateDecisionMessage: string;
  moveCardToStatus: (status: string) => string;
  nextLocalStatus: string;
  reasonDetail: (reason: string) => string;
  cardMovedForward: string;
  cardStatusUpdatedMessage: string;
  flashcardAnswerSummary: string;
  flashcardAnswerDetail: string;
  flashcardAnswerCaptured: (answer: string) => string;
  flashcardAnswerReady: string;
  flashcardAnswerMessage: string;
  practiceReturnSummary: string;
  practiceReturnDetail: (summary: string) => string;
  practiceReturnSignalOnly: string;
  practiceVerifiedLocally: string;
  returnPracticeResultToCoach: string;
  practiceReturnMessage: string;
  reflectionSummary: string;
  reflectionCaptured: (reflection: string) => string;
  reflectionStepOnly: string;
  reflectionReady: string;
  reflectionMessage: string;
  localHandoffSummary: string;
  noRealWorkspaceHandoff: string;
  localReturnCompleted: (handoffId: string) => string;
  returnCompletedMessage: string;
  evidenceQueueSummary: string;
  evidenceQueueDetail: string;
  evidenceQueueAdvanced: string;
  evidenceQueuedLocally: string;
  evidenceQueuedMessage: string;
};

const EN_PREVIEW_RESULT_COPY: PreviewResultCopy = {
  simulationPrefix: "Browser-preview simulation: ",
  localFixtureOnlySuffix: " This only updates the local browser-preview fixture.",
  refreshedCoachingState: "Refreshed personal coaching state.",
  savedCoachingProfile: "Saved coaching profile.",
  savedPersonalSkills: "Saved personal skills.",
  memoryContentRequired: "Memory content is required.",
  savedPersonalMemory: "Saved personal memory.",
  memoryItemIdRequired: "Memory item id is required.",
  updatedPersonalMemory: "Updated personal memory.",
  savedSoul: "Saved SOUL.md.",
  markCandidateImportant: (important) =>
    `Mark the candidate card ${important ? "important" : "not important"}.`,
  setCandidatePriority: (priority) => `Set the candidate card priority to ${priority}.`,
  mergeDuplicateCandidates: "Merge the duplicate candidate cards.",
  reviewCandidateLibrary: "Review the candidate card library.",
  localTrainingStateOnly: "The browser preview only updates its local training state.",
  candidateDecisionRecorded: "The local candidate card decision was recorded in the preview.",
  candidateDecisionMessage:
    "Browser-preview simulation: the candidate decision was recorded locally without touching a real workspace.",
  moveCardToStatus: (status) => `Move the training card to ${status}.`,
  nextLocalStatus: "the next local status",
  reasonDetail: (reason) => `Reason: ${reason}.`,
  cardMovedForward: "The local card moved forward in the preview training flow.",
  cardStatusUpdatedMessage:
    "Browser-preview simulation: card status updated locally without touching a real workspace.",
  flashcardAnswerSummary: "Record the flashcard answer in the local preview.",
  flashcardAnswerDetail:
    "The browser preview did not call a real provider or update a real workspace.",
  flashcardAnswerCaptured: (answer) =>
    answer ? `Flashcard answer captured locally: ${answer}` : "Flashcard answer captured locally.",
  flashcardAnswerReady: "The local flashcard answer is ready to return to Coach.",
  flashcardAnswerMessage: "Browser-preview simulation: flashcard answer recorded locally.",
  practiceReturnSummary: "Return the verified practice result from the local preview.",
  practiceReturnDetail: (summary) => `Practice return summary: ${summary}`,
  practiceReturnSignalOnly: "The browser preview only records the local return signal.",
  practiceVerifiedLocally: "Browser-preview practice result verified locally.",
  returnPracticeResultToCoach: "Return the practice result to Coach.",
  practiceReturnMessage: "Browser-preview simulation: practice return recorded locally.",
  reflectionSummary: "Record the reflection step in the local preview.",
  reflectionCaptured: (reflection) =>
    reflection ? `Reflection captured locally: ${reflection}` : "Reflection captured locally.",
  reflectionStepOnly: "The browser preview only records a local reflection step.",
  reflectionReady: "The local reflection step is ready to complete the return to Coach.",
  reflectionMessage: "Browser-preview simulation: reflection recorded locally.",
  localHandoffSummary: "Return the local training handoff to Coach.",
  noRealWorkspaceHandoff: "The browser preview did not hand anything back to a real workspace.",
  localReturnCompleted: (handoffId) =>
    handoffId
      ? `Local return completed for ${handoffId}.`
      : "The local return completed in the preview fixture.",
  returnCompletedMessage: "Browser-preview simulation: return completed locally.",
  evidenceQueueSummary: "Queue evidence in the local browser preview.",
  evidenceQueueDetail:
    "The browser preview only updates a local evidence queue and does not create real evidence records.",
  evidenceQueueAdvanced: "The local evidence queue advanced in the preview fixture.",
  evidenceQueuedLocally: "Browser-preview evidence queued locally.",
  evidenceQueuedMessage:
    "Browser-preview simulation: evidence queued locally without creating a real evidence record.",
};

const ZH_PREVIEW_RESULT_COPY: PreviewResultCopy = {
  simulationPrefix: "浏览器预览模拟：",
  localFixtureOnlySuffix: " 这只会更新本地浏览器预览的演示数据。",
  refreshedCoachingState: "已刷新个人学习上下文。",
  savedCoachingProfile: "已保存你的教练档案。",
  savedPersonalSkills: "已保存全局自定义技能。",
  memoryContentRequired: "请填写记忆内容。",
  savedPersonalMemory: "已添加个人记忆。",
  memoryItemIdRequired: "缺少个人记忆条目的 ID。",
  updatedPersonalMemory: "已更新个人记忆。",
  savedSoul: "已保存 SOUL.md。",
  markCandidateImportant: (important) =>
    important ? "将候选卡标记为重要。" : "取消候选卡的重要标记。",
  setCandidatePriority: (priority) => `将候选卡的优先级设为 ${priority}。`,
  mergeDuplicateCandidates: "合并重复的候选卡。",
  reviewCandidateLibrary: "查看候选卡列表。",
  localTrainingStateOnly: "浏览器预览只更新它本地的训练状态。",
  candidateDecisionRecorded: "本地候选卡的决定已记录在预览中。",
  candidateDecisionMessage: "浏览器预览模拟：候选卡的决定已在本地记录，没有改动真实工作区。",
  moveCardToStatus: (status) => `将训练卡移到“${status}”。`,
  nextLocalStatus: "下一个本地状态",
  reasonDetail: (reason) => `原因：“${reason}”。`,
  cardMovedForward: "本地卡片在预览的训练流程中向前推进了。",
  cardStatusUpdatedMessage: "浏览器预览模拟：卡片状态已在本地更新，没有改动真实工作区。",
  flashcardAnswerSummary: "在本地预览中记录闪卡答案。",
  flashcardAnswerDetail: "浏览器预览没有调用真实 provider，也没有更新真实工作区。",
  flashcardAnswerCaptured: (answer) =>
    answer ? `闪卡答案已在本地记录：“${answer}”` : "闪卡答案已在本地记录。",
  flashcardAnswerReady: "本地闪卡答案已准备好带回 Coach。",
  flashcardAnswerMessage: "浏览器预览模拟：闪卡答案已在本地记录。",
  practiceReturnSummary: "从本地预览带回已验证的练习结果。",
  practiceReturnDetail: (summary) => `练习回传摘要：“${summary}”`,
  practiceReturnSignalOnly: "浏览器预览只记录本地的回传信号。",
  practiceVerifiedLocally: "浏览器预览已在本地验证练习结果。",
  returnPracticeResultToCoach: "把练习结果带回 Coach。",
  practiceReturnMessage: "浏览器预览模拟：练习回传已在本地记录。",
  reflectionSummary: "在本地预览中记录复盘步骤。",
  reflectionCaptured: (reflection) =>
    reflection ? `复盘已在本地记录：“${reflection}”` : "复盘已在本地记录。",
  reflectionStepOnly: "浏览器预览只记录一个本地复盘步骤。",
  reflectionReady: "本地复盘步骤已准备好完成回到 Coach 的流程。",
  reflectionMessage: "浏览器预览模拟：复盘已在本地记录。",
  localHandoffSummary: "把本地训练交接带回 Coach。",
  noRealWorkspaceHandoff: "浏览器预览没有把任何内容交回真实工作区。",
  localReturnCompleted: (handoffId) =>
    handoffId ? `本地回传已完成：“${handoffId}”。` : "本地回传已在预览的演示数据中完成。",
  returnCompletedMessage: "浏览器预览模拟：回传已在本地完成。",
  evidenceQueueSummary: "在本地浏览器预览中为证据排队。",
  evidenceQueueDetail: "浏览器预览只更新本地证据队列，不会创建真实的证据记录。",
  evidenceQueueAdvanced: "本地证据队列在预览的演示数据中向前推进了。",
  evidenceQueuedLocally: "浏览器预览的证据已在本地排队。",
  evidenceQueuedMessage: "浏览器预览模拟：证据已在本地排队，没有创建真实的证据记录。",
};

const ES_PREVIEW_RESULT_COPY: PreviewResultCopy = {
  simulationPrefix: "Simulación de la vista previa del navegador: ",
  localFixtureOnlySuffix:
    " Esto solo actualiza los datos de demostración de la vista previa local del navegador.",
  refreshedCoachingState: "Se actualizó tu contexto personal de aprendizaje.",
  savedCoachingProfile: "Se guardó tu perfil de coach.",
  savedPersonalSkills: "Se guardaron tus skills globales personalizadas.",
  memoryContentRequired: "El contenido de la memoria es obligatorio.",
  savedPersonalMemory: "Se guardó la memoria personal.",
  memoryItemIdRequired: "Falta el ID del elemento de memoria.",
  updatedPersonalMemory: "Se actualizó la memoria personal.",
  savedSoul: "Se guardó SOUL.md.",
  markCandidateImportant: (important) =>
    important
      ? "Marcas la tarjeta candidata como importante."
      : "Quitas la importancia de la tarjeta candidata.",
  setCandidatePriority: (priority) => `Pones la prioridad de la tarjeta candidata en ${priority}.`,
  mergeDuplicateCandidates: "Fusionas las tarjetas candidatas duplicadas.",
  reviewCandidateLibrary: "Revisas la lista de tarjetas candidatas.",
  localTrainingStateOnly: "La vista previa del navegador solo actualiza su estado de entrenamiento local.",
  candidateDecisionRecorded: "La decisión sobre la tarjeta candidata local quedó registrada en la vista previa.",
  candidateDecisionMessage:
    "Simulación de la vista previa del navegador: la decisión sobre la tarjeta candidata quedó registrada localmente, sin tocar un workspace real.",
  moveCardToStatus: (status) => `Mueves la tarjeta de entrenamiento a "${status}".`,
  nextLocalStatus: "el siguiente estado local",
  reasonDetail: (reason) => `Motivo: "${reason}".`,
  cardMovedForward: "La tarjeta local avanzó en el flujo de entrenamiento de la vista previa.",
  cardStatusUpdatedMessage:
    "Simulación de la vista previa del navegador: el estado de la tarjeta se actualizó localmente, sin tocar un workspace real.",
  flashcardAnswerSummary: "Registras la respuesta de la tarjeta flash en la vista previa local.",
  flashcardAnswerDetail:
    "La vista previa del navegador no llamó a ningún provider real ni actualizó un workspace real.",
  flashcardAnswerCaptured: (answer) =>
    answer
      ? `Respuesta de la tarjeta flash capturada localmente: "${answer}"`
      : "Respuesta de la tarjeta flash capturada localmente.",
  flashcardAnswerReady: "La respuesta local de la tarjeta flash está lista para volver al Coach.",
  flashcardAnswerMessage:
    "Simulación de la vista previa del navegador: la respuesta de la tarjeta flash quedó registrada localmente.",
  practiceReturnSummary: "Devuelves el resultado verificado del ejercicio desde la vista previa local.",
  practiceReturnDetail: (summary) => `Resumen del retorno del ejercicio: "${summary}"`,
  practiceReturnSignalOnly: "La vista previa del navegador solo registra la señal local de retorno.",
  practiceVerifiedLocally: "El resultado del ejercicio de la vista previa del navegador se verificó localmente.",
  returnPracticeResultToCoach: "Devuelves el resultado del ejercicio al Coach.",
  practiceReturnMessage:
    "Simulación de la vista previa del navegador: el retorno del ejercicio quedó registrado localmente.",
  reflectionSummary: "Registras el paso de reflexión en la vista previa local.",
  reflectionCaptured: (reflection) =>
    reflection
      ? `Reflexión capturada localmente: "${reflection}"`
      : "Reflexión capturada localmente.",
  reflectionStepOnly: "La vista previa del navegador solo registra un paso local de reflexión.",
  reflectionReady: "El paso local de reflexión está listo para completar el retorno al Coach.",
  reflectionMessage:
    "Simulación de la vista previa del navegador: la reflexión quedó registrada localmente.",
  localHandoffSummary: "Devuelves la entrega local de entrenamiento al Coach.",
  noRealWorkspaceHandoff: "La vista previa del navegador no devolvió nada a un workspace real.",
  localReturnCompleted: (handoffId) =>
    handoffId
      ? `Retorno local completado para "${handoffId}".`
      : "El retorno local se completó en los datos de demostración de la vista previa.",
  returnCompletedMessage:
    "Simulación de la vista previa del navegador: el retorno se completó localmente.",
  evidenceQueueSummary: "Encolas evidencia en la vista previa local del navegador.",
  evidenceQueueDetail:
    "La vista previa del navegador solo actualiza una cola local de evidencia y no crea registros de evidencia reales.",
  evidenceQueueAdvanced: "La cola local de evidencia avanzó en los datos de demostración de la vista previa.",
  evidenceQueuedLocally: "Evidencia de la vista previa del navegador encolada localmente.",
  evidenceQueuedMessage:
    "Simulación de la vista previa del navegador: la evidencia quedó encolada localmente sin crear un registro de evidencia real.",
};

const FR_PREVIEW_RESULT_COPY: PreviewResultCopy = {
  simulationPrefix: "Simulation de l’aperçu navigateur : ",
  localFixtureOnlySuffix:
    " Ceci met uniquement à jour les données de démonstration de l’aperçu local du navigateur.",
  refreshedCoachingState: "Votre contexte d’apprentissage personnel a été actualisé.",
  savedCoachingProfile: "Votre profil de coach a été enregistré.",
  savedPersonalSkills: "Vos skills globales personnalisées ont été enregistrées.",
  memoryContentRequired: "Le contenu de la mémoire est obligatoire.",
  savedPersonalMemory: "La mémoire personnelle a été enregistrée.",
  memoryItemIdRequired: "L’identifiant de l’élément de mémoire est obligatoire.",
  updatedPersonalMemory: "La mémoire personnelle a été mise à jour.",
  savedSoul: "SOUL.md a été enregistré.",
  markCandidateImportant: (important) =>
    important
      ? "Vous marquez la carte candidate comme importante."
      : "Vous retirez l’importance de la carte candidate.",
  setCandidatePriority: (priority) => `Vous réglez la priorité de la carte candidate sur ${priority}.`,
  mergeDuplicateCandidates: "Vous fusionnez les cartes candidates en double.",
  reviewCandidateLibrary: "Vous consultez la liste des cartes candidates.",
  localTrainingStateOnly: "L’aperçu navigateur met uniquement à jour son état d’entraînement local.",
  candidateDecisionRecorded: "La décision sur la carte candidate locale a été enregistrée dans l’aperçu.",
  candidateDecisionMessage:
    "Simulation de l’aperçu navigateur : la décision sur la carte candidate a été enregistrée localement, sans toucher un workspace réel.",
  moveCardToStatus: (status) => `Vous déplacez la carte d’entraînement vers « ${status} ».`,
  nextLocalStatus: "le statut local suivant",
  reasonDetail: (reason) => `Motif : « ${reason} ».`,
  cardMovedForward: "La carte locale a avancé dans le flux d’entraînement de l’aperçu.",
  cardStatusUpdatedMessage:
    "Simulation de l’aperçu navigateur : le statut de la carte a été mis à jour localement, sans toucher un workspace réel.",
  flashcardAnswerSummary: "Vous enregistrez la réponse de la carte flash dans l’aperçu local.",
  flashcardAnswerDetail:
    "L’aperçu navigateur n’a appelé aucun provider réel ni mis à jour un workspace réel.",
  flashcardAnswerCaptured: (answer) =>
    answer
      ? `Réponse de la carte flash capturée localement : « ${answer} »`
      : "Réponse de la carte flash capturée localement.",
  flashcardAnswerReady: "La réponse locale de la carte flash est prête à revenir au Coach.",
  flashcardAnswerMessage:
    "Simulation de l’aperçu navigateur : la réponse de la carte flash a été enregistrée localement.",
  practiceReturnSummary: "Vous ramenez le résultat vérifié de l’exercice depuis l’aperçu local.",
  practiceReturnDetail: (summary) => `Résumé du retour d’exercice : « ${summary} »`,
  practiceReturnSignalOnly: "L’aperçu navigateur enregistre uniquement le signal de retour local.",
  practiceVerifiedLocally: "Le résultat d’exercice de l’aperçu navigateur a été vérifié localement.",
  returnPracticeResultToCoach: "Vous ramenez le résultat de l’exercice au Coach.",
  practiceReturnMessage:
    "Simulation de l’aperçu navigateur : le retour d’exercice a été enregistré localement.",
  reflectionSummary: "Vous enregistrez l’étape de réflexion dans l’aperçu local.",
  reflectionCaptured: (reflection) =>
    reflection
      ? `Réflexion capturée localement : « ${reflection} »`
      : "Réflexion capturée localement.",
  reflectionStepOnly: "L’aperçu navigateur enregistre uniquement une étape de réflexion locale.",
  reflectionReady: "L’étape de réflexion locale est prête à terminer le retour au Coach.",
  reflectionMessage:
    "Simulation de l’aperçu navigateur : la réflexion a été enregistrée localement.",
  localHandoffSummary: "Vous ramenez le transfert local d’entraînement au Coach.",
  noRealWorkspaceHandoff: "L’aperçu navigateur n’a rien renvoyé à un workspace réel.",
  localReturnCompleted: (handoffId) =>
    handoffId
      ? `Retour local terminé pour « ${handoffId} ».`
      : "Le retour local s’est terminé dans les données de démonstration de l’aperçu.",
  returnCompletedMessage:
    "Simulation de l’aperçu navigateur : le retour s’est terminé localement.",
  evidenceQueueSummary: "Vous mettez les preuves en file dans l’aperçu local du navigateur.",
  evidenceQueueDetail:
    "L’aperçu navigateur met uniquement à jour une file de preuves locale et ne crée pas de vrai enregistrement de preuve.",
  evidenceQueueAdvanced: "La file de preuves locale a avancé dans les données de démonstration de l’aperçu.",
  evidenceQueuedLocally: "Preuve de l’aperçu navigateur mise en file localement.",
  evidenceQueuedMessage:
    "Simulation de l’aperçu navigateur : la preuve a été mise en file localement, sans créer de vrai enregistrement de preuve.",
};

const DE_PREVIEW_RESULT_COPY: PreviewResultCopy = {
  simulationPrefix: "Browser-Vorschau-Simulation: ",
  localFixtureOnlySuffix:
    " Das aktualisiert nur die lokalen Demo-Daten der Browser-Vorschau.",
  refreshedCoachingState: "Dein persönlicher Lernkontext wurde aktualisiert.",
  savedCoachingProfile: "Dein Coach-Profil wurde gespeichert.",
  savedPersonalSkills: "Deine globalen eigenen Skills wurden gespeichert.",
  memoryContentRequired: "Der Inhalt der Erinnerung ist erforderlich.",
  savedPersonalMemory: "Die persönliche Erinnerung wurde gespeichert.",
  memoryItemIdRequired: "Die ID des Erinnerungseintrags fehlt.",
  updatedPersonalMemory: "Die persönliche Erinnerung wurde aktualisiert.",
  savedSoul: "SOUL.md wurde gespeichert.",
  markCandidateImportant: (important) =>
    important
      ? "Du markierst die Kandidatenkarte als wichtig."
      : "Du entfernst die Wichtig-Markierung der Kandidatenkarte.",
  setCandidatePriority: (priority) => `Du setzt die Priorität der Kandidatenkarte auf ${priority}.`,
  mergeDuplicateCandidates: "Du führst die doppelten Kandidatenkarten zusammen.",
  reviewCandidateLibrary: "Du siehst dir die Liste der Kandidatenkarten an.",
  localTrainingStateOnly: "Die Browser-Vorschau aktualisiert nur ihren lokalen Trainingszustand.",
  candidateDecisionRecorded: "Die Entscheidung zur lokalen Kandidatenkarte wurde in der Vorschau festgehalten.",
  candidateDecisionMessage:
    "Browser-Vorschau-Simulation: Die Entscheidung zur Kandidatenkarte wurde lokal festgehalten, ohne einen echten Workspace zu berühren.",
  moveCardToStatus: (status) => `Du verschiebst die Trainingskarte auf „${status}“.`,
  nextLocalStatus: "den nächsten lokalen Status",
  reasonDetail: (reason) => `Grund: „${reason}“.`,
  cardMovedForward: "Die lokale Karte ist im Trainingsablauf der Vorschau vorgerückt.",
  cardStatusUpdatedMessage:
    "Browser-Vorschau-Simulation: Der Kartenstatus wurde lokal aktualisiert, ohne einen echten Workspace zu berühren.",
  flashcardAnswerSummary: "Du trägst die Antwort der Lernkarte in der lokalen Vorschau ein.",
  flashcardAnswerDetail:
    "Die Browser-Vorschau hat keinen echten Provider aufgerufen und keinen echten Workspace aktualisiert.",
  flashcardAnswerCaptured: (answer) =>
    answer
      ? `Antwort der Lernkarte lokal erfasst: „${answer}“`
      : "Antwort der Lernkarte lokal erfasst.",
  flashcardAnswerReady: "Die lokale Antwort der Lernkarte ist bereit, zum Coach zurückzukehren.",
  flashcardAnswerMessage:
    "Browser-Vorschau-Simulation: Die Antwort der Lernkarte wurde lokal festgehalten.",
  practiceReturnSummary: "Du bringst das verifizierte Übungsergebnis aus der lokalen Vorschau zurück.",
  practiceReturnDetail: (summary) => `Zusammenfassung der Übungsrückgabe: „${summary}“`,
  practiceReturnSignalOnly: "Die Browser-Vorschau hält nur das lokale Rückgabesignal fest.",
  practiceVerifiedLocally: "Das Übungsergebnis der Browser-Vorschau wurde lokal verifiziert.",
  returnPracticeResultToCoach: "Du bringst das Übungsergebnis zum Coach zurück.",
  practiceReturnMessage:
    "Browser-Vorschau-Simulation: Die Übungsrückgabe wurde lokal festgehalten.",
  reflectionSummary: "Du hältst den Reflexionsschritt in der lokalen Vorschau fest.",
  reflectionCaptured: (reflection) =>
    reflection
      ? `Reflexion lokal erfasst: „${reflection}“`
      : "Reflexion lokal erfasst.",
  reflectionStepOnly: "Die Browser-Vorschau hält nur einen lokalen Reflexionsschritt fest.",
  reflectionReady: "Der lokale Reflexionsschritt ist bereit, die Rückgabe an den Coach abzuschließen.",
  reflectionMessage:
    "Browser-Vorschau-Simulation: Die Reflexion wurde lokal festgehalten.",
  localHandoffSummary: "Du bringst die lokale Trainingsübergabe zum Coach zurück.",
  noRealWorkspaceHandoff: "Die Browser-Vorschau hat nichts an einen echten Workspace zurückgegeben.",
  localReturnCompleted: (handoffId) =>
    handoffId
      ? `Lokale Rückgabe abgeschlossen für „${handoffId}“.`
      : "Die lokale Rückgabe wurde in den Demo-Daten der Vorschau abgeschlossen.",
  returnCompletedMessage:
    "Browser-Vorschau-Simulation: Die Rückgabe wurde lokal abgeschlossen.",
  evidenceQueueSummary: "Du stellst Nachweise in der lokalen Browser-Vorschau ein.",
  evidenceQueueDetail:
    "Die Browser-Vorschau aktualisiert nur eine lokale Nachweiswarteschlange und legt keine echten Nachweiseinträge an.",
  evidenceQueueAdvanced: "Die lokale Nachweiswarteschlange ist in den Demo-Daten der Vorschau vorgerückt.",
  evidenceQueuedLocally: "Nachweis der Browser-Vorschau lokal eingereiht.",
  evidenceQueuedMessage:
    "Browser-Vorschau-Simulation: Der Nachweis wurde lokal eingereiht, ohne einen echten Nachweiseintrag anzulegen.",
};

const JA_PREVIEW_RESULT_COPY: PreviewResultCopy = {
  simulationPrefix: "ブラウザプレビューのシミュレーション: ",
  localFixtureOnlySuffix:
    " ローカルのブラウザプレビューのデモデータだけを更新します。",
  refreshedCoachingState: "個人の学習コンテキストを更新しました。",
  savedCoachingProfile: "コーチのプロフィールを保存しました。",
  savedPersonalSkills: "グローバルなカスタムスキルを保存しました。",
  memoryContentRequired: "メモリの本文が必要です。",
  savedPersonalMemory: "個人メモを追加しました。",
  memoryItemIdRequired: "メモリ項目の ID が必要です。",
  updatedPersonalMemory: "個人メモを更新しました。",
  savedSoul: "SOUL.md を保存しました。",
  markCandidateImportant: (important) =>
    important
      ? "候補カードを重要としてマークしました。"
      : "候補カードの重要マークを解除しました。",
  setCandidatePriority: (priority) => `候補カードの優先度を ${priority} に設定しました。`,
  mergeDuplicateCandidates: "重複した候補カードを統合しました。",
  reviewCandidateLibrary: "候補カードの一覧を確認します。",
  localTrainingStateOnly: "ブラウザプレビューはローカルの訓練状態だけを更新します。",
  candidateDecisionRecorded: "ローカル候補カードの判断をプレビューに記録しました。",
  candidateDecisionMessage:
    "ブラウザプレビューのシミュレーション: 候補カードの判断をローカルに記録しました。実際のワークスペースには一切触れていません。",
  moveCardToStatus: (status) => `訓練カードを「${status}」に移します。`,
  nextLocalStatus: "次のローカルステータス",
  reasonDetail: (reason) => `理由: 「${reason}」。`,
  cardMovedForward: "ローカルカードがプレビューの訓練フローで先へ進みました。",
  cardStatusUpdatedMessage:
    "ブラウザプレビューのシミュレーション: カードのステータスをローカルに更新しました。実際のワークスペースには一切触れていません。",
  flashcardAnswerSummary: "フラッシュカードの回答をローカルプレビューに記録します。",
  flashcardAnswerDetail:
    "ブラウザプレビューは実際の provider も実際のワークスペースも呼び出したり更新したりしていません。",
  flashcardAnswerCaptured: (answer) =>
    answer
      ? `フラッシュカードの回答をローカルに記録しました: 「${answer}」`
      : "フラッシュカードの回答をローカルに記録しました。",
  flashcardAnswerReady: "ローカルのフラッシュカードの回答を Coach に戻す準備ができました。",
  flashcardAnswerMessage:
    "ブラウザプレビューのシミュレーション: フラッシュカードの回答をローカルに記録しました。",
  practiceReturnSummary: "検証済みの練習結果をローカルプレビューから持ち帰ります。",
  practiceReturnDetail: (summary) => `練習の戻り概要: 「${summary}」`,
  practiceReturnSignalOnly: "ブラウザプレビューはローカルの戻りシグナルだけを記録します。",
  practiceVerifiedLocally: "ブラウザプレビューの練習結果をローカルで検証しました。",
  returnPracticeResultToCoach: "練習結果を Coach に戻します。",
  practiceReturnMessage:
    "ブラウザプレビューのシミュレーション: 練習の戻りをローカルに記録しました。",
  reflectionSummary: "振り返りのステップをローカルプレビューに記録します。",
  reflectionCaptured: (reflection) =>
    reflection
      ? `振り返りをローカルに記録しました: 「${reflection}」`
      : "振り返りをローカルに記録しました。",
  reflectionStepOnly: "ブラウザプレビューはローカルの振り返りステップだけを記録します。",
  reflectionReady: "ローカルの振り返りステップは Coach への戻りを完了できる状態です。",
  reflectionMessage:
    "ブラウザプレビューのシミュレーション: 振り返りをローカルに記録しました。",
  localHandoffSummary: "ローカルの訓練ハンドオフを Coach に戻します。",
  noRealWorkspaceHandoff: "ブラウザプレビューは実際のワークスペースに何も返していません。",
  localReturnCompleted: (handoffId) =>
    handoffId
      ? `ローカル戻りを完了しました: 「${handoffId}」。`
      : "ローカル戻りはプレビューのデモデータ内で完了しました。",
  returnCompletedMessage:
    "ブラウザプレビューのシミュレーション: 戻りをローカルで完了しました。",
  evidenceQueueSummary: "証拠をローカルブラウザプレビューのキューに入れます。",
  evidenceQueueDetail:
    "ブラウザプレビューはローカルの証拠キューだけを更新し、実際の証拠記録は作りません。",
  evidenceQueueAdvanced: "ローカル証拠キューがプレビューのデモデータ内で先へ進みました。",
  evidenceQueuedLocally: "ブラウザプレビューの証拠をローカルでキューに入れました。",
  evidenceQueuedMessage:
    "ブラウザプレビューのシミュレーション: 証拠をローカルでキューに入れました。実際の証拠記録は作りません。",
};

const KO_PREVIEW_RESULT_COPY: PreviewResultCopy = {
  simulationPrefix: "브라우저 미리보기 시뮬레이션: ",
  localFixtureOnlySuffix: " 로컬 브라우저 미리보기의 데모 데이터만 업데이트합니다.",
  refreshedCoachingState: "개인 학습 컨텍스트를 새로 고쳤습니다.",
  savedCoachingProfile: "코치 프로필을 저장했습니다.",
  savedPersonalSkills: "전역 사용자 스킬을 저장했습니다.",
  memoryContentRequired: "메모리 내용이 필요합니다.",
  savedPersonalMemory: "개인 메모리를 추가했습니다.",
  memoryItemIdRequired: "메모리 항목 ID가 필요합니다.",
  updatedPersonalMemory: "개인 메모리를 업데이트했습니다.",
  savedSoul: "SOUL.md를 저장했습니다.",
  markCandidateImportant: (important) =>
    important
      ? "후보 카드를 중요하게 표시했습니다."
      : "후보 카드의 중요 표시를 해제했습니다.",
  setCandidatePriority: (priority) => `후보 카드의 우선순위를 ${priority}(으)로 설정했습니다.`,
  mergeDuplicateCandidates: "중복된 후보 카드를 병합했습니다.",
  reviewCandidateLibrary: "후보 카드 목록을 확인합니다.",
  localTrainingStateOnly: "브라우저 미리보기는 로컬 훈련 상태만 업데이트합니다.",
  candidateDecisionRecorded: "로컬 후보 카드의 결정이 미리보기에 기록되었습니다.",
  candidateDecisionMessage:
    "브라우저 미리보기 시뮬레이션: 후보 카드의 결정을 로컬에 기록했습니다. 실제 워크스페이스는 건드리지 않았습니다.",
  moveCardToStatus: (status) => `훈련 카드를 “${status}”로 이동합니다.`,
  nextLocalStatus: "다음 로컬 상태",
  reasonDetail: (reason) => `사유: “${reason}”.`,
  cardMovedForward: "로컬 카드가 미리보기의 훈련 흐름에서 한 단계 앞으로 나갔습니다.",
  cardStatusUpdatedMessage:
    "브라우저 미리보기 시뮬레이션: 카드 상태를 로컬에서 업데이트했습니다. 실제 워크스페이스는 건드리지 않았습니다.",
  flashcardAnswerSummary: "플래시카드 답변을 로컬 미리보기에 기록합니다.",
  flashcardAnswerDetail:
    "브라우저 미리보기는 실제 provider도 실제 워크스페이스도 호출하거나 업데이트하지 않았습니다.",
  flashcardAnswerCaptured: (answer) =>
    answer
      ? `플래시카드 답변을 로컬에 기록했습니다: “${answer}”`
      : "플래시카드 답변을 로컬에 기록했습니다.",
  flashcardAnswerReady: "로컬 플래시카드 답변을 Coach에게 가져갈 준비가 되었습니다.",
  flashcardAnswerMessage:
    "브라우저 미리보기 시뮬레이션: 플래시카드 답변을 로컬에 기록했습니다.",
  practiceReturnSummary: "검증된 연습 결과를 로컬 미리보기에서 가져옵니다.",
  practiceReturnDetail: (summary) => `연습 반환 요약: “${summary}”`,
  practiceReturnSignalOnly: "브라우저 미리보기는 로컬 반환 신호만 기록합니다.",
  practiceVerifiedLocally: "브라우저 미리보기의 연습 결과를 로컬에서 검증했습니다.",
  returnPracticeResultToCoach: "연습 결과를 Coach에게 가져갑니다.",
  practiceReturnMessage:
    "브라우저 미리보기 시뮬레이션: 연습 반환을 로컬에 기록했습니다.",
  reflectionSummary: "회고 단계를 로컬 미리보기에 기록합니다.",
  reflectionCaptured: (reflection) =>
    reflection
      ? `회고를 로컬에 기록했습니다: “${reflection}”`
      : "회고를 로컬에 기록했습니다.",
  reflectionStepOnly: "브라우저 미리보기는 로컬 회고 단계만 기록합니다.",
  reflectionReady: "로컬 회고 단계가 Coach로의 반환을 완료할 준비가 되었습니다.",
  reflectionMessage: "브라우저 미리보기 시뮬레이션: 회고를 로컬에 기록했습니다.",
  localHandoffSummary: "로컬 훈련 인계를 Coach에게 가져갑니다.",
  noRealWorkspaceHandoff: "브라우저 미리보기는 실제 워크스페이스로 아무것도 돌려보내지 않았습니다.",
  localReturnCompleted: (handoffId) =>
    handoffId
      ? `로컬 반환을 완료했습니다: “${handoffId}”`
      : "로컬 반환은 미리보기 데모 데이터에서 완료되었습니다.",
  returnCompletedMessage:
    "브라우저 미리보기 시뮬레이션: 반환을 로컬에서 완료했습니다.",
  evidenceQueueSummary: "증거를 로컬 브라우저 미리보기 큐에 넣습니다.",
  evidenceQueueDetail:
    "브라우저 미리보기는 로컬 증거 큐만 업데이트하며 실제 증거 레코드는 만들지 않습니다.",
  evidenceQueueAdvanced: "로컬 증거 큐가 미리보기 데모 데이터에서 한 단계 앞으로 나갔습니다.",
  evidenceQueuedLocally: "브라우저 미리보기 증거를 로컬에 대기열로 넣었습니다.",
  evidenceQueuedMessage:
    "브라우저 미리보기 시뮬레이션: 증거를 로컬에 대기열로 넣었습니다. 실제 증거 레코드는 만들지 않았습니다.",
};

const PT_PREVIEW_RESULT_COPY: PreviewResultCopy = {
  simulationPrefix: "Simulação da pré-visualização no navegador: ",
  localFixtureOnlySuffix:
    " Isso atualiza apenas os dados de demonstração da pré-visualização local do navegador.",
  refreshedCoachingState: "Seu contexto pessoal de aprendizagem foi atualizado.",
  savedCoachingProfile: "Seu perfil de coach foi salvo.",
  savedPersonalSkills: "Suas skills globais personalizadas foram salvas.",
  memoryContentRequired: "O conteúdo da memória é obrigatório.",
  savedPersonalMemory: "A memória pessoal foi salva.",
  memoryItemIdRequired: "O ID do item de memória é obrigatório.",
  updatedPersonalMemory: "A memória pessoal foi atualizada.",
  savedSoul: "O SOUL.md foi salvo.",
  markCandidateImportant: (important) =>
    important
      ? "Você marca o cartão candidato como importante."
      : "Você remove a marcação de importante do cartão candidato.",
  setCandidatePriority: (priority) => `Você define a prioridade do cartão candidato como ${priority}.`,
  mergeDuplicateCandidates: "Você mescla os cartões candidatos duplicados.",
  reviewCandidateLibrary: "Você revisa a lista de cartões candidatos.",
  localTrainingStateOnly: "A pré-visualização no navegador atualiza apenas o próprio estado de treino local.",
  candidateDecisionRecorded: "A decisão sobre o cartão candidato local foi registrada na pré-visualização.",
  candidateDecisionMessage:
    "Simulação da pré-visualização no navegador: a decisão sobre o cartão candidato foi registrada localmente, sem tocar em um workspace real.",
  moveCardToStatus: (status) => `Você move o cartão de treino para "${status}".`,
  nextLocalStatus: "o próximo status local",
  reasonDetail: (reason) => `Motivo: "${reason}".`,
  cardMovedForward: "O cartão local avançou no fluxo de treino da pré-visualização.",
  cardStatusUpdatedMessage:
    "Simulação da pré-visualização no navegador: o status do cartão foi atualizado localmente, sem tocar em um workspace real.",
  flashcardAnswerSummary: "Você registra a resposta do cartão flash na pré-visualização local.",
  flashcardAnswerDetail:
    "A pré-visualização no navegador não chamou nenhum provider real nem atualizou um workspace real.",
  flashcardAnswerCaptured: (answer) =>
    answer
      ? `Resposta do cartão flash capturada localmente: "${answer}"`
      : "Resposta do cartão flash capturada localmente.",
  flashcardAnswerReady: "A resposta local do cartão flash está pronta para voltar ao Coach.",
  flashcardAnswerMessage:
    "Simulação da pré-visualização no navegador: a resposta do cartão flash foi registrada localmente.",
  practiceReturnSummary: "Você traz o resultado verificado do exercício a partir da pré-visualização local.",
  practiceReturnDetail: (summary) => `Resumo do retorno do exercício: "${summary}"`,
  practiceReturnSignalOnly: "A pré-visualização no navegador registra apenas o sinal de retorno local.",
  practiceVerifiedLocally: "O resultado do exercício da pré-visualização no navegador foi verificado localmente.",
  returnPracticeResultToCoach: "Você leva o resultado do exercício de volta ao Coach.",
  practiceReturnMessage:
    "Simulação da pré-visualização no navegador: o retorno do exercício foi registrado localmente.",
  reflectionSummary: "Você registra a etapa de reflexão na pré-visualização local.",
  reflectionCaptured: (reflection) =>
    reflection
      ? `Reflexão capturada localmente: "${reflection}"`
      : "Reflexão capturada localmente.",
  reflectionStepOnly: "A pré-visualização no navegador registra apenas uma etapa local de reflexão.",
  reflectionReady: "A etapa local de reflexão está pronta para concluir o retorno ao Coach.",
  reflectionMessage:
    "Simulação da pré-visualização no navegador: a reflexão foi registrada localmente.",
  localHandoffSummary: "Você leva a entrega local de treino de volta ao Coach.",
  noRealWorkspaceHandoff: "A pré-visualização no navegador não devolveu nada a um workspace real.",
  localReturnCompleted: (handoffId) =>
    handoffId
      ? `Retorno local concluído para "${handoffId}".`
      : "O retorno local foi concluído nos dados de demonstração da pré-visualização.",
  returnCompletedMessage:
    "Simulação da pré-visualização no navegador: o retorno foi concluído localmente.",
  evidenceQueueSummary: "Você enfileira evidências na pré-visualização local do navegador.",
  evidenceQueueDetail:
    "A pré-visualização no navegador atualiza apenas uma fila local de evidências e não cria registros de evidência reais.",
  evidenceQueueAdvanced: "A fila local de evidências avançou nos dados de demonstração da pré-visualização.",
  evidenceQueuedLocally: "Evidência da pré-visualização no navegador enfileirada localmente.",
  evidenceQueuedMessage:
    "Simulação da pré-visualização no navegador: a evidência foi enfileirada localmente, sem criar um registro de evidência real.",
};

const PREVIEW_RESULT_COPY: Record<ComposerLanguage, PreviewResultCopy> = {
  "zh-CN": ZH_PREVIEW_RESULT_COPY,
  "en-US": EN_PREVIEW_RESULT_COPY,
  "es-ES": ES_PREVIEW_RESULT_COPY,
  "fr-FR": FR_PREVIEW_RESULT_COPY,
  "de-DE": DE_PREVIEW_RESULT_COPY,
  "ja-JP": JA_PREVIEW_RESULT_COPY,
  "ko-KR": KO_PREVIEW_RESULT_COPY,
  "pt-BR": PT_PREVIEW_RESULT_COPY,
};

function previewResultCopy(language: ComposerLanguage): PreviewResultCopy {
  return PREVIEW_RESULT_COPY[language] ?? PREVIEW_RESULT_COPY["en-US"];
}

/** §十五: flash-card fixture copy in eight languages (no zh/en binary). */
const BROWSER_PREVIEW_FLASH_TEXT: Record<string, Record<ComposerLanguage, string>> = {
  "每周练习 3 次": {
    "zh-CN": "每周练习 3 次",
    "en-US": "3 times per week",
    "es-ES": "3 veces por semana",
    "fr-FR": "3 fois par semaine",
    "de-DE": "3-mal pro Woche",
    "ja-JP": "週 3 回練習する",
    "ko-KR": "주 3회 연습",
    "pt-BR": "3 vezes por semana",
  },
  "回顾当前学习目标的一条关键规则": {
    "zh-CN": "回顾当前学习目标的一条关键规则",
    "en-US": "Recall one key rule for the current learning goal",
    "es-ES": "Recuerda una regla clave del objetivo de aprendizaje actual",
    "fr-FR": "Rappelez une règle clé de l’objectif d’apprentissage actuel",
    "de-DE": "Erinnere dich an eine Kernregel des aktuellen Lernziels",
    "ja-JP": "現在の学習目標の重要なルールを 1 つ思い出す",
    "ko-KR": "현재 학습 목표의 핵심 규칙 하나 떠올리기",
    "pt-BR": "Lembre uma regra chave do objetivo de aprendizagem atual",
  },
  "用自己的话解释“{goal}”中的一条关键规则，并给出一个小例子。": {
    "zh-CN": "用自己的话解释“{goal}”中的一条关键规则，并给出一个小例子。",
    "en-US": "Explain one key rule for \"{goal}\" in your own words and give one small example.",
    "es-ES": "Explica con tus palabras una regla clave de \"{goal}\" y da un ejemplo pequeño.",
    "fr-FR": "Expliquez avec vos mots une règle clé de « {goal} » et donnez un petit exemple.",
    "de-DE": "Erkläre eine Kernregel von \"{goal}\" in deinen Worten und gib ein kleines Beispiel.",
    "ja-JP": "「{goal}」の重要なルールを 1 つ自分の言葉で説明し、小さな例を 1 つ挙げてください。",
    "ko-KR": "\"{goal}\" 의 핵심 규칙 하나를 자신의 말로 설명하고 작은 예시를 하나 들어 주세요.",
    "pt-BR": "Explique com suas palavras uma regra chave de \"{goal}\" e dê um pequeno exemplo.",
  },
  "这是本地浏览器预览训练卡，不会修改真实工作区。": {
    "zh-CN": "这是本地浏览器预览训练卡，不会修改真实工作区。",
    "en-US": "This is a local browser-preview training card and does not change a real workspace.",
    "es-ES": "Esta es una tarjeta de entrenamiento local de la vista previa del navegador y no cambia un workspace real.",
    "fr-FR": "Il s’agit d’une carte d’entraînement locale de l’aperçu navigateur ; elle ne modifie pas un workspace réel.",
    "de-DE": "Dies ist eine lokale Browser-Vorschau-Trainingskarte und ändert keinen echten Workspace.",
    "ja-JP": "これはブラウザプレビューのローカル訓練カードであり、実際のワークスペースは変更しません。",
    "ko-KR": "이것은 브라우저 미리보기의 로컬 훈련 카드이며 실제 워크스페이스를 변경하지 않습니다.",
    "pt-BR": "Este é um cartão de treino local de pré-visualização no navegador e não altera um workspace real.",
  },
  "先完成这一张卡，再扩展练习。": {
    "zh-CN": "先完成这一张卡，再扩展练习。",
    "en-US": "Finish this one card before expanding the practice.",
    "es-ES": "Termina esta tarjeta antes de ampliar la práctica.",
    "fr-FR": "Terminez cette carte avant d’élargir la pratique.",
    "de-DE": "Schließe diese Karte ab, bevor du die Übung ausbaust.",
    "ja-JP": "まずこの 1 枚を完成させてから、練習を広げましょう。",
    "ko-KR": "이 카드 한 장을 먼저 끝낸 뒤 연습을 넓히세요.",
    "pt-BR": "Termine este cartão antes de ampliar a prática.",
  },
  "先把这张卡做成一个可验证的结果，再继续。": {
    "zh-CN": "先把这张卡做成一个可验证的结果，再继续。",
    "en-US": "Make this card concrete first, then continue.",
    "es-ES": "Haz concreta esta tarjeta primero y luego continúa.",
    "fr-FR": "Rendez d’abord cette carte concrète, puis continuez.",
    "de-DE": "Mache diese Karte zuerst konkret, dann fahre fort.",
    "ja-JP": "まずこのカードを検証できる結果にしましょう。そのあと続けます。",
    "ko-KR": "먼저 이 카드를 검증 가능한 결과로 만든 뒤 계속하세요.",
    "pt-BR": "Torne este cartão concreto primeiro e depois continue.",
  },
};

function browserPreviewFlashCopy(language: ComposerLanguage, key: string): string {
  return (
    BROWSER_PREVIEW_FLASH_TEXT[key]?.[language] ??
    BROWSER_PREVIEW_FLASH_TEXT[key]?.["en-US"] ??
    key
  );
}

type BrowserPreviewCoachCopy = Pick<
  PreviewActionCopy,
  | "planSummary"
  | "generateSucceeded"
  | "missingPlan"
  | "taskReady"
  | "verification"
  | "nextAfterCurrent"
  | "continueInCoach"
  | "fallbackGoal"
>;

export function browserPreviewCoachCopy(language: ComposerLanguage): BrowserPreviewCoachCopy {
  return copyFor(language);
}

function cleanText(value: string | undefined): string | undefined {
  const normalized = value?.replace(/\s+/g, " ").trim();
  return normalized || undefined;
}

export function resolveBrowserPreviewGoal(
  bootstrap: BrowserPreviewBootstrap,
  language: ComposerLanguage,
): string {
  const profileGoals = Array.isArray(bootstrap.profile?.goals) ? bootstrap.profile.goals : [];
  const candidates = [
    bootstrap.coachFocus?.currentFocus,
    bootstrap.memory?.activeThread?.focusArea,
    profileGoals.find((goal) => cleanText(goal)),
  ];
  for (const candidate of candidates) {
    const goal = cleanText(candidate);
    if (goal) {
      return goal;
    }
  }
  return copyFor(language).fallbackGoal;
}

function buildGoalAwarePreviewPlan(
  goal: string,
  language: ComposerLanguage,
): LearningPlan {
  const copy = copyFor(language);
  const stages: PlanStage[] = [
    {
      id: "browser-preview-plan-first-outcome",
      title: copy.firstStage,
      objective: copy.firstObjective(goal),
      status: "active",
    },
    {
      id: "browser-preview-plan-small-practice",
      title: copy.secondStage,
      objective: copy.secondObjective(goal),
      status: "queued",
    },
    {
      id: "browser-preview-plan-verify-reflect",
      title: copy.thirdStage,
      objective: copy.thirdObjective(goal),
      status: "queued",
    },
  ];
  return {
    id: "browser-preview-goal-plan",
    title: copy.planTitle(goal),
    frozen: false,
    cadence: browserPreviewFlashCopy(language, "每周练习 3 次"),
    summary: copy.planSummary,
    stages,
    currentStageId: stages[0].id,
    currentStep: stages[0].objective,
    whyNow: copy.planSummary,
    verifyMethod: [copy.verification],
    nextAfterCurrent: copy.nextAfterCurrent,
  };
}

function buildPreviewPlanRuntime(
  goal: string,
  plan: LearningPlan,
): PlanRuntimeStatus {
  const currentStage = plan.stages.find((stage) => stage.id === plan.currentStageId) ?? plan.stages[0];
  return {
    currentStage: currentStage
      ? {
          id: currentStage.id,
          title: currentStage.title,
          goal: currentStage.objective,
          status: currentStage.status,
        }
      : undefined,
    currentMainThread: {
      scenario: "onboarding",
      focusArea: goal,
      summary: plan.summary,
      nextStep: currentStage?.objective,
      currentStep: plan.currentStep,
      whyNow: plan.whyNow,
      verifyMethod: plan.verifyMethod,
      nextAfterCurrent: plan.nextAfterCurrent,
    },
    reviewPoints: [],
    currentStep: plan.currentStep,
    whyNow: plan.whyNow,
    verifyMethod: plan.verifyMethod,
    nextAfterCurrent: plan.nextAfterCurrent,
    nextTrainingAction: currentStage?.objective,
  };
}

function buildPreviewTask(plan: LearningPlan, language: ComposerLanguage): TaskSpec {
  const currentStage =
    plan.stages.find((stage) => stage.id === plan.currentStageId) ??
    plan.stages.find((stage) => stage.status === "active") ??
    plan.stages[0];
  const copy = copyFor(language);
  return {
    id: `browser-preview-task-${currentStage?.id ?? "current"}`,
    title: currentStage?.title ?? copy.firstStage,
    description: currentStage?.objective ?? plan.currentStep ?? copy.planSummary,
    constraints: [copy.localPreviewTaskConstraint],
    acceptanceCriteria: plan.verifyMethod?.length ? [...plan.verifyMethod] : [copy.verification],
    nextActionLabel: copy.continueInCoach,
  };
}

function commandIdForAction(action: WebviewAction): string | undefined {
  if (action.type === "command/execute") {
    return action.payload.commandId;
  }
  if (action.type === "plan/generate") {
    return trainerCommands.generatePlan;
  }
  if (action.type === "plan/freeze") {
    return trainerCommands.updatePlan;
  }
  if (action.type === "task/next") {
    return trainerCommands.nextTask;
  }
  if (action.type === "resource/open") {
    return trainerCommands.openResource;
  }
  return undefined;
}

function hasFormalPreviewPlan(bootstrap: BrowserPreviewBootstrap): boolean {
  if (typeof bootstrap.hasFormalPlan === "boolean") {
    return bootstrap.hasFormalPlan;
  }
  return Boolean(
    cleanText(bootstrap.plan?.id) &&
      Array.isArray(bootstrap.plan?.stages) &&
      bootstrap.plan.stages.length > 0,
  );
}

export function buildGoalAwarePreviewPlanPatch(
  bootstrap: BrowserPreviewBootstrap,
  language: ComposerLanguage,
  explicitGoal?: string,
): BrowserPreviewPatch {
  const goal = cleanText(explicitGoal) ?? resolveBrowserPreviewGoal(bootstrap, language);
  const plan = buildGoalAwarePreviewPlan(goal, language);
  const profile = bootstrap.profile;
  const existingGoals = Array.isArray(profile?.goals) ? profile.goals : [];
  return {
    plan,
    hasFormalPlan: true,
    profile: {
      learnerName: profile?.learnerName ?? "",
      goals: [goal, ...existingGoals.filter((item) => cleanText(item) && item !== goal)],
      weeklyHours: profile?.weeklyHours ?? 3,
      preferredStyle: profile?.preferredStyle ?? "guided",
      answerPolicy: profile?.answerPolicy ?? "auto",
      focusAreas: profile?.focusAreas ?? [],
      targetProject: profile?.targetProject,
      preferredRhythm: profile?.preferredRhythm,
      preferredLearningMode: profile?.preferredLearningMode,
      onboardingRequest: profile?.onboardingRequest,
      projectContext: profile?.projectContext,
    },
    task: buildPreviewTask(plan, language),
    planRuntimeStatus: buildPreviewPlanRuntime(goal, plan),
  };
}

function updatePlanFreezePatch(
  bootstrap: BrowserPreviewBootstrap,
  language: ComposerLanguage,
  frozen: boolean,
): BrowserPreviewPatch | undefined {
  if (!hasFormalPreviewPlan(bootstrap)) {
    return undefined;
  }
  const goal = resolveBrowserPreviewGoal(bootstrap, language);
  const plan = { ...bootstrap.plan, frozen };
  return {
    plan,
    hasFormalPlan: true,
    planRuntimeStatus: buildPreviewPlanRuntime(goal, plan),
  };
}

function refreshResourcesPatch(bootstrap: BrowserPreviewBootstrap): BrowserPreviewPatch {
  const now = new Date().toISOString();
  const resources = (bootstrap.resources ?? []).map((resource) => ({
    ...resource,
    status: "ready" as const,
    indexState: "indexed",
    freshness: "fresh" as const,
    updatedAt: now,
  }));
  return {
    resources,
    memory: {
      ...bootstrap.memory,
      sandboxState: bootstrap.memory?.sandboxState
        ? {
            ...bootstrap.memory.sandboxState,
            lastUpdatedAt: now,
          }
        : bootstrap.memory?.sandboxState,
    },
  };
}

function requestedPreviewTrainingCardType(action: WebviewAction): "practice" | "flash" {
  if (action.type !== "command/execute" || !action.payload.payload || typeof action.payload.payload !== "object") {
    return "practice";
  }
  const payload = action.payload.payload;
  const requestedCardType = "cardType" in payload ? payload.cardType : undefined;
  const requestedSubmode = "submode" in payload ? payload.submode : undefined;
  return requestedCardType === "flash" || requestedSubmode === "flash" ? "flash" : "practice";
}

function buildPreviewTrainingCardPatch(
  bootstrap: BrowserPreviewBootstrap,
  language: ComposerLanguage,
  cardType: "practice" | "flash",
): BrowserPreviewPatch | undefined {
  const copy = copyFor(language);
  const goal = resolveBrowserPreviewGoal(bootstrap, language);
  const isFlash = cardType === "flash";
  const flashTitle = browserPreviewFlashCopy(language, "回顾当前学习目标的一条关键规则");
  const title = isFlash ? flashTitle : copy.secondStage;
  const taskDescription = isFlash
    ? browserPreviewFlashCopy(
        language,
        "用自己的话解释“{goal}”中的一条关键规则，并给出一个小例子。",
      ).replace("{goal}", goal)
    : copy.secondObjective(goal);
  const cardId = `browser-preview-${isFlash ? "flash" : "practice"}-card`;
  const card = {
    cardId,
    type: cardType,
    title,
    whyNow: copy.planSummary,
    learningFamily: isFlash ? "theory" as const : "code" as const,
    focusArea: goal,
    targetSkill: goal,
    scenario: taskDescription,
    problemStatement: taskDescription,
    suggestedWorkspaceAction: taskDescription,
    constraints: [
      browserPreviewFlashCopy(language, "这是本地浏览器预览训练卡，不会修改真实工作区。"),
    ],
    deliverable: taskDescription,
    selfCheck: [copy.verification],
    validationMethod: copy.verification,
    learnerDeliverables: [taskDescription],
    verificationSteps: [copy.verification],
    successSignal: copy.taskReady(title),
    expectedSymbols: [],
    filesToTouch: [],
    hintLadder: [copy.firstObjective(goal), taskDescription],
    commonMistakes: [copy.planSummary],
    stuckRecovery: copy.firstObjective(goal),
    reflectionPrompt: copy.nextAfterCurrent,
    returnWith: copy.nextAfterCurrent,
    nextAfterCompletion: copy.nextAfterCurrent,
  };
  const nextCard = {
    ...card,
    cardId: `browser-preview-${isFlash ? "practice" : "flash"}-next-card`,
    type: isFlash ? "practice" as const : "flash" as const,
    title: isFlash ? copy.secondStage : flashTitle,
  };
  const candidateType = cardType === "flash" ? "flash_candidate" : "practice_candidate";
  const nextCandidateType = nextCard.type === "flash" ? "flash_candidate" : "practice_candidate";
  const now = new Date().toISOString();

  return {
    task: {
      ...bootstrap.task,
      id: `browser-preview-training-${cardId}`,
      title: card.title,
      description: taskDescription,
      constraints: card.constraints,
      acceptanceCriteria: card.learnerDeliverables,
      nextActionLabel: copy.nextAfterCurrent,
    },
    memory: {
      ...bootstrap.memory,
      currentFocus: card.focusArea,
      reviewSummary: copy.planSummary,
    },
    coachingState: {
      ...bootstrap.coachingState,
      scenario: "task",
      answerMode: "guided",
      learnerSignal: "curious",
      summary: copy.taskReady(card.title),
      nextStep: card.suggestedWorkspaceAction || taskDescription,
      encouragement: browserPreviewFlashCopy(language, "先完成这一张卡，再扩展练习。"),
      updatedAt: now,
    },
    coachTurn: {
      ...bootstrap.coachTurn,
      scenario: "task",
      learnerSignal: "curious",
      summary: copy.taskReady(card.title),
      nextStep: card.suggestedWorkspaceAction || taskDescription,
      encouragement: browserPreviewFlashCopy(language, "先把这张卡做成一个可验证的结果，再继续。"),
      activeTask: card.title,
      artifactKinds: ["task"],
      suggestedActionTypes: ["task"],
      backgroundMode: "embedded",
    },
    workspaceTrainingState: {
      ...bootstrap.workspaceTrainingState,
      workspaceId: "trainer-preview",
      selectedCardId: card.cardId,
      selectedCardType: card.type,
      selectedCardTitle: card.title,
      selectedCardStatus: "active",
      latestTrainingSubmode: cardType === "flash" ? "flash" : "practice",
      latestLearningFocusArea: card.focusArea,
      trainingCardCandidates: [card],
      activeTrainingCardRouting: {
        selectedCardId: card.cardId,
        selectedCard: card,
        whyThisCard: card.whyNow,
        fallbackAction: card.stuckRecovery,
        nextAfterCompletion: card.nextAfterCompletion,
        candidateCount: 1,
        eligibleCount: 1,
      },
      latestTrainingHandoff: {
        handoffId: `browser-preview-${card.cardId}-handoff`,
        candidateId: cardId,
        candidateType,
        targetKind: "training_card",
        targetId: cardId,
        continueIn: "training",
        acceptedInto: "training",
        handoffStatus: "accepted",
        handoffSummary: card.whyNow,
        cardType: card.type,
        cardTitle: card.title,
        learnerDeliverables: card.learnerDeliverables,
        verificationSteps: card.verificationSteps,
        successSignal: card.successSignal,
        returnWith: card.returnWith,
        nextAfterCompletion: card.nextAfterCompletion,
        judgedAt: now,
        sourceChain: ["browser-preview"],
      },
      latestTrainingNextHop: {
        candidateId: nextCard.cardId,
        candidateType: nextCandidateType,
        title: nextCard.title,
        summary: nextCard.problemStatement || nextCard.deliverable,
        whyNow: nextCard.whyNow,
        continueIn: "training",
        targetKind: "training_card",
        targetId: nextCard.cardId,
        acceptedInto: "training",
        status: "surfaced",
        cardType: nextCard.type,
        cardTitle: nextCard.title,
        returnSummary: nextCard.returnWith,
        judgedAt: now,
        sourceChain: ["browser-preview"],
      },
    },
  };
}

type PreviewTrainingCardContext = {
  cardId: string;
  cardTitle: string;
  cardType: "practice" | "flash";
  focusArea: string;
  handoffId: string;
  returnWith: string;
  nextAfterCompletion: string;
  sourceChain: string[];
};

type PreviewTrainingActionOptions = {
  eventType: string;
  summary: string;
  detail: string;
  selectedCardStatus: string;
  nextStep: string;
  coachScenario: "task" | "review";
  learnerSignal?: "steady" | "blocked" | "uncertain" | "curious";
  verifiedResult?: string;
  followup?: string;
  blocker?: string;
  partialProgress?: string;
  returnMode?: "result" | "blocker" | "verification_required" | "reflection_required" | "return_required";
  handoffStatus?: string;
  nextHopStatus?:
    | "created"
    | "surfaced"
    | "accepted"
    | "continued_in_chat"
    | "verification_required"
    | "reflection_required"
    | "return_required"
    | "dismissed"
    | "deferred"
    | "blocked"
    | "expired"
    | "archived";
  nextHopSummary?: string;
  nextHopWhyNow?: string;
  evidenceItem?: {
    id: string;
    summary: string;
    source: string;
    concepts: string[];
    outcome: string;
    confidence: number;
    timestamp: string;
    sourceCardId?: string;
    targetPlanStageId?: string;
  };
};

function resolvePreviewTrainingCardContext(
  bootstrap: BrowserPreviewBootstrap,
  language: ComposerLanguage,
): PreviewTrainingCardContext {
  const copy = resolveCopy(language);
  const trainingState = bootstrap.workspaceTrainingState ?? {};
  const candidate =
    trainingState.trainingCardCandidates?.find((item) => item.cardId === trainingState.selectedCardId) ??
    trainingState.activeTrainingCardRouting?.selectedCard ??
    trainingState.trainingCardCandidates?.[0];
  const goal = resolveBrowserPreviewGoal(bootstrap, language);
  const fallbackId = `browser-preview-${goal.replace(/[^a-z0-9]+/gi, "-").replace(/^-+|-+$/g, "") || "training"}-card`;
  const cardId = trainingState.selectedCardId?.trim() || candidate?.cardId?.trim() || fallbackId;
  const cardTitle =
    trainingState.selectedCardTitle?.trim() ||
    candidate?.title?.trim() ||
    trainingState.latestTrainingHandoff?.cardTitle?.trim() ||
    copy.trainingOpenCurrentCard;
  const cardType = trainingState.selectedCardType ?? candidate?.type ?? "practice";
  const focusArea =
    trainingState.latestLearningFocusArea?.trim() ||
    candidate?.focusArea?.trim() ||
    goal;
  const handoffId =
    trainingState.latestTrainingHandoff?.handoffId?.trim() || `browser-preview-${cardId}-handoff`;
  const returnWith =
    trainingState.latestTrainingHandoff?.returnWith?.trim() || copy.trainingReturnToCoach;
  const nextAfterCompletion =
    trainingState.latestTrainingHandoff?.nextAfterCompletion?.trim() || copy.trainingReturnToCoach;
  const sourceChain = trainingState.latestTrainingHandoff?.sourceChain?.length
    ? [...trainingState.latestTrainingHandoff.sourceChain]
    : ["browser-preview"];

  return {
    cardId,
    cardTitle,
    cardType,
    focusArea,
    handoffId,
    returnWith,
    nextAfterCompletion,
    sourceChain,
  };
}

function buildPreviewEvidenceQueuePatch(
  bootstrap: BrowserPreviewBootstrap,
  evidenceItem: PreviewTrainingActionOptions["evidenceItem"],
): BrowserPreviewPatch {
  if (!evidenceItem) {
    return {};
  }
  const queue = bootstrap.memory?.evidenceQueue ?? {
    pending: [],
    deferred: [],
    adopted: [],
    rejected: [],
    totalCount: 0,
  };
  const pending = [
    {
      ...evidenceItem,
      sourceCardId: evidenceItem.sourceCardId,
      targetPlanStageId: evidenceItem.targetPlanStageId,
    },
    ...(queue.pending ?? []),
  ];
  return {
    memory: {
      ...bootstrap.memory,
      evidenceQueue: {
        pending,
        deferred: queue.deferred ?? [],
        adopted: queue.adopted ?? [],
        rejected: queue.rejected ?? [],
        totalCount:
          pending.length +
          (queue.deferred?.length ?? 0) +
          (queue.adopted?.length ?? 0) +
          (queue.rejected?.length ?? 0),
      },
    },
  };
}

function buildPreviewTrainingActionPatch(
  bootstrap: BrowserPreviewBootstrap,
  language: ComposerLanguage,
  options: PreviewTrainingActionOptions,
): BrowserPreviewPatch {
  const uiCopy = resolveCopy(language);
  const card = resolvePreviewTrainingCardContext(bootstrap, language);
  const resultCopy = previewResultCopy(language);
  const now = new Date().toISOString();
  const summary = `${resultCopy.simulationPrefix}${options.summary}`;
  const detail = `${options.detail}${resultCopy.localFixtureOnlySuffix}`;
  const followup = options.followup ?? uiCopy.trainingReturnToCoach;
  const ledgerEntry = {
    eventId: `browser-preview-${options.eventType}-${now}`,
    eventType: options.eventType,
    selectedCardId: card.cardId,
    selectedCardType: card.cardType,
    selectedCardTitle: card.cardTitle,
    learnerDeliverables: bootstrap.workspaceTrainingState?.latestTrainingHandoff?.learnerDeliverables,
    verificationSteps: bootstrap.workspaceTrainingState?.latestTrainingHandoff?.verificationSteps,
    successSignal: bootstrap.workspaceTrainingState?.latestTrainingHandoff?.successSignal,
    returnWith: card.returnWith,
    nextAfterCompletion: card.nextAfterCompletion,
    fallbackAction: bootstrap.workspaceTrainingState?.latestTrainingHandoff?.fallbackAction,
    returnMode: options.returnMode,
    returnSummary: options.followup ?? followup,
    statusSummary: summary,
    statusDetail: detail,
    candidateTargetKind: "training_card",
    candidateTargetId: card.cardId,
    candidateAcceptedInto: "training",
    candidateType: "card_invocation" as const,
    candidateTitle: card.cardTitle,
    judgedAt: now,
    createdAt: now,
    sourceChain: ["browser-preview"],
  };

  return {
    ...buildPreviewEvidenceQueuePatch(bootstrap, options.evidenceItem),
    workspaceTrainingState: {
      ...bootstrap.workspaceTrainingState,
      workspaceId: "trainer-preview",
      latestTrainingHandoff: {
        ...bootstrap.workspaceTrainingState?.latestTrainingHandoff,
        handoffId: card.handoffId,
        candidateId: card.cardId,
        candidateType: "card_invocation",
        targetKind: "training_card",
        targetId: card.cardId,
        continueIn: "training",
        acceptedInto: "training",
        handoffStatus: options.handoffStatus ?? options.selectedCardStatus,
        handoffSummary: summary,
        cardType: card.cardType,
        cardTitle: card.cardTitle,
        returnWith: card.returnWith,
        nextAfterCompletion: card.nextAfterCompletion,
        returnMode: options.returnMode,
        returnSummary: options.followup ?? followup,
        judgedAt: now,
        sourceChain: card.sourceChain,
      },
      latestTrainingNextHop: {
        ...bootstrap.workspaceTrainingState?.latestTrainingNextHop,
        candidateId: card.cardId,
        candidateType:
          options.evidenceItem !== undefined
            ? "evidence_candidate"
            : card.cardType === "flash"
              ? "flash_candidate"
              : "practice_candidate",
        title: card.cardTitle,
        summary: options.nextHopSummary ?? detail,
        whyNow: options.nextHopWhyNow ?? summary,
        continueIn: "training",
        targetKind: "training_card",
        targetId: card.cardId,
        acceptedInto: "training",
        status: options.nextHopStatus ?? "accepted",
        cardType: card.cardType,
        cardTitle: card.cardTitle,
        returnMode: options.returnMode,
        returnSummary: options.followup ?? followup,
        judgedAt: now,
        sourceChain: ["browser-preview"],
      },
      latestTrainingSubmode: card.cardType === "flash" ? "flash" : "practice",
      latestLearningFocusArea: card.focusArea,
      latestLearningFollowup: followup,
      latestLearningVerifiedResult: options.verifiedResult ?? bootstrap.workspaceTrainingState?.latestLearningVerifiedResult,
      latestLearningBlocker: options.blocker ?? bootstrap.workspaceTrainingState?.latestLearningBlocker,
      latestLearningPartialProgress:
        options.partialProgress ?? bootstrap.workspaceTrainingState?.latestLearningPartialProgress,
      selectedCardId: card.cardId,
      selectedCardType: card.cardType,
      selectedCardTitle: card.cardTitle,
      selectedCardStatus: options.selectedCardStatus,
      trainingEventLedger: [...(bootstrap.workspaceTrainingState?.trainingEventLedger ?? []), ledgerEntry],
    },
    coachingState: {
      ...bootstrap.coachingState,
      scenario: options.coachScenario,
      answerMode: "guided",
      learnerSignal: options.learnerSignal ?? "curious",
      summary,
      nextStep: options.nextStep,
      encouragement: detail,
      updatedAt: now,
    },
    coachTurn: {
      ...bootstrap.coachTurn,
      scenario: options.coachScenario,
      learnerSignal: options.learnerSignal ?? "curious",
      summary,
      nextStep: options.nextStep,
      encouragement: detail,
      activeTask: card.cardTitle,
      artifactKinds: options.evidenceItem ? ["review"] : ["task"],
      suggestedActionTypes: options.evidenceItem ? ["review"] : ["task"],
      backgroundMode: "embedded",
    },
  };
}

function resourceForAction(
  bootstrap: BrowserPreviewBootstrap,
  action: WebviewAction,
): ResourceRecord | undefined {
  const resourceId =
    action.type === "resource/open"
      ? action.payload.resourceId
      : action.type === "command/execute" &&
          action.payload.commandId === trainerCommands.openResource &&
          action.payload.payload &&
          typeof action.payload.payload === "object" &&
          "resourceId" in action.payload.payload &&
          typeof action.payload.payload.resourceId === "string"
        ? action.payload.payload.resourceId
        : undefined;
  return resourceId ? bootstrap.resources?.find((resource) => resource.id === resourceId) : undefined;
}

type PreviewWorkspaceAdmissionStatus = "project-found" | "managed" | "browse" | "ignored";
type PreviewWorkspaceAdmissionState = PreviewWorkspaceAdmissionStatus | "root-missing";

const PREVIEW_WORKSPACE_MUTATION_COMMAND_IDS = new Set<string>([
  trainerCommands.generatePlan,
  trainerCommands.updatePlan,
  trainerCommands.nextTask,
  trainerCommands.indexResources,
  trainerCommands.trainingGenerateCard,
]);

function workspaceAdmissionDeletePatch(bootstrap: BrowserPreviewBootstrap): BrowserPreviewPatch {
  const workspace = bootstrap.memory.workspace ?? {};
  const admission = (workspace.trainerWorkspace ?? {}) as Partial<TrainerWorkspaceAdmission>;
  return {
    plan: {
      id: "",
      title: "",
      frozen: false,
      cadence: "",
      summary: "",
      stages: [],
    },
    task: {
      id: "",
      title: "",
      description: "",
      constraints: [],
      acceptanceCriteria: [],
      nextActionLabel: "",
    },
    workspaceTrainingState: {
      ...(bootstrap.workspaceTrainingState ?? {}),
      workspaceId: undefined,
      selectedCardId: undefined,
      selectedCardTitle: undefined,
    },
    memory: {
      ...bootstrap.memory,
      workspace: {
        ...workspace,
        workspaceId: undefined,
        projectContext: undefined,
        trainerWorkspace: {
          status: "project-found",
          rootPath: admission.rootPath,
          projectName: admission.projectName,
          projectPath: admission.projectPath,
        },
      },
    },
    hasFormalPlan: false,
  };
}

function workspaceAdmissionPatch(
  bootstrap: BrowserPreviewBootstrap,
  status: PreviewWorkspaceAdmissionStatus,
  copy: ReturnType<typeof resolveCopy>,
): BrowserPreviewPatch {
  const workspace = bootstrap.memory.workspace ?? {};
  const admission = (workspace.trainerWorkspace ?? {}) as Partial<TrainerWorkspaceAdmission>;
  const nextStep = previewWorkspaceAdmissionDetail(status, copy);
  const workspaceUnderstanding = bootstrap.memory.workspaceUnderstanding;

  return {
    memory: {
      ...bootstrap.memory,
      workspace: {
        ...workspace,
        trainerWorkspace: {
          ...admission,
          status,
          rootPath: admission.rootPath ?? "D:\\TrainerWorkspace",
          projectId: admission.projectId ?? "browser-preview-project",
          projectName: admission.projectName ?? "Preview project",
          projectPath: admission.projectPath ?? "D:\\TrainerWorkspace\\Projects\\browser-preview-project",
          updatedAt: "2026-07-18T00:00:00.000Z",
        },
      },
      ...(workspaceUnderstanding?.firstLookSummary
        ? {
            workspaceUnderstanding: {
              ...workspaceUnderstanding,
              firstLookSummary: {
                ...workspaceUnderstanding.firstLookSummary,
                recommendedNextStep: nextStep,
              },
            },
          }
        : {}),
    },
    ...(bootstrap.coachingState
      ? {
          coachingState: {
            ...bootstrap.coachingState,
            nextStep,
          },
        }
      : {}),
  };
}

function previewWorkspaceAdmissionStatus(
  bootstrap: BrowserPreviewBootstrap,
): PreviewWorkspaceAdmissionState | undefined {
  const status = bootstrap.memory?.workspace?.trainerWorkspace?.status;
  return status === "root-missing" ||
    status === "project-found" ||
    status === "managed" ||
    status === "browse" ||
    status === "ignored"
    ? status
    : undefined;
}

function previewWorkspaceAdmissionDetail(
  status: PreviewWorkspaceAdmissionState,
  copy: ReturnType<typeof resolveCopy>,
): string {
  switch (status) {
    case "root-missing":
      return copy.workspaceAdmissionRootMissingDetail;
    case "project-found":
      return copy.workspaceAdmissionProjectFoundDetail;
    case "managed":
      return copy.workspaceAdmissionManagedDetail;
    case "browse":
      return copy.workspaceAdmissionBrowseDetail;
    case "ignored":
      return copy.workspaceAdmissionIgnoredDetail;
  }
}

function previewWorkspaceAdmissionBlockedResult(
  status: PreviewWorkspaceAdmissionState | undefined,
  copy: ReturnType<typeof resolveCopy>,
): BrowserPreviewActionResult {
  return {
    tone: "info",
    message: previewWorkspaceAdmissionDetail(status ?? "root-missing", copy),
  };
}

function previewWorkspaceAdmissionTransition(
  commandId: string | undefined,
  bootstrap: BrowserPreviewBootstrap,
  copy: ReturnType<typeof resolveCopy>,
): BrowserPreviewActionResult | undefined {
  if (
    commandId !== trainerCommands.chooseTrainerWorkspaceRoot &&
    commandId !== trainerCommands.adoptWorkspaceProject &&
    commandId !== trainerCommands.browseWorkspaceProject &&
    commandId !== trainerCommands.ignoreWorkspaceProject &&
    commandId !== trainerCommands.deleteWorkspaceProject
  ) {
    return undefined;
  }

  const status = previewWorkspaceAdmissionStatus(bootstrap);
  if (commandId === trainerCommands.chooseTrainerWorkspaceRoot) {
    return status === undefined || status === "root-missing"
      ? {
          patch: workspaceAdmissionPatch(bootstrap, "project-found", copy),
          tone: "success",
          message: copy.workspaceAdmissionProjectFoundDetail,
        }
      : previewWorkspaceAdmissionBlockedResult(status, copy);
  }

  if (commandId === trainerCommands.deleteWorkspaceProject) {
    return status === "managed"
      ? {
          patch: workspaceAdmissionDeletePatch(bootstrap),
          tone: "success",
          message: copy.workspaceAdmissionProjectFoundDetail,
        }
      : previewWorkspaceAdmissionBlockedResult(status, copy);
  }

  if (status === "project-found" || status === "browse" || status === "ignored") {
    const targetStatus =
      commandId === trainerCommands.adoptWorkspaceProject
        ? "managed"
        : commandId === trainerCommands.browseWorkspaceProject
          ? "browse"
          : "ignored";
    if (targetStatus !== status) {
      return {
        patch: workspaceAdmissionPatch(bootstrap, targetStatus, copy),
        tone: "success",
        message: previewWorkspaceAdmissionDetail(targetStatus, copy),
      };
    }
  }

  return previewWorkspaceAdmissionBlockedResult(status, copy);
}

function previewWorkspaceMutationGate(
  commandId: string | undefined,
  bootstrap: BrowserPreviewBootstrap,
  copy: ReturnType<typeof resolveCopy>,
): BrowserPreviewActionResult | undefined {
  if (!commandId || !PREVIEW_WORKSPACE_MUTATION_COMMAND_IDS.has(commandId)) {
    return undefined;
  }

  const status = previewWorkspaceAdmissionStatus(bootstrap);
  return status && status !== "managed"
    ? previewWorkspaceAdmissionBlockedResult(status, copy)
    : undefined;
}

export function runBrowserPreviewAction(
  action: WebviewAction,
  bootstrap: BrowserPreviewBootstrap,
  language: ComposerLanguage,
): BrowserPreviewActionResult {
  const copy = copyFor(language);
  const uiCopy = resolveCopy(language);
  const workspaceCopy = resolveCopy(language);
  const resultCopy = previewResultCopy(language);
  const commandId = commandIdForAction(action);

  const workspaceTransition = previewWorkspaceAdmissionTransition(
    commandId,
    bootstrap,
    workspaceCopy,
  );
  if (workspaceTransition) {
    return workspaceTransition;
  }

  // The host owns window trust in VS Code; the preview owns it here. Without
  // this emulation the preview could never confirm trust, and every
  // trust-gated surface (training cards, attestation) stayed dead forever.
  if (commandId === trainerCommands.trustWorkspaceWindow) {
    return {
      patch: {
        memory: {
          ...bootstrap.memory,
          workspace: {
            ...(bootstrap.memory?.workspace ?? {}),
            windowTrusted: true,
          },
        },
      },
      tone: "success",
      message: workspaceCopy.workspaceRootReady,
    };
  }

  if (commandId === trainerCommands.refreshMemory || commandId === trainerCommands.userIdentityRefresh) {
    return {
      tone: "success",
      message: resultCopy.refreshedCoachingState,
    };
  }

  if (commandId === trainerCommands.userProfileSave) {
    const raw =
      action.type === "command/execute" ? asRecord(action.payload.payload) ?? {} : {};
    const existingGlobal: GlobalUserProfile = bootstrap.memory.globalUserProfile ??
      bootstrap.globalUserProfile ?? {
        ownerId: "__default__",
        name: bootstrap.profile?.learnerName ?? "",
        background: bootstrap.profile?.background ?? "",
        longTermGoals: bootstrap.profile?.goals ?? [],
        weeklyHours: bootstrap.profile?.weeklyHours ?? 4,
        teachingStyle: "balanced",
        answerPolicy: "coach-first",
        responseLanguage: language,
        learnerInstructions: "",
        preferredLibraries: [],
        customSkills: bootstrap.memory?.workspace?.coachDefaults?.customSkills ?? [],
      };
    const nextGlobal =
      normalizeGlobalUserProfile({
        ...existingGlobal,
        ...raw,
      }) ?? existingGlobal;
    const nextProfile = mergeCanonicalUserProfile({
      snapshotProfile: bootstrap.profile,
      globalUserProfile: nextGlobal,
      projectOverride: bootstrap.memory.projectProfileOverride,
      memoryWorkspace: bootstrap.memory.workspace,
      fallback: bootstrap.profile,
    });
    return {
      patch: {
        profile: nextProfile,
        globalUserProfile: nextGlobal,
        memory: {
          ...bootstrap.memory,
          globalUserProfile: nextGlobal,
          workspace: {
            ...bootstrap.memory.workspace,
            coachDefaults: {
              ...(bootstrap.memory.workspace?.coachDefaults ?? {}),
              customSkills: nextGlobal.customSkills,
            },
          },
        },
      },
      tone: "success",
      message: resultCopy.savedCoachingProfile,
    };
  }

  if (commandId === trainerCommands.userSkillsSave) {
    const raw =
      action.type === "command/execute" ? asRecord(action.payload.payload) ?? {} : {};
    const skills = normalizeTrainerCustomSkills(raw.skills ?? raw.customSkills) ?? [];
    const currentGlobal = bootstrap.memory.globalUserProfile ?? bootstrap.globalUserProfile;
    const nextGlobal = currentGlobal ? { ...currentGlobal, customSkills: skills } : undefined;
    return {
      patch: {
        ...(nextGlobal ? { globalUserProfile: nextGlobal } : {}),
        memory: {
          ...bootstrap.memory,
          ...(nextGlobal ? { globalUserProfile: nextGlobal } : {}),
          workspace: {
            ...bootstrap.memory.workspace,
            coachDefaults: {
              ...(bootstrap.memory.workspace?.coachDefaults ?? {}),
              customSkills: skills,
            },
          },
        },
      },
      tone: "success",
      message: resultCopy.savedPersonalSkills,
    };
  }

  if (commandId === trainerCommands.userMemoryCreate) {
    const raw =
      action.type === "command/execute" ? asRecord(action.payload.payload) ?? {} : {};
    const content = typeof raw.content === "string" ? raw.content.trim() : "";
    if (!content) {
      return { tone: "error", message: resultCopy.memoryContentRequired };
    }
    const now = new Date().toISOString();
    const kind = (typeof raw.kind === "string" ? raw.kind : "preference") as PersonalMemoryKind;
    const created: PersonalMemoryItem = {
      id: `pm-preview-${Date.now().toString(36)}`,
      kind,
      content,
      provenance: "explicit_user",
      status: "active",
      confirmedByUser: true,
      createdAt: now,
      updatedAt: now,
    };
    const existing = bootstrap.memory.personalMemoryItems ?? [];
    return {
      patch: {
        memory: {
          ...bootstrap.memory,
          personalMemoryItems: [created, ...existing],
        },
      },
      tone: "success",
      message: resultCopy.savedPersonalMemory,
    };
  }

  if (
    commandId === trainerCommands.userMemoryUpdate ||
    commandId === trainerCommands.userMemoryConfirm ||
    commandId === trainerCommands.userMemoryDelete
  ) {
    const raw =
      action.type === "command/execute" ? asRecord(action.payload.payload) ?? {} : {};
    const memoryId = String(raw.id ?? raw.memoryId ?? "").trim();
    if (!memoryId) {
      return { tone: "error", message: resultCopy.memoryItemIdRequired };
    }
    const existing = bootstrap.memory.personalMemoryItems ?? [];
    const now = new Date().toISOString();
    const nextItems =
      commandId === trainerCommands.userMemoryDelete
        ? existing.filter((item) => item.id !== memoryId)
        : existing.map((item) =>
            item.id === memoryId
              ? {
                  ...item,
                  ...(typeof raw.content === "string" && raw.content.trim()
                    ? { content: raw.content.trim() }
                    : {}),
                  ...(typeof raw.kind === "string" && raw.kind.trim()
                    ? { kind: raw.kind as PersonalMemoryKind }
                    : {}),
                  ...(commandId === trainerCommands.userMemoryConfirm
                    ? { confirmedByUser: true, status: "active" as PersonalMemoryStatus }
                    : typeof raw.status === "string"
                      ? { status: raw.status as PersonalMemoryStatus }
                      : {}),
                  updatedAt: now,
                }
              : item,
          );
    return {
      patch: {
        memory: {
          ...bootstrap.memory,
          personalMemoryItems: nextItems,
        },
      },
      tone: "success",
      message: resultCopy.updatedPersonalMemory,
    };
  }

  if (commandId === trainerCommands.userSoulSave) {
    const raw =
      action.type === "command/execute" ? asRecord(action.payload.payload) ?? {} : {};
    const content = typeof raw.content === "string" ? raw.content : "";
    const existingFiles = bootstrap.memory.identityFiles;
    const now = new Date().toISOString();
    const nextSoul = {
      ...(existingFiles?.soul ?? {
        name: "SOUL.md",
        path: "Identity/SOUL.md",
        editable: true,
        readOnly: false,
      }),
      exists: true,
      content,
      updatedAt: now,
    };
    const nextIdentityFiles = {
      ...existingFiles,
      identityDir: existingFiles?.identityDir ?? "Identity",
      soul: nextSoul,
    };
    return {
      patch: {
        memory: {
          ...bootstrap.memory,
          identityFiles: nextIdentityFiles,
        },
      },
      tone: "success",
      message: resultCopy.savedSoul,
    };
  }

  const workspaceMutationBlock = previewWorkspaceMutationGate(commandId, bootstrap, workspaceCopy);
  if (workspaceMutationBlock) {
    return workspaceMutationBlock;
  }

  if (commandId === trainerCommands.generatePlan) {
    if (hasFormalPreviewPlan(bootstrap) && bootstrap.plan.frozen) {
      return { tone: "error", message: copy.planFrozen };
    }
    return {
      patch: buildGoalAwarePreviewPlanPatch(bootstrap, language),
      tone: "success",
      message: copy.generateSucceeded,
    };
  }

  if (commandId === trainerCommands.updatePlan) {
    const frozen =
      action.type === "plan/freeze"
        ? action.payload.frozen
        : action.type === "command/execute" &&
            action.payload.payload &&
            typeof action.payload.payload === "object" &&
            "frozen" in action.payload.payload
          ? Boolean(action.payload.payload.frozen)
          : true;
    const patch = updatePlanFreezePatch(bootstrap, language, frozen);
    if (!patch) {
      return { tone: "error", message: copy.missingPlan };
    }
    return {
      patch,
      tone: "success",
      message: frozen ? copy.planFrozen : copy.planResumed,
    };
  }

  if (commandId === trainerCommands.nextTask) {
    if (!hasFormalPreviewPlan(bootstrap)) {
      return { tone: "error", message: copy.missingPlan };
    }
    const task = buildPreviewTask(bootstrap.plan, language);
    return {
      patch: { task },
      tone: "success",
      message: copy.taskReady(task.title),
    };
  }

  if (commandId === trainerCommands.openResource) {
    const resource = resourceForAction(bootstrap, action);
    if (!resource) {
      return { tone: "error", message: copy.unsupported };
    }
    return {
      patch: {
        memory: {
          ...bootstrap.memory,
          selectedResourceDetail: resource,
        },
      },
      tone: "info",
      message: copy.resourceOpened(resource.title),
    };
  }

  if (commandId === trainerCommands.indexResources) {
    return {
      patch: refreshResourcesPatch(bootstrap),
      tone: "success",
      message: copy.resourcesRefreshed(bootstrap.resources?.length ?? 0),
    };
  }

  if (commandId === trainerCommands.trainingGenerateCard) {
    const patch = buildPreviewTrainingCardPatch(
      bootstrap,
      language,
      requestedPreviewTrainingCardType(action),
    );
    if (!patch) {
      return { tone: "error", message: copy.unsupported };
    }
    return {
      patch,
      tone: "success",
      message: copy.trainingCardReady,
    };
  }

  if (commandId === trainerCommands.evaluateCurrentFile) {
    return {
      tone: "error",
      message: copy.evaluateCurrentFileMissing,
    };
  }

  // Candidate governance (importance, priority, merge, library) is a decision
  // the learner makes on the card. The browser preview records it locally so
  // the card stays usable without a live sidecar.
  if (
    commandId === trainerCommands.trainingCardMarkImportant ||
    commandId === trainerCommands.trainingCardSetPriority ||
    commandId === trainerCommands.trainingCardMerge ||
    commandId === trainerCommands.trainingCardLibrary
  ) {
    const payload =
      action.type === "command/execute" &&
      action.payload.payload &&
      typeof action.payload.payload === "object"
        ? (action.payload.payload as {
            cardId?: string;
            important?: boolean;
            priority?: number;
            keepCardId?: string;
            duplicateCardIds?: string[];
          })
        : undefined;
    const summary =
      commandId === trainerCommands.trainingCardMarkImportant
        ? resultCopy.markCandidateImportant(Boolean(payload?.important))
        : commandId === trainerCommands.trainingCardSetPriority
          ? resultCopy.setCandidatePriority(payload?.priority ?? 0)
          : commandId === trainerCommands.trainingCardMerge
            ? resultCopy.mergeDuplicateCandidates
            : resultCopy.reviewCandidateLibrary;
    // The learner's decision applies to the local candidate list, so the card
    // keeps its siblings and the next decision stays available.
    const candidates = (bootstrap.workspaceTrainingState?.trainingCardCandidates ?? []).map((candidate) => {
      if (candidate.cardId === payload?.cardId) {
        return commandId === trainerCommands.trainingCardMarkImportant
          ? { ...candidate, important: payload?.important }
          : commandId === trainerCommands.trainingCardSetPriority
            ? { ...candidate, cardPriority: payload?.priority }
            : candidate;
      }
      if (commandId === trainerCommands.trainingCardMerge
        && (payload?.duplicateCardIds ?? []).includes(candidate.cardId)) {
        return { ...candidate, mergedInto: payload?.keepCardId };
      }
      return candidate;
    });
    return {
      patch: {
        ...buildPreviewTrainingActionPatch(bootstrap, language, {
          eventType: "training_candidate_governance",
          summary,
          detail: resultCopy.localTrainingStateOnly,
          selectedCardStatus: "candidate",
          nextStep: uiCopy.trainingRecordStep,
          coachScenario: "task",
          learnerSignal: "curious",
          followup: uiCopy.trainingRecordStep,
          handoffStatus: "in_progress",
          nextHopStatus: "accepted",
          nextHopSummary: resultCopy.candidateDecisionRecorded,
        }),
        workspaceTrainingState: {
          ...bootstrap.workspaceTrainingState,
          trainingCardCandidates: candidates,
          // The decision applies to the card the learner is looking at, not to
          // whatever card the preview fixture happens to carry.
          ...(payload?.cardId || payload?.keepCardId
            ? {
                selectedCardId: payload.cardId ?? payload.keepCardId,
                selectedCardStatus: "candidate",
              }
            : {}),
        },
      },
      tone: "success",
      message: resultCopy.candidateDecisionMessage,
    };
  }

  if (commandId === trainerCommands.trainingCardStatusTransition) {
    const payload =
      action.type === "command/execute" &&
      action.payload.payload &&
      typeof action.payload.payload === "object"
        ? (action.payload.payload as { cardId?: string; newStatus?: string; reason?: string })
        : undefined;
    return {
      patch: buildPreviewTrainingActionPatch(bootstrap, language, {
        eventType: "training_card_status_transition",
        summary: resultCopy.moveCardToStatus(payload?.newStatus ?? resultCopy.nextLocalStatus),
        detail: payload?.reason
          ? resultCopy.reasonDetail(payload.reason)
          : resultCopy.localTrainingStateOnly,
        selectedCardStatus: payload?.newStatus?.trim() || "in_progress",
        nextStep: uiCopy.trainingRecordStep,
        coachScenario: "task",
        learnerSignal: "curious",
        followup: uiCopy.trainingRecordStep,
        handoffStatus: payload?.newStatus?.trim() || "in_progress",
        nextHopStatus: "accepted",
        nextHopSummary: resultCopy.cardMovedForward,
      }),
      tone: "success",
      message: resultCopy.cardStatusUpdatedMessage,
    };
  }

  if (commandId === trainerCommands.trainingFlashcardAnswer) {
    const payload =
      action.type === "command/execute" &&
      action.payload.payload &&
      typeof action.payload.payload === "object"
        ? (action.payload.payload as { cardId?: string; learnerAnswer?: string; answer?: string })
        : undefined;
    const answer = payload?.learnerAnswer?.trim() || payload?.answer?.trim() || "";
    return {
      patch: buildPreviewTrainingActionPatch(bootstrap, language, {
        eventType: "training_flashcard_answer",
        summary: resultCopy.flashcardAnswerSummary,
        detail: resultCopy.flashcardAnswerDetail,
        selectedCardStatus: "answered",
        nextStep: uiCopy.trainingReturnToCoach,
        coachScenario: "task",
        learnerSignal: "curious",
        followup: uiCopy.trainingReturnToCoach,
        partialProgress: resultCopy.flashcardAnswerCaptured(answer),
        handoffStatus: "answered",
        nextHopStatus: "accepted",
        nextHopSummary: resultCopy.flashcardAnswerReady,
      }),
      tone: "success",
      message: resultCopy.flashcardAnswerMessage,
    };
  }

  if (commandId === trainerCommands.trainingPracticeReturn) {
    const payload =
      action.type === "command/execute" &&
      action.payload.payload &&
      typeof action.payload.payload === "object"
        ? (action.payload.payload as {
            cardId?: string;
            passed?: boolean;
            summary?: string;
            nextStep?: string;
            focusArea?: string;
          })
        : undefined;
    return {
      patch: buildPreviewTrainingActionPatch(bootstrap, language, {
        eventType: "training_practice_return",
        summary: resultCopy.practiceReturnSummary,
        detail: payload?.summary?.trim()
          ? resultCopy.practiceReturnDetail(payload.summary.trim())
          : resultCopy.practiceReturnSignalOnly,
        selectedCardStatus: payload?.passed ? "returned" : "verification_required",
        nextStep: uiCopy.trainingReturnToCoach,
        coachScenario: "review",
        learnerSignal: "curious",
        verifiedResult:
          payload?.passed === true
            ? payload?.summary?.trim() || resultCopy.practiceVerifiedLocally
            : undefined,
        followup: uiCopy.trainingReturnToCoach,
        returnMode: payload?.passed === true ? "result" : "verification_required",
        handoffStatus: payload?.passed === true ? "returned" : "verification_required",
        nextHopStatus: payload?.passed === true ? "accepted" : "verification_required",
        nextHopSummary: payload?.nextStep?.trim() || resultCopy.returnPracticeResultToCoach,
      }),
      tone: "success",
      message: resultCopy.practiceReturnMessage,
    };
  }

  if (commandId === trainerCommands.trainingReflect) {
    const payload =
      action.type === "command/execute" &&
      action.payload.payload &&
      typeof action.payload.payload === "object"
        ? (action.payload.payload as { cardId?: string; handoffId?: string; reflection?: string })
        : undefined;
    return {
      patch: buildPreviewTrainingActionPatch(bootstrap, language, {
        eventType: "training_reflect",
        summary: resultCopy.reflectionSummary,
        detail: payload?.reflection?.trim()
          ? resultCopy.reflectionCaptured(payload.reflection.trim())
          : resultCopy.reflectionStepOnly,
        selectedCardStatus: "reflected",
        nextStep: uiCopy.trainingReturnToCoach,
        coachScenario: "review",
        learnerSignal: "curious",
        followup: uiCopy.trainingReturnToCoach,
        partialProgress: payload?.reflection?.trim() || resultCopy.reflectionCaptured(""),
        returnMode: "return_required",
        handoffStatus: "ready_to_return",
        nextHopStatus: "return_required",
        nextHopSummary: resultCopy.reflectionReady,
      }),
      tone: "success",
      message: resultCopy.reflectionMessage,
    };
  }

  if (commandId === trainerCommands.trainingReturn) {
    const payload =
      action.type === "command/execute" &&
      action.payload.payload &&
      typeof action.payload.payload === "object"
        ? (action.payload.payload as { cardId?: string; handoffId?: string })
        : undefined;
    return {
      patch: buildPreviewTrainingActionPatch(bootstrap, language, {
        eventType: "training_return",
        summary: resultCopy.localHandoffSummary,
        detail: resultCopy.noRealWorkspaceHandoff,
        selectedCardStatus: "returned",
        nextStep: uiCopy.trainingReturnToCoach,
        coachScenario: "review",
        learnerSignal: "curious",
        followup: uiCopy.trainingReturnToCoach,
        returnMode: "result",
        handoffStatus: "returned",
        nextHopStatus: "continued_in_chat",
        nextHopSummary: resultCopy.localReturnCompleted(payload?.handoffId?.trim() ?? ""),
      }),
      tone: "success",
      message: resultCopy.returnCompletedMessage,
    };
  }

  if (commandId === trainerCommands.evidenceEnqueue) {
    const payload =
      action.type === "command/execute" &&
      action.payload.payload &&
      typeof action.payload.payload === "object"
        ? (action.payload.payload as {
            waitingComposer?: boolean;
            source?: string;
            summary?: string;
            concepts?: string[];
            outcome?: string;
            sourceCardId?: string;
            targetPlanStageId?: string;
            confidence?: number;
          })
        : undefined;
    const waitingComposer = payload?.waitingComposer === true;
    const submitted = payload?.summary?.trim() ?? "";
    if (waitingComposer && !submitted) {
      return { tone: "info", message: copy.unsupported };
    }
    const now = new Date().toISOString();
    return {
      patch: buildPreviewTrainingActionPatch(bootstrap, language, {
        eventType: "evidence_enqueue",
        summary: resultCopy.evidenceQueueSummary,
        detail: resultCopy.evidenceQueueDetail,
        selectedCardStatus: "evidence_queued",
        nextStep: uiCopy.trainingRecordStep,
        coachScenario: "review",
        learnerSignal: "curious",
        followup: uiCopy.trainingRecordStep,
        returnMode: "result",
        handoffStatus: "evidence_queued",
        nextHopStatus: "accepted",
        nextHopSummary: resultCopy.evidenceQueueAdvanced,
        evidenceItem: {
          id: `browser-preview-evidence-${now}`,
          summary: waitingComposer
            ? submitted
            : payload?.summary?.trim() || resultCopy.evidenceQueuedLocally,
          source: waitingComposer
            ? "plan_runtime_verify"
            : payload?.source?.trim() || "browser_preview_simulation",
          concepts: Array.isArray(payload?.concepts) ? payload.concepts : [],
          outcome: waitingComposer ? "partial" : payload?.outcome?.trim() || "pass",
          confidence: waitingComposer
            ? 0
            : typeof payload?.confidence === "number"
              ? payload.confidence
              : 0.75,
          timestamp: now,
          sourceCardId: payload?.sourceCardId?.trim(),
          targetPlanStageId: payload?.targetPlanStageId?.trim(),
        },
      }),
      tone: "success",
      message: resultCopy.evidenceQueuedMessage,
    };
  }

  return { tone: "info", message: copy.unsupported };
}

export function isCompletedBrowserPreviewResourceIndex(value: unknown): boolean {
  const record = asRecord(value);
  return (
    (record?.parse_status ?? record?.parseStatus) === "parsed" &&
    (record?.index_status ?? record?.indexStatus) === "indexed"
  );
}
