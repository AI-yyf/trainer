/** §十五: coach message bubble chrome copy in eight languages (no zh/en binary). */

import type { CoachMessageAction } from "../../../components/coach/CoachMessageBubble";
import type { ComposerLanguage } from "../../types";

/**
 * Chrome copy on a message bubble: the running line, the support-attachment
 * line template, the tool-trail summary, and the quick-actions group label.
 * The zh-CN source string is the record key; {label} / {value} / {n} / {f}
 * are positional slots and the en-US "{s}" slot keeps the historical plural
 * marker (empty for singular counts).
 */
const COACH_MESSAGE_BUBBLE_TEXT: Record<string, Record<string, string>> = {
  "正在核对上下文…": {
    "en-US": "Checking context…",
    "es-ES": "Comprobando el contexto…",
    "fr-FR": "Vérification du contexte…",
    "de-DE": "Kontext wird geprüft…",
    "ja-JP": "コンテキストを確認しています…",
    "ko-KR": "컨텍스트를 확인하는 중…",
    "pt-BR": "Verificando o contexto…",
  },
  "{label}：{value}": {
    "en-US": "{label}: {value}",
    "es-ES": "{label}: {value}",
    "fr-FR": "{label} : {value}",
    "de-DE": "{label}: {value}",
    "ja-JP": "{label}：{value}",
    "ko-KR": "{label}: {value}",
    "pt-BR": "{label}: {value}",
  },
  "已核对 {n} 项上下文": {
    "en-US": "Checked {n} item{s}",
    "es-ES": "Se comprobaron {n} elementos",
    "fr-FR": "{n} éléments vérifiés",
    "de-DE": "{n} Einträge geprüft",
    "ja-JP": "{n} 項目を確認しました",
    "ko-KR": "{n}개 항목을 확인했습니다",
    "pt-BR": "Foram verificados {n} itens",
  },
  "已查阅 {n} 个文件": {
    "en-US": "Read {n} file{s}",
    "es-ES": "Se leyeron {n} archivos",
    "fr-FR": "{n} fichiers lus",
    "de-DE": "{n} Dateien gelesen",
    "ja-JP": "{n} 個のファイルを参照しました",
    "ko-KR": "{n}개 파일을 확인했습니다",
    "pt-BR": "{n} arquivos lidos",
  },
  "，另核对 {k} 项上下文": {
    "en-US": ", checked {k} more item{s}",
    "es-ES": ", {k} elementos más comprobados",
    "fr-FR": ", {k} autres éléments vérifiés",
    "de-DE": ", {k} weitere Einträge geprüft",
    "ja-JP": "、他 {k} 項目を確認",
    "ko-KR": ", 다른 {k}개 항목 확인",
    "pt-BR": ", mais {k} itens verificados",
  },
  "，其中 {f} 步需要重试": {
    "en-US": ", {f} need{s} a retry",
    "es-ES": ", {f} con necesidad de reintento",
    "fr-FR": ", {f} à retenter",
    "de-DE": ", davon {f} erneut zu versuchen",
    "ja-JP": "、うち {f} ステップは再試行が必要",
    "ko-KR": ", 이 중 {f}단계는 재시도 필요",
    "pt-BR": ", {f} precisando de nova tentativa",
  },
  "这一轮没有返回可显示的回复。可以重试或换一种问法。": {
    "en-US": "This turn returned no visible reply. Retry or rephrase the question.",
    "es-ES": "Este turno no devolvió una respuesta visible. Reintenta o reformula la pregunta.",
    "fr-FR": "Ce tour n’a renvoyé aucune réponse visible. Réessayez ou reformulez la question.",
    "de-DE": "Dieser Zug hat keine sichtbare Antwort geliefert. Versuche es erneut oder formuliere die Frage anders.",
    "ja-JP": "このターンは表示できる回答を返しませんでした。再試行するか、質問を言い換えてください。",
    "ko-KR": "이번 턴에는 표시할 수 있는 답변이 없습니다. 다시 시도하거나 질문을 바꿔 주세요.",
    "pt-BR": "Este turno não retornou uma resposta visível. Tente novamente ou reformule a pergunta.",
  },
  "这条回复的快捷操作": {
    "en-US": "Quick actions for this reply",
    "es-ES": "Acciones rápidas para esta respuesta",
    "fr-FR": "Actions rapides pour cette réponse",
    "de-DE": "Schnellaktionen für diese Antwort",
    "ja-JP": "この返信のクイック操作",
    "ko-KR": "이 답변의 빠른 작업",
    "pt-BR": "Ações rápidas para esta resposta",
  },
  "回复已手动停止": {
    "en-US": "Reply stopped",
    "es-ES": "Respuesta detenida",
    "fr-FR": "Réponse arrêtée",
    "de-DE": "Antwort gestoppt",
    "ja-JP": "返信を停止しました",
    "ko-KR": "답변이 중지되었습니다",
    "pt-BR": "Resposta interrompida",
  },
  "已达到单次输出上限，内容尚未写完": {
    "en-US": "Output limit reached before the reply finished",
    "es-ES": "Se alcanzó el límite de salida antes de terminar",
    "fr-FR": "Limite de sortie atteinte avant la fin de la réponse",
    "de-DE": "Ausgabelimit erreicht, bevor die Antwort fertig war",
    "ja-JP": "出力上限に達したため途中で終了しました",
    "ko-KR": "출력 한도에 도달해 답변이 중간에 멈췄습니다",
    "pt-BR": "Limite de saída atingido antes de concluir a resposta",
  },
  "继续生成": {
    "en-US": "Continue",
    "es-ES": "Continuar",
    "fr-FR": "Continuer",
    "de-DE": "Fortsetzen",
    "ja-JP": "続けて生成",
    "ko-KR": "계속 생성",
    "pt-BR": "Continuar",
  },
};

