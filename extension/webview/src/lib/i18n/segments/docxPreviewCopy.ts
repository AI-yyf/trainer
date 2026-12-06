/** §十五: DOCX preview status and failure copy in eight languages (no zh/en binary). */

import type { ComposerLanguage } from "../../types";

/**
 * Status and failure copy for the DOCX preview surface.
 *
 * Every string here is rendered next to the document, so a locale that goes
 * missing leaves the learner with an empty status line rather than a fallback
 * they can read. The status line is shown for every preview, not only for the
 * error case, which is why the whole set has to be localized rather than just
 * the failure hint.
 */
export type DocxPreviewCopy = {
  preparing: string;
  rendering: string;
  ready: string;
  converted: string;
  failed: string;
  /** `{detail}` is replaced with the raw renderer error, which stays in the renderer's own language. */
  failedWithDetail: string;
  openSourceHint: string;
};

export const DOCX_PREVIEW_COPY: Record<ComposerLanguage, DocxPreviewCopy> = {
  "zh-CN": {
    preparing: "正在准备 DOCX 预览…",
    rendering: "正在渲染 DOCX 预览…",
    ready: "DOCX 预览已就绪",
    converted: "DOCX 预览已转换为 HTML",
    failed: "DOCX 预览失败",
    failedWithDetail: "DOCX 预览失败：{detail}",
    openSourceHint: "请打开源文件，使用 Word 原生编辑器查看。",
  },
  "en-US": {
    preparing: "Preparing DOCX preview…",
    rendering: "Rendering DOCX preview…",
    ready: "DOCX preview ready",
    converted: "DOCX preview converted to HTML",
    failed: "DOCX preview failed",
    failedWithDetail: "DOCX preview failed: {detail}",
    openSourceHint: "Open the source file for the native Word editor.",
  },
  "es-ES": {
    preparing: "Preparando la vista previa de DOCX…",
    rendering: "Renderizando la vista previa de DOCX…",
    ready: "Vista previa de DOCX lista",
    converted: "La vista previa de DOCX se convirtió a HTML",
    failed: "La vista previa de DOCX falló",
    failedWithDetail: "La vista previa de DOCX falló: {detail}",
    openSourceHint: "Abre el archivo de origen para usar el editor nativo de Word.",
  },
  "fr-FR": {
    preparing: "Préparation de l'aperçu DOCX…",
    rendering: "Rendu de l'aperçu DOCX…",
    ready: "Aperçu DOCX prêt",
    converted: "L'aperçu DOCX a été converti en HTML",
    failed: "Échec de l'aperçu DOCX",
    failedWithDetail: "Échec de l'aperçu DOCX : {detail}",
    openSourceHint: "Ouvrez le fichier source pour utiliser l'éditeur Word natif.",
  },
  "de-DE": {
    preparing: "DOCX-Vorschau wird vorbereitet…",
    rendering: "DOCX-Vorschau wird gerendert…",
    ready: "DOCX-Vorschau ist bereit",
    converted: "DOCX-Vorschau wurde in HTML umgewandelt",
    failed: "DOCX-Vorschau fehlgeschlagen",
    failedWithDetail: "DOCX-Vorschau fehlgeschlagen: {detail}",
    openSourceHint: "Öffne die Quelldatei, um den nativen Word-Editor zu verwenden.",
  },
  "ja-JP": {
    preparing: "DOCX プレビューを準備中…",
    rendering: "DOCX プレビューをレンダリング中…",
    ready: "DOCX プレビューの準備ができました",
    converted: "DOCX プレビューを HTML に変換しました",
    failed: "DOCX プレビューに失敗しました",
    failedWithDetail: "DOCX プレビューに失敗しました：{detail}",
    openSourceHint: "ソースファイルを開いて、Word のネイティブエディターで表示してください。",
  },
  "ko-KR": {
    preparing: "DOCX 미리보기를 준비하는 중…",
    rendering: "DOCX 미리보기를 렌더링하는 중…",
    ready: "DOCX 미리보기가 준비되었습니다",
    converted: "DOCX 미리보기를 HTML로 변환했습니다",
    failed: "DOCX 미리보기에 실패했습니다",
    failedWithDetail: "DOCX 미리보기에 실패했습니다: {detail}",
    openSourceHint: "원본 파일을 열어 Word 기본 편집기로 확인하세요.",
  },
  "pt-BR": {
    preparing: "Preparando a prévia do DOCX…",
    rendering: "Renderizando a prévia do DOCX…",
    ready: "Prévia do DOCX pronta",
    converted: "A prévia do DOCX foi convertida em HTML",
    failed: "Falha na prévia do DOCX",
    failedWithDetail: "Falha na prévia do DOCX: {detail}",
    openSourceHint: "Abra o arquivo de origem para usar o editor nativo do Word.",
  },
};

/** The DOCX preview status and failure copy for the learner's language. */
export function docxPreviewCopy(language: ComposerLanguage): DocxPreviewCopy {
  return DOCX_PREVIEW_COPY[language];
}

/**
 * The failure line, with the renderer's own error appended when there is one.
 * The raw detail is not translated: it comes from the renderer, not from us.
 */
export function docxPreviewFailedCopy(
  language: ComposerLanguage,
  detail: string | null,
): string {
  const copy = DOCX_PREVIEW_COPY[language];
  return detail ? copy.failedWithDetail.replace("{detail}", detail) : copy.failed;
}
