import type { ComposerLanguage } from '../../../../shared/src/types';

/**
 * Default bootstrap copy.
 *
 * The host builds the very first `BootstrapData` before the sidecar answers,
 * so these strings are what a learner reads on the first screen. They ship
 * localized per language, mirroring `HOST_COMMAND_COPY`: one stable key per
 * string, every locale present, and the same `{placeholder}` interpolation.
 *
 * Terminology follows the wording already shipped in `HOST_COMMAND_COPY`,
 * `PROVIDER_HOST_COPY` and the webview copy table (模型连接 / model connection,
 * 教练 / Coach, 复习 / review, 计划 / plan, 设置 / Settings). The product name
 * `Trainer` stays untranslated.
 */
export const DEFAULT_BOOTSTRAP_COPY = {
  "sessionLabel": {
    "zh-CN": "新的 Trainer 会话",
    "en-US": "New Trainer session",
    "es-ES": "Nueva sesión de Trainer",
    "fr-FR": "Nouvelle session Trainer",
    "de-DE": "Neue Trainer-Sitzung",
    "ja-JP": "新しい Trainer セッション",
    "ko-KR": "새 Trainer 세션",
    "pt-BR": "Nova sessão do Trainer",
  },
  "learnerName": {
    "zh-CN": "你",
    "en-US": "You",
    "es-ES": "Tú",
    "fr-FR": "Vous",
    "de-DE": "Du",
    "ja-JP": "あなた",
    "ko-KR": "너",
    "pt-BR": "Você",
  },
  "firstGoal": {
    "zh-CN": "先完成模型连接，再开始第一轮训练。",
    "en-US": "Finish the model connection first, then start your first training round.",
    "es-ES": "Primero completa la conexión del modelo y después empieza tu primera ronda de entrenamiento.",
    "fr-FR": "Terminez d'abord la connexion au modèle, puis lancez votre première séance d'entraînement.",
    "de-DE": "Schließe zuerst die Modellverbindung ab und starte dann deine erste Trainingsrunde.",
    "ja-JP": "まずモデル接続を完了させ、それから1回目のトレーニングを始めます。",
    "ko-KR": "먼저 모델 연결을 완료한 뒤 첫 학습을 시작하세요.",
    "pt-BR": "Primeiro conclua a conexão do modelo e depois comece sua primeira rodada de treino.",
  },
  "planPendingTitle": {
    "zh-CN": "计划尚未开始",
    "en-US": "The plan has not started yet",
    "es-ES": "El plan aún no ha empezado",
    "fr-FR": "Le plan n'a pas encore commencé",
    "de-DE": "Der Plan hat noch nicht begonnen",
    "ja-JP": "計画はまだ始まっていません",
    "ko-KR": "계획은 아직 시작되지 않았습니다",
    "pt-BR": "O plano ainda não começou",
  },
  "planWeeklyCadence": {
    "zh-CN": "每周 4 小时",
    "en-US": "4 hours per week",
    "es-ES": "4 horas por semana",
    "fr-FR": "4 heures par semaine",
    "de-DE": "4 Stunden pro Woche",
    "ja-JP": "週4時間",
    "ko-KR": "주 4시간",
    "pt-BR": "4 horas por semana",
  },
  "planPendingSummary": {
    "zh-CN": "完成模型连接后，Trainer 会根据你的项目和对话生成第一条训练主线。",
    "en-US": "Once the model connection is ready, Trainer will build the first training track from your project and your conversations.",
    "es-ES": "Cuando la conexión del modelo esté lista, Trainer creará la primera línea de entrenamiento a partir de tu proyecto y tus conversaciones.",
    "fr-FR": "Une fois la connexion au modèle prête, Trainer créera la première ligne d'entraînement à partir de votre projet et de vos conversations.",
    "de-DE": "Sobald die Modellverbindung steht, erstellt Trainer die erste Trainingslinie aus deinem Projekt und euren Gesprächen.",
    "ja-JP": "モデル接続が完了すると、Trainer はプロジェクトと会話内容から最初の学習テーマを作成します。",
    "ko-KR": "모델 연결이 완료되면 Trainer가 프로젝트와 대화를 바탕으로 첫 학습 주제를 만듭니다.",
    "pt-BR": "Com a conexão do modelo pronta, o Trainer vai montar a primeira trilha de treino a partir do seu projeto e das suas conversas.",
  },
  "taskPendingTitle": {
    "zh-CN": "还没有训练任务",
    "en-US": "No training task yet",
    "es-ES": "Todavía no hay tarea de entrenamiento",
    "fr-FR": "Pas encore de tâche d'entraînement",
    "de-DE": "Noch keine Trainingsaufgabe",
    "ja-JP": "トレーニングタスクはまだありません",
    "ko-KR": "아직 학습 작업이 없습니다",
    "pt-BR": "Ainda não há tarefa de treino",
  },
  "taskPendingDescription": {
    "zh-CN": "先配置模型连接，然后告诉教练你想实现什么。",
    "en-US": "Set up the model connection first, then tell the coach what you want to build.",
    "es-ES": "Configura primero la conexión del modelo y después dile al entrenador qué quieres construir.",
    "fr-FR": "Configurez d'abord la connexion au modèle, puis dites au coach ce que vous voulez réaliser.",
    "de-DE": "Richte zuerst die Modellverbindung ein und sage dem Coach dann, was du bauen möchtest.",
    "ja-JP": "まずモデル接続を設定して、コーチに何を作りたいか伝えてください。",
    "ko-KR": "먼저 모델 연결을 설정한 뒤 코치에게 무엇을 만들지 알려주세요.",
    "pt-BR": "Configure primeiro a conexão do modelo e depois diga ao treinador o que você quer construir.",
  },
  "taskPendingNextAction": {
    "zh-CN": "先完成连接",
    "en-US": "Finish the connection first",
    "es-ES": "Primero completa la conexión",
    "fr-FR": "Terminez d'abord la connexion",
    "de-DE": "Zuerst die Verbindung abschließen",
    "ja-JP": "まず接続を完了させる",
    "ko-KR": "먼저 연결을 완료하세요",
    "pt-BR": "Conclua a conexão primeiro",
  },
  "evaluationPendingHeadline": {
    "zh-CN": "还没有训练评估",
    "en-US": "No training evaluation yet",
    "es-ES": "Todavía no hay evaluación de entrenamiento",
    "fr-FR": "Pas encore d'évaluation d'entraînement",
    "de-DE": "Noch keine Trainingsbewertung",
    "ja-JP": "トレーニング評価はまだありません",
    "ko-KR": "아직 학습 평가가 없습니다",
    "pt-BR": "Ainda não há avaliação de treino",
  },
  "evaluationPendingSummary": {
    "zh-CN": "等教练开始工作后，这里会出现当前实现的判断与下一步建议。",
    "en-US": "Once the coach starts working, you will see here how the current implementation is judged and what to do next.",
    "es-ES": "Cuando el entrenador empiece a trabajar, aquí verás la valoración de la implementación actual y la siguiente recomendación.",
    "fr-FR": "Une fois que le coach aura commencé, vous verrez ici l'évaluation de l'implémentation actuelle et la recommandation suivante.",
    "de-DE": "Sobald der Coach arbeitet, siehst du hier die Bewertung der aktuellen Umsetzung und den nächsten Schritt.",
    "ja-JP": "コーチが動き始めると、ここに現在の実装の評価と次に取る手順が表示されます。",
    "ko-KR": "코치가 작업을 시작하면 여기에 현재 구현에 대한 판단과 다음 단계 제안이 표시됩니다.",
    "pt-BR": "Quando o treinador começar a trabalhar, você verá aqui a avaliação da implementação atual e a próxima recomendação.",
  },
  "evaluationNotRun": {
    "zh-CN": "未运行",
    "en-US": "Not run yet",
    "es-ES": "Todavía no se ha ejecutado",
    "fr-FR": "Pas encore exécuté",
    "de-DE": "Noch nicht ausgeführt",
    "ja-JP": "未実行",
    "ko-KR": "아직 실행되지 않음",
    "pt-BR": "Ainda não executado",
  },
  "evaluationPendingNextStep": {
    "zh-CN": "先完成模型连接。",
    "en-US": "Finish the model connection first.",
    "es-ES": "Primero completa la conexión del modelo.",
    "fr-FR": "Terminez d'abord la connexion au modèle.",
    "de-DE": "Schließe zuerst die Modellverbindung ab.",
    "ja-JP": "まずモデル接続を完了させてください。",
    "ko-KR": "먼저 모델 연결을 완료하세요.",
    "pt-BR": "Primeiro conclua a conexão do modelo.",
  },
  "memoryPendingFocus": {
    "zh-CN": "先完成连接。",
    "en-US": "Finish the connection first.",
    "es-ES": "Primero completa la conexión.",
    "fr-FR": "Terminez d'abord la connexion.",
    "de-DE": "Zuerst die Verbindung abschließen.",
    "ja-JP": "まず接続を完了させてください。",
    "ko-KR": "먼저 연결을 완료하세요.",
    "pt-BR": "Primeiro conclua a conexão.",
  },
  "memoryPendingReviewSummary": {
    "zh-CN": "开始几轮训练后，这里才会出现稳定的复习节奏。",
    "en-US": "A steady review rhythm will show up here after a few training rounds.",
    "es-ES": "Aquí aparecerá un ritmo de revisión estable después de unas rondas de entrenamiento.",
    "fr-FR": "Un rythme de révision stable apparaîtra ici après quelques séances d'entraînement.",
    "de-DE": "Nach ein paar Trainingsrunden wird hier ein stabiler Überprüfungsrhythmus erscheinen.",
    "ja-JP": "数回のトレーニングの後に、ここに安定した復習リズムが表示されます。",
    "ko-KR": "몇 번의 학습을 마치면 여기에 안정적인 복습 리듬이 나타납니다.",
    "pt-BR": "Depois de algumas rodadas de treino, um ritmo de revisão estável aparecerá aqui.",
  },
  "noReviewScheduled": {
    "zh-CN": "当前还没有复习安排。",
    "en-US": "No review is scheduled yet.",
    "es-ES": "Todavía no hay ninguna revisión programada.",
    "fr-FR": "Aucune révision n'est encore planifiée.",
    "de-DE": "Es ist noch keine Überprüfung geplant.",
    "ja-JP": "まだ復習の予定はありません。",
    "ko-KR": "아직 예정된 복습이 없습니다.",
    "pt-BR": "Ainda não há revisão agendada.",
  },
  "coachingPendingSummary": {
    "zh-CN": "先把模型连接起来，再开始你的第一轮教练对话。",
    "en-US": "Connect your model first, then start your first coaching conversation.",
    "es-ES": "Conecta primero tu modelo y después empieza tu primera conversación con el entrenador.",
    "fr-FR": "Connectez d'abord votre modèle, puis commencez votre première conversation de coaching.",
    "de-DE": "Verbinde zuerst dein Modell und starte dann dein erstes Coaching-Gespräch.",
    "ja-JP": "まずモデルをつなぎ、それから最初のコーチとの会話を始めましょう。",
    "ko-KR": "먼저 모델을 연결한 뒤 첫 코치 대화를 시작하세요.",
    "pt-BR": "Conecte o modelo primeiro e depois comece sua primeira conversa com o treinador.",
  },
  "coachingPendingNextStep": {
    "zh-CN": "去设置里保存 provider、base URL、model 和 API key。",
    "en-US": "Save the provider, base URL, model, and API key in Settings.",
    "es-ES": "Guarda el proveedor, la base URL, el modelo y la API key en Ajustes.",
    "fr-FR": "Enregistrez le fournisseur, l'URL de base, le modèle et la clé API dans les Paramètres.",
    "de-DE": "Speichere Anbieter, Basis-URL, Modell und API-Schlüssel in den Einstellungen.",
    "ja-JP": "設定でプロバイダー、ベース URL、モデル、API キーを保存してください。",
    "ko-KR": "설정에서 제공업체, 기본 URL, 모델, API 키를 저장하세요.",
    "pt-BR": "Salve o provedor, a URL base, o modelo e a chave de API nas Configurações.",
  },
  "coachingPendingEncouragement": {
    "zh-CN": "连通之后，我们就能把你的想法压成真正的实现步骤。",
    "en-US": "Once it is connected, we can turn your idea into real implementation steps.",
    "es-ES": "Cuando esté conectado, podremos convertir tu idea en pasos de implementación reales.",
    "fr-FR": "Une fois la connexion établie, nous pourrons transformer votre idée en étapes d'implémentation concrètes.",
    "de-DE": "Sobald die Verbindung steht, machen wir aus deiner Idee echte Umsetzungsschritte.",
    "ja-JP": "つながったら、あなたのアイデアを実際の実装手順にまとめていきます。",
    "ko-KR": "연결되면 아이디어를 실제 구현 단계로 정리해 드릴게요.",
    "pt-BR": "Depois de conectar, conseguimos transformar sua ideia em passos reais de implementação.",
  },
} as const satisfies Record<string, Record<ComposerLanguage, string>>;

export type DefaultBootstrapCopyKey = keyof typeof DEFAULT_BOOTSTRAP_COPY;

/**
 * Language used when a caller cannot resolve one. The zh-CN text is the
 * shipped default of this product, so legacy callers that predate the
 * language argument keep rendering exactly what they rendered before.
 */
export const DEFAULT_BOOTSTRAP_COPY_LANGUAGE: ComposerLanguage = "zh-CN";

export function defaultBootstrapCopy(
  language: ComposerLanguage | undefined,
  key: DefaultBootstrapCopyKey,
  params?: Record<string, string | number>,
): string {
  const entry = DEFAULT_BOOTSTRAP_COPY[key];
  let text: string = entry[language ?? "en-US"] ?? entry["en-US"];
  if (params) {
    for (const [name, value] of Object.entries(params)) {
      text = text.split(`{${name}}`).join(String(value));
    }
  }
  return text;
}