export function coachMessageBubbleCopy(language: ComposerLanguage, key: string): string {
  return COACH_MESSAGE_BUBBLE_TEXT[key]?.[language] ?? key;
}

export const RESEARCH_PREPARATION_TEXT = {
  "zh-CN": { saved: "备课简报已存入资料库。", needs_sources: "添加已建立索引的资料后即可备课。", needs_context: "请在学习项目中保存备课简报。", unavailable: "简报暂未保存，可重试或补充资料。" },
  "en-US": { saved: "Research brief saved in Resources.", needs_sources: "Attach indexed sources to prepare a brief.", needs_context: "Open a learning project to save the brief.", unavailable: "The brief could not be saved. Retry or add sources." },
  "es-ES": { saved: "Informe guardado en Recursos.", needs_sources: "Adjunta fuentes indexadas para preparar el informe.", needs_context: "Abre un proyecto de aprendizaje para guardar el informe.", unavailable: "No se pudo guardar el informe. Reintenta o añade fuentes." },
  "fr-FR": { saved: "Note de recherche enregistrée dans Ressources.", needs_sources: "Joignez des sources indexées pour préparer la note.", needs_context: "Ouvrez un projet d’apprentissage pour enregistrer la note.", unavailable: "La note n’a pas pu être enregistrée. Réessayez ou ajoutez des sources." },
  "de-DE": { saved: "Recherchebericht in Ressourcen gespeichert.", needs_sources: "Füge indexierte Quellen für den Bericht hinzu.", needs_context: "Öffne ein Lernprojekt, um den Bericht zu speichern.", unavailable: "Der Bericht konnte nicht gespeichert werden. Versuche es erneut oder füge Quellen hinzu." },
  "ja-JP": { saved: "調査メモを資料に保存しました。", needs_sources: "調査メモを作成するには、索引済みの資料を添付してください。", needs_context: "学習プロジェクトを開いて調査メモを保存してください。", unavailable: "調査メモを保存できませんでした。再試行するか、資料を追加してください。" },
  "ko-KR": { saved: "연구 브리프를 자료에 저장했습니다.", needs_sources: "브리프를 준비하려면 색인된 자료를 첨부하세요.", needs_context: "학습 프로젝트를 열어 브리프를 저장하세요.", unavailable: "브리프를 저장하지 못했습니다. 다시 시도하거나 자료를 추가하세요." },
  "pt-BR": { saved: "Relatório salvo em Recursos.", needs_sources: "Anexe fontes indexadas para preparar o relatório.", needs_context: "Abra um projeto de aprendizagem para salvar o relatório.", unavailable: "Não foi possível salvar o relatório. Tente novamente ou adicione fontes." },
} satisfies Record<ComposerLanguage, Record<"saved" | "needs_sources" | "needs_context" | "unavailable", string>>;

