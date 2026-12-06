/** §十五: rich message content chrome copy in eight languages (no zh/en binary). */

import type { ComposerLanguage } from "../../types";

/**
 * Labels around markdown rendering (tables, diagrams, fallback notices).
 * The zh-CN source string is the record key.
 */
const MESSAGE_RICH_CONTENT_TEXT: Record<string, Record<string, string>> = {
  "图表": {
    "en-US": "Diagram",
    "es-ES": "Diagrama",
    "fr-FR": "Diagramme",
    "de-DE": "Diagramm",
    "ja-JP": "図",
    "ko-KR": "다이어그램",
    "pt-BR": "Diagrama",
  },
  "思维导图": {
    "en-US": "Mind map",
    "es-ES": "Mapa mental",
    "fr-FR": "Carte mentale",
    "de-DE": "Mindmap",
    "ja-JP": "マインドマップ",
    "ko-KR": "마인드맵",
    "pt-BR": "Mapa mental",
  },
  "表格": {
    "en-US": "Table",
    "es-ES": "Tabla",
    "fr-FR": "Tableau",
    "de-DE": "Tabelle",
    "ja-JP": "表",
    "ko-KR": "표",
    "pt-BR": "Tabela",
  },
  "图表渲染失败，已回退为原始内容。": {
    "en-US": "Diagram render failed. Showing the raw content instead.",
    "es-ES": "Error al renderizar el diagrama. Se muestra el contenido original.",
    "fr-FR": "Échec du rendu du diagramme. Le contenu brut est affiché à la place.",
    "de-DE": "Diagramm-Rendering fehlgeschlagen. Der Rohinhalt wird angezeigt.",
    "ja-JP": "図の描画に失敗しました。元の内容を表示しています。",
    "ko-KR": "다이어그램 렌더링에 실패했습니다. 원본 내용을 대신 표시합니다.",
    "pt-BR": "Falha ao renderizar o diagrama. Exibindo o conteúdo original.",
  },
  "正在整理显示…": {
    "en-US": "Rendering…",
    "es-ES": "Preparando la vista…",
    "fr-FR": "Mise en forme…",
    "de-DE": "Wird aufbereitet…",
    "ja-JP": "表示を整理しています…",
    "ko-KR": "표시를 정리하는 중…",
    "pt-BR": "Organizando a exibição…",
  },
  "列": {
    "en-US": "column",
    "es-ES": "columna",
    "fr-FR": "colonne",
    "de-DE": "Spalte",
    "ja-JP": "列",
    "ko-KR": "열",
    "pt-BR": "coluna",
  },
  "配图": {
    "en-US": "Figure",
    "es-ES": "Figura",
    "fr-FR": "Figure",
    "de-DE": "Abbildung",
    "ja-JP": "図解",
    "ko-KR": "그림",
    "pt-BR": "Figura",
  },
  "点击放大查看": {
    "en-US": "Click to zoom",
    "es-ES": "Haz clic para ampliar",
    "fr-FR": "Cliquer pour agrandir",
    "de-DE": "Zum Vergrößern klicken",
    "ja-JP": "クリックして拡大",
    "ko-KR": "클릭하여 확대",
    "pt-BR": "Clique para ampliar",
  },
  "关闭预览": {
    "en-US": "Close preview",
    "es-ES": "Cerrar vista previa",
    "fr-FR": "Fermer l'aperçu",
    "de-DE": "Vorschau schließen",
    "ja-JP": "プレビューを閉じる",
    "ko-KR": "미리 보기 닫기",
    "pt-BR": "Fechar visualização",
  },
  "图片加载失败": {
    "en-US": "Image could not be displayed.",
    "es-ES": "No se pudo mostrar la imagen.",
    "fr-FR": "Impossible d'afficher l'image.",
    "de-DE": "Bild konnte nicht angezeigt werden.",
    "ja-JP": "画像を表示できませんでした。",
    "ko-KR": "이미지를 표시할 수 없습니다.",
    "pt-BR": "Não foi possível exibir a imagem.",
  },
  "加载远程图片": {
    "en-US": "Load remote image",
    "es-ES": "Cargar imagen remota",
    "fr-FR": "Charger l’image distante",
    "de-DE": "Externes Bild laden",
    "ja-JP": "外部画像を読み込む",
    "ko-KR": "원격 이미지 불러오기",
    "pt-BR": "Carregar imagem remota",
  },
  "远程图片在你点击之前不会加载，以免对方站点得知你正在阅读。": {
    "en-US": "Remote images stay unloaded until you click, so the site does not learn that you are reading this.",
    "es-ES": "Las imágenes remotas no se cargan hasta que haces clic, para que el sitio no sepa que estás leyendo esto.",
    "fr-FR": "Les images distantes restent déchargées tant que vous ne cliquez pas, pour que le site ne sache pas que vous lisez ceci.",
    "de-DE": "Externe Bilder werden erst nach einem Klick geladen, damit die Seite nicht erfährt, dass du dies liest.",
    "ja-JP": "外部画像はクリックするまで読み込まれません。サイトに閲覧を知られないためです。",
    "ko-KR": "원격 이미지는 클릭하기 전에는 불러오지 않아, 사이트가 이 글을 읽고 있다는 사실을 알지 못합니다.",
    "pt-BR": "Imagens remotas só são carregadas quando você clica, para o site não descobrir que você está lendo isto.",
  },
  "消息渲染组件加载失败。": {
    "en-US": "The message renderer could not be loaded.",
    "es-ES": "No se pudo cargar el renderizador de mensajes.",
    "fr-FR": "Impossible de charger le moteur de rendu des messages.",
    "de-DE": "Der Nachrichten-Renderer konnte nicht geladen werden.",
    "ja-JP": "メッセージのレンダラーを読み込めませんでした。",
    "ko-KR": "메시지 렌더러를 불러오지 못했습니다.",
    "pt-BR": "Não foi possível carregar o renderizador de mensagens.",
  },
  "重试": {
    "en-US": "Retry",
    "es-ES": "Reintentar",
    "fr-FR": "Réessayer",
    "de-DE": "Erneut versuchen",
    "ja-JP": "再試行",
    "ko-KR": "다시 시도",
    "pt-BR": "Tentar novamente",
  },
};

