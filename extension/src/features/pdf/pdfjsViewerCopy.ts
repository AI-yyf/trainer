import type { ComposerLanguage } from '../../../../shared/src/types';

export interface PdfViewerCopy {
  askCoach: string;
  searchPlaceholder: string;
  prevPage: string;
  nextPage: string;
  pageNumber: string;
  zoomOut: string;
  zoomIn: string;
  fitWidth: string;
  prevMatch: string;
  nextMatch: string;
  noMatches: string;
  loading: string;
  loadFailed: string;
  assetsUnavailable: string;
  defaultAskQuestion: string;
}

export const PDF_VIEWER_COPY: Record<ComposerLanguage, PdfViewerCopy> = {
  'zh-CN': {
    askCoach: '问教练',
    searchPlaceholder: '搜索 PDF 正文…',
    prevPage: '上一页',
    nextPage: '下一页',
    pageNumber: '页码',
    zoomOut: '缩小',
    zoomIn: '放大',
    fitWidth: '适应宽度',
    prevMatch: '上一处匹配',
    nextMatch: '下一处匹配',
    noMatches: '无匹配',
    loading: '正在加载 PDF…',
    loadFailed: '无法加载此 PDF 文件，请确认文件完整后重试。',
    assetsUnavailable: 'PDF 渲染资源不可用，请重新安装或构建 Trainer。',
    defaultAskQuestion: '请结合上下文讲懂这段内容。',
  },
  'en-US': {
    askCoach: 'Ask Coach',
    searchPlaceholder: 'Search PDF text…',
    prevPage: 'Previous page',
    nextPage: 'Next page',
    pageNumber: 'Page number',
    zoomOut: 'Zoom out',
    zoomIn: 'Zoom in',
    fitWidth: 'Fit width',
    prevMatch: 'Previous match',
    nextMatch: 'Next match',
    noMatches: 'No matches',
    loading: 'Loading PDF…',
    loadFailed: 'Could not load this PDF file. Check that the file is readable and try again.',
    assetsUnavailable: 'PDF viewer assets unavailable. Please reinstall or rebuild Trainer.',
    defaultAskQuestion: 'Explain this passage in context.',
  },
  'es-ES': {
    askCoach: 'Preguntar al tutor',
    searchPlaceholder: 'Buscar texto en el PDF…',
    prevPage: 'Página anterior',
    nextPage: 'Página siguiente',
    pageNumber: 'Número de página',
    zoomOut: 'Alejar',
    zoomIn: 'Acercar',
    fitWidth: 'Ajustar al ancho',
    prevMatch: 'Coincidencia anterior',
    nextMatch: 'Siguiente coincidencia',
    noMatches: 'Sin resultados',
    loading: 'Cargando PDF…',
    loadFailed: 'No se pudo cargar este archivo PDF. Comprueba que sea legible e inténtalo de nuevo.',
    assetsUnavailable: 'Los recursos del visor PDF no están disponibles. Reinstala o recompila Trainer.',
    defaultAskQuestion: 'Explica este pasaje en su contexto.',
  },
  'fr-FR': {
    askCoach: 'Demander au coach',
    searchPlaceholder: 'Rechercher dans le PDF…',
    prevPage: 'Page précédente',
    nextPage: 'Page suivante',
    pageNumber: 'Numéro de page',
    zoomOut: 'Zoom arrière',
    zoomIn: 'Zoom avant',
    fitWidth: 'Ajuster à la largeur',
    prevMatch: 'Résultat précédent',
    nextMatch: 'Résultat suivant',
    noMatches: 'Aucun résultat',
    loading: 'Chargement du PDF…',
    loadFailed: 'Impossible de charger ce fichier PDF. Vérifiez qu’il est lisible et réessayez.',
    assetsUnavailable: 'Les ressources du lecteur PDF sont indisponibles. Réinstallez ou reconstruisez Trainer.',
    defaultAskQuestion: 'Explique ce passage dans son contexte.',
  },
  'de-DE': {
    askCoach: 'Coach fragen',
    searchPlaceholder: 'Im PDF suchen…',
    prevPage: 'Vorherige Seite',
    nextPage: 'Nächste Seite',
    pageNumber: 'Seitenzahl',
    zoomOut: 'Verkleinern',
    zoomIn: 'Vergrößern',
    fitWidth: 'An Breite anpassen',
    prevMatch: 'Vorheriger Treffer',
    nextMatch: 'Nächster Treffer',
    noMatches: 'Keine Treffer',
    loading: 'PDF wird geladen…',
    loadFailed: 'Diese PDF-Datei konnte nicht geladen werden. Prüfe die Datei und versuche es erneut.',
    assetsUnavailable: 'PDF-Viewer-Dateien fehlen. Bitte Trainer neu installieren oder bauen.',
    defaultAskQuestion: 'Erkläre diese Stelle im Zusammenhang.',
  },
  'ja-JP': {
    askCoach: 'コーチに質問',
    searchPlaceholder: 'PDF内を検索…',
    prevPage: '前のページ',
    nextPage: '次のページ',
    pageNumber: 'ページ番号',
    zoomOut: '縮小',
    zoomIn: '拡大',
    fitWidth: '幅に合わせる',
    prevMatch: '前の一致',
    nextMatch: '次の一致',
    noMatches: '一致なし',
    loading: 'PDF を読み込み中…',
    loadFailed: 'この PDF ファイルを読み込めませんでした。ファイルを確認して再試行してください。',
    assetsUnavailable: 'PDF ビューアーのアセットが見つかりません。Trainer を再インストールしてください。',
    defaultAskQuestion: 'この箇所を文脈に沿って説明してください。',
  },
  'ko-KR': {
    askCoach: '코치에게 질문',
    searchPlaceholder: 'PDF 텍스트 검색…',
    prevPage: '이전 페이지',
    nextPage: '다음 페이지',
    pageNumber: '페이지 번호',
    zoomOut: '축소',
    zoomIn: '확대',
    fitWidth: '너비에 맞춤',
    prevMatch: '이전 결과',
    nextMatch: '다음 결과',
    noMatches: '결과 없음',
    loading: 'PDF 불러오는 중…',
    loadFailed: '이 PDF 파일을 불러올 수 없습니다. 파일 상태를 확인한 뒤 다시 시도하세요.',
    assetsUnavailable: 'PDF 뷰어 리소스를 찾을 수 없습니다. Trainer를 다시 설치하거나 빌드하세요.',
    defaultAskQuestion: '이 부분을 맥락에 맞게 설명해 주세요.',
  },
  'pt-BR': {
    askCoach: 'Perguntar ao coach',
    searchPlaceholder: 'Buscar texto no PDF…',
    prevPage: 'Página anterior',
    nextPage: 'Próxima página',
    pageNumber: 'Número da página',
    zoomOut: 'Diminuir zoom',
    zoomIn: 'Aumentar zoom',
    fitWidth: 'Ajustar à largura',
    prevMatch: 'Resultado anterior',
    nextMatch: 'Próximo resultado',
    noMatches: 'Sem resultados',
    loading: 'Carregando PDF…',
    loadFailed: 'Não foi possível carregar este arquivo PDF. Verifique o arquivo e tente novamente.',
    assetsUnavailable: 'Recursos do visualizador PDF indisponíveis. Reinstale ou recompile o Trainer.',
    defaultAskQuestion: 'Explique este trecho no contexto.',
  },
};

export function resolvePdfViewerCopy(language: ComposerLanguage): PdfViewerCopy {
  return PDF_VIEWER_COPY[language] ?? PDF_VIEWER_COPY['en-US'];
}