export const OPEN_RESEARCH_PREPARATION_TEXT = {
  "zh-CN": "查看已保存的备课简报",
  "en-US": "Open saved research brief",
  "es-ES": "Abrir el informe guardado",
  "fr-FR": "Ouvrir la note enregistrée",
  "de-DE": "Gespeicherten Bericht öffnen",
  "ja-JP": "保存済みの調査メモを開く",
  "ko-KR": "저장한 연구 브리프 열기",
  "pt-BR": "Abrir relatório salvo",
} satisfies Record<ComposerLanguage, string>;

/** Labels of the two icons that are not coach actions: the branch icon on a
   reply, and the adjust-and-ask-again icon on a sent message. */
export const MESSAGE_TOOL_LABELS: Record<ComposerLanguage, { branch: string; edit: string }> = {
  "zh-CN": { branch: "从这里开一条支线", edit: "调整后重新发送" },
  "en-US": { branch: "Start a side thread here", edit: "Adjust and send again" },
  "es-ES": { branch: "Abrir una rama aquí", edit: "Ajustar y volver a enviar" },
  "fr-FR": { branch: "Ouvrir une branche ici", edit: "Adjuster et renvoyer" },
  "de-DE": { branch: "Hier einen Nebenzweig beginnen", edit: "Anpassen und erneut senden" },
  "ja-JP": { branch: "ここから枝分かれする", edit: "修正して再送信" },
  "ko-KR": { branch: "여기서 가지 치기", edit: "수정 후 다시 보내기" },
  "pt-BR": { branch: "Abrir uma ramificação aqui", edit: "Ajustar e enviar de novo" },
};

/** The quick-actions group of the learner's own message. */
export const USER_MESSAGE_ACTIONS_LABEL: Record<ComposerLanguage, string> = {
  "zh-CN": "这条消息的快捷操作",
  "en-US": "This message's actions",
  "es-ES": "Acciones de este mensaje",
  "fr-FR": "Actions de ce message",
  "de-DE": "Aktionen zu dieser Nachricht",
  "ja-JP": "このメッセージの操作",
  "ko-KR": "이 메시지의 작업",
  "pt-BR": "Ações desta mensagem",
};

export const INLINE_EDIT_COPY: Record<
  ComposerLanguage,
  { inputLabel: string; save: string; cancel: string }
> = {
  "zh-CN": { inputLabel: "编辑已发送的消息", save: "保存并重发", cancel: "取消" },
  "en-US": { inputLabel: "Edit sent message", save: "Save & send", cancel: "Cancel" },
  "es-ES": { inputLabel: "Editar mensaje enviado", save: "Guardar y enviar", cancel: "Cancelar" },
  "fr-FR": { inputLabel: "Modifier le message envoyé", save: "Enregistrer et envoyer", cancel: "Annuler" },
  "de-DE": { inputLabel: "Gesendete Nachricht bearbeiten", save: "Speichern & senden", cancel: "Abbrechen" },
  "ja-JP": { inputLabel: "送信済みメッセージを編集", save: "保存して再送信", cancel: "キャンセル" },
  "ko-KR": { inputLabel: "보낸 메시지 수정", save: "저장 후 전송", cancel: "취소" },
  "pt-BR": { inputLabel: "Editar mensagem enviada", save: "Salvar e enviar", cancel: "Cancelar" },
};

export const MORE_ACTIONS_TEXT: Record<ComposerLanguage, string> = {
  "zh-CN": "更多操作",
  "en-US": "More actions",
  "es-ES": "Más acciones",
  "fr-FR": "Plus d’actions",
  "de-DE": "Weitere Aktionen",
  "ja-JP": "その他の操作",
  "ko-KR": "추가 작업",
  "pt-BR": "Mais ações",
};

/**
 * The five quick-action icon labels stay a single source of truth: the bubble
 * uses them for `aria-label` and for the `data-action-label` attribute that the
 * CSS hover/focus label renders (`.message-bubble__icon-action::after`) — no
 * native title tooltip, and no second label dictionary.
 */
export const COACH_MESSAGE_ACTION_LABELS: Record<
  ComposerLanguage,
  Record<Exclude<CoachMessageAction, "open-research-brief">, string>