export function messageRichContentCopy(language: ComposerLanguage, key: string): string {
  return MESSAGE_RICH_CONTENT_TEXT[key]?.[language] ?? key;
}

/** The five callout kinds a coach reply can open with. */
export type CalloutKind = "note" | "tip" | "important" | "warning" | "caution";

/**
 * The label every callout kind carries, in all eight languages.
 *
 * The table lives here so the i18n completeness gate can see it: a new
 * language that forgot these labels would fail the gate instead of silently
 * rendering an empty header.
 */
export const CALLOUT_LABELS: Record<ComposerLanguage, Record<CalloutKind, string>> = {
  "zh-CN": {
    note: "说明",
    tip: "提示",
    important: "重点",
    warning: "注意",
    caution: "警示",
  },
  "en-US": {
    note: "Note",
    tip: "Tip",
    important: "Important",
    warning: "Warning",
    caution: "Caution",
  },
  "es-ES": {
    note: "Nota",
    tip: "Consejo",
    important: "Importante",
    warning: "Advertencia",
    caution: "Precaución",
  },
  "fr-FR": {
    note: "Note",
    tip: "Astuce",
    important: "Important",
    warning: "Attention",
    caution: "Prudence",
  },
  "de-DE": {
    note: "Hinweis",
    tip: "Tipp",
    important: "Wichtig",
    warning: "Warnung",
    caution: "Vorsicht",
  },
  "ja-JP": {
    note: "補足",
    tip: "ヒント",
    important: "重要",
    warning: "注意",
    caution: "警告",
  },
  "ko-KR": {
    note: "참고",
    tip: "팁",
    important: "중요",
    warning: "주의",
    caution: "경고",
  },
  "pt-BR": {
    note: "Nota",
    tip: "Dica",
    important: "Importante",
    warning: "Aviso",
    caution: "Cuidado",
  },
};

/** The label a callout kind carries in the learner's language. */
export function calloutLabel(language: ComposerLanguage, kind: CalloutKind): string {
  return CALLOUT_LABELS[language][kind];
}