> = {
  "zh-CN": { copy: "复制", share: "分享", "export-markdown": "导出 Markdown", "export-pdf": "导出 PDF", "save-resource": "加入资料库", "save-research-brief": "保存备课简报", "flash-card": "生成闪记卡", "training-card": "生成训练卡候选", "set-goal": "设为目标", retry: "重新生成", continue: "继续生成" },
  "en-US": { copy: "Copy", share: "Share", "export-markdown": "Export Markdown", "export-pdf": "Export PDF", "save-resource": "Save to Resources", "save-research-brief": "Save prep brief", "flash-card": "Draft a flash card", "training-card": "Draft a training card", "set-goal": "Set as goal", retry: "Regenerate", continue: "Continue" },
  "es-ES": { copy: "Copiar", share: "Compartir", "export-markdown": "Exportar Markdown", "export-pdf": "Exportar PDF", "save-resource": "Guardar en Recursos", "save-research-brief": "Guardar preparación", "flash-card": "Proponer una tarjeta flash", "training-card": "Proponer una tarjeta", "set-goal": "Establecer como objetivo", retry: "Regenerar", continue: "Continuar" },
  "fr-FR": { copy: "Copier", share: "Partager", "export-markdown": "Exporter en Markdown", "export-pdf": "Exporter en PDF", "save-resource": "Ajouter aux Ressources", "save-research-brief": "Enregistrer la préparation", "flash-card": "Proposer une carte flash", "training-card": "Proposer une carte", "set-goal": "Définir comme objectif", retry: "Régénérer", continue: "Continuer" },
  "de-DE": { copy: "Kopieren", share: "Teilen", "export-markdown": "Als Markdown exportieren", "export-pdf": "Als PDF exportieren", "save-resource": "In Bibliothek speichern", "save-research-brief": "Vorbereitung speichern", "flash-card": "Lernkarte entwerfen", "training-card": "Kartenentwurf erstellen", "set-goal": "Als Ziel setzen", retry: "Neu generieren", continue: "Fortsetzen" },
  "ja-JP": { copy: "コピー", share: "共有", "export-markdown": "Markdown で書き出す", "export-pdf": "PDF で書き出す", "save-resource": "ライブラリに保存", "save-research-brief": "研究ブリーフを保存", "flash-card": "フラッシュカードを作成", "training-card": "カード案を作成", "set-goal": "目標にする", retry: "再生成", continue: "続けて生成" },
  "ko-KR": { copy: "복사", share: "공유", "export-markdown": "Markdown 내보내기", "export-pdf": "PDF 내보내기", "save-resource": "라이브러리에 저장", "save-research-brief": "준비 브리프 저장", "flash-card": "플래시 카드 초안 만들기", "training-card": "카드 초안 만들기", "set-goal": "목표로 설정", retry: "다시 생성", continue: "계속 생성" },
  "pt-BR": { copy: "Copiar", share: "Compartilhar", "export-markdown": "Exportar Markdown", "export-pdf": "Exportar PDF", "save-resource": "Salvar na Biblioteca", "save-research-brief": "Salvar preparação", "flash-card": "Propor um cartão flash", "training-card": "Propor um cartão", "set-goal": "Definir como meta", retry: "Regenerar", continue: "Continuar" },
};

export const THINKING_BLOCK_COPY: Record<
  ComposerLanguage,
  {
    thinkingLive: string;
    thoughtFor: string;
    thoughtTitle: string;
    expand: string;
    collapse: string;
    loadingDetails: string;
    loadDetailsFailed: string;
    retryLoadDetails: string;
  }
> = {
  "zh-CN": { thinkingLive: "正在思考…", thoughtFor: "已思考 {t}", thoughtTitle: "思考过程", expand: "展开思考过程", collapse: "收起思考过程", loadingDetails: "正在加载完整内容…", loadDetailsFailed: "加载完整内容失败。", retryLoadDetails: "重试" },
  "en-US": { thinkingLive: "Thinking…", thoughtFor: "Thought for {t}", thoughtTitle: "Thinking", expand: "Show thinking", collapse: "Hide thinking", loadingDetails: "Loading full content…", loadDetailsFailed: "Failed to load full content.", retryLoadDetails: "Retry" },
  "es-ES": { thinkingLive: "Pensando…", thoughtFor: "Pensó durante {t}", thoughtTitle: "Razonamiento", expand: "Mostrar razonamiento", collapse: "Ocultar razonamiento", loadingDetails: "Cargando contenido completo…", loadDetailsFailed: "No se pudo cargar el contenido completo.", retryLoadDetails: "Reintentar" },
  "fr-FR": { thinkingLive: "Réflexion…", thoughtFor: "Réfléchi pendant {t}", thoughtTitle: "Réflexion", expand: "Afficher la réflexion", collapse: "Masquer la réflexion", loadingDetails: "Chargement du contenu complet…", loadDetailsFailed: "Échec du chargement du contenu complet.", retryLoadDetails: "Réessayer" },
  "de-DE": { thinkingLive: "Denkt nach…", thoughtFor: "Nachgedacht ({t})", thoughtTitle: "Denkprozess", expand: "Denkprozess anzeigen", collapse: "Denkprozess ausblenden", loadingDetails: "Vollständiger Inhalt wird geladen…", loadDetailsFailed: "Vollständiger Inhalt konnte nicht geladen werden.", retryLoadDetails: "Erneut versuchen" },
  "ja-JP": { thinkingLive: "思考中…", thoughtFor: "{t} 思考しました", thoughtTitle: "思考プロセス", expand: "思考を表示", collapse: "思考を隠す", loadingDetails: "全文を読み込み中…", loadDetailsFailed: "全文を読み込めませんでした。", retryLoadDetails: "再試行" },
  "ko-KR": { thinkingLive: "생각하는 중…", thoughtFor: "{t} 동안 생각함", thoughtTitle: "사고 과정", expand: "사고 과정 보기", collapse: "사고 과정 숨기기", loadingDetails: "전체 내용 불러오는 중…", loadDetailsFailed: "전체 내용을 불러오지 못했습니다.", retryLoadDetails: "다시 시도" },
  "pt-BR": { thinkingLive: "Pensando…", thoughtFor: "Pensou por {t}", thoughtTitle: "Raciocínio", expand: "Mostrar raciocínio", collapse: "Ocultar raciocínio", loadingDetails: "Carregando conteúdo completo…", loadDetailsFailed: "Falha ao carregar o conteúdo completo.", retryLoadDetails: "Tentar novamente" },
};

export const MEMORY_UPDATE_COPY: Record<
  ComposerLanguage,
  {
    remembered: string;
    rememberedMany: string;
    view: string;
    undo: string;
    dismiss: string;
  }
> = {
  "zh-CN": { remembered: "已记住：{text}", rememberedMany: "已记住 {n} 条：{text}", view: "查看", undo: "撤销", dismiss: "关闭记忆更新提示" },
  "en-US": { remembered: "Remembered: {text}", rememberedMany: "Remembered {n}: {text}", view: "View", undo: "Undo", dismiss: "Dismiss memory update" },
  "es-ES": { remembered: "Recordado: {text}", rememberedMany: "Recordados ({n}): {text}", view: "Ver", undo: "Deshacer", dismiss: "Cerrar aviso de memoria" },
  "fr-FR": { remembered: "Mémorisé : {text}", rememberedMany: "{n} éléments mémorisés : {text}", view: "Voir", undo: "Annuler", dismiss: "Fermer l'avis de mémoire" },
  "de-DE": { remembered: "Gemerkt: {text}", rememberedMany: "{n} gemerkt: {text}", view: "Ansehen", undo: "Rückgängig", dismiss: "Hinweis schließen" },
  "ja-JP": { remembered: "記憶しました：{text}", rememberedMany: "{n} 件を記憶：{text}", view: "確認", undo: "取り消す", dismiss: "記憶更新の通知を閉じる" },
  "ko-KR": { remembered: "기억함: {text}", rememberedMany: "{n}건 기억함: {text}", view: "보기", undo: "실행 취소", dismiss: "기억 업데이트 알림 닫기" },
  "pt-BR": { remembered: "Lembrado: {text}", rememberedMany: "{n} lembrados: {text}", view: "Ver", undo: "Desfazer", dismiss: "Dispensar aviso de memória" },
};

export const SCROLL_TO_BOTTOM_COPY: Record<ComposerLanguage, string> = {
  "zh-CN": "回到底部",
  "en-US": "Jump to latest",
  "es-ES": "Ir al final",
  "fr-FR": "Aller en bas",
  "de-DE": "Nach unten",
  "ja-JP": "最新へ移動",
  "ko-KR": "맨 아래로 이동",
  "pt-BR": "Ir para o final",
};
