/**
 * Share & export utilities for coach messages and full sessions (§四十八: extracted from App.tsx).
 * Pure functions — no React or state dependencies.
 */

import type { ComposerLanguage, ConversationMessage } from "./types";
import { withPreviewSidecarTokenHeaders } from "./browserPreviewAdapter";
import { buildV1Url } from "./v1Contract";
import {
  formatChatConversationMarkdown,
  formatChatReplyMarkdown,
  sanitizeExportFilename,
  stripUntrustedWebPageContext,
} from "../../../../shared/src/chatExport";

export { sanitizeExportFilename, stripUntrustedWebPageContext };

type ExportStatusCopy = {
  exported: string;
  empty: string;
  failed: string;
  previewPdfHint: string;
};

const EXPORT_STATUS_TEXT: Record<ComposerLanguage, ExportStatusCopy> = {
  "zh-CN": {
    exported: "已导出 {file}",
    empty: "当前没有可导出的对话内容。",
    failed: "导出失败，请稍后重试。",
    previewPdfHint: "纯静态预览不支持生成 PDF，连接本地服务后即可导出。",
  },
  "en-US": {
    exported: "Exported {file}",
    empty: "Nothing to export in this conversation.",
    failed: "Export failed. Please try again.",
    previewPdfHint: "Static fixture preview cannot render PDF; connect the local service to export.",
  },
  "es-ES": {
    exported: "Exportado {file}",
    empty: "No hay contenido para exportar en esta conversación.",
    failed: "Error al exportar. Inténtalo de nuevo.",
    previewPdfHint: "La vista previa estática no genera PDF; conecta el servicio local para exportar.",
  },
  "fr-FR": {
    exported: "{file} exporté",
    empty: "Aucun contenu à exporter dans cette conversation.",
    failed: "Échec de l’exportation. Veuillez réessayer.",
    previewPdfHint: "L’aperçu statique ne génère pas de PDF ; connectez le service local pour exporter.",
  },
  "de-DE": {
    exported: "{file} exportiert",
    empty: "In dieser Unterhaltung gibt es nichts zu exportieren.",
    failed: "Export fehlgeschlagen. Bitte erneut versuchen.",
    previewPdfHint: "Die statische Vorschau erzeugt kein PDF; verbinde den lokalen Dienst zum Exportieren.",
  },
  "ja-JP": {
    exported: "{file} を書き出しました",
    empty: "この会話には書き出せる内容がありません。",
    failed: "書き出しに失敗しました。もう一度お試しください。",
    previewPdfHint: "静的プレビューでは PDF を生成できません。ローカルサービス接続後に書き出せます。",
  },
  "ko-KR": {
    exported: "{file} 내보내기 완료",
    empty: "이 대화에 내보낼 내용이 없습니다.",
    failed: "내보내기에 실패했습니다. 다시 시도해 주세요.",
    previewPdfHint: "정적 미리보기에서는 PDF를 생성할 수 없습니다. 로컬 서비스 연결 후 내보내세요.",
  },
  "pt-BR": {
    exported: "{file} exportado",
    empty: "Não há conteúdo para exportar nesta conversa.",
    failed: "Falha ao exportar. Tente novamente.",
    previewPdfHint: "A pré-visualização estática não gera PDF; conecte o serviço local para exportar.",
  },
};

export function exportChatStatusText(
  language: ComposerLanguage,
  kind: keyof ExportStatusCopy,
  fileName?: string,
): string {
  const table = EXPORT_STATUS_TEXT[language] ?? EXPORT_STATUS_TEXT["en-US"];
  const template = table[kind];
  return fileName ? template.replace("{file}", fileName) : template;
}

export function triggerBlobDownload(blob: Blob, fileName: string): boolean {
  const holder = globalThis as typeof globalThis & {
    __TRAINER_LAST_EXPORT_DOWNLOAD__?: { fileName: string; mimeType: string; byteSize: number };
  };
  holder.__TRAINER_LAST_EXPORT_DOWNLOAD__ = {
    fileName,
    mimeType: blob.type,
    byteSize: blob.size,
  };
  if (
    typeof document === "undefined" ||
    typeof URL === "undefined" ||
    typeof URL.createObjectURL !== "function"
  ) {
    return true;
  }
  const objectUrl = URL.createObjectURL(blob);
  try {
    const anchor = document.createElement("a");
    anchor.href = objectUrl;
    anchor.download = fileName;
    anchor.rel = "noopener";
    anchor.style.display = "none";
    document.body.appendChild(anchor);
    anchor.click();
    document.body.removeChild(anchor);
    setTimeout(() => {
      try {
        URL.revokeObjectURL(objectUrl);
      } catch {
        // Ignore revoke errors in synthetic DOM environments.
      }
    }, 1000);
    return true;
  } catch {
    try {
      URL.revokeObjectURL(objectUrl);
    } catch {
      // Ignore revoke errors.
    }
    return false;
  }
}

export function coachReplyMarkdown(
  message: ConversationMessage,
  language: ComposerLanguage,
): { title: string; markdown: string } {
  return formatChatReplyMarkdown(message, language);
}

export function coachConversationMarkdown(
  conversation: readonly ConversationMessage[],
  sessionTitle: string | undefined,
  language: ComposerLanguage,
): { title: string; markdown: string } {
  return formatChatConversationMarkdown(conversation, sessionTitle, language);
}

export async function runBrowserPreviewChatExport(options: {
  format: "markdown" | "pdf";
  title: string;
  markdown: string;
  fileName: string;
  language: ComposerLanguage;
  fixtureMode: boolean;
  ensureSidecarBaseUrl?: () => Promise<string>;
  resolveMarkdown?: () => Promise<{ title?: string; markdown: string } | undefined>;
  renderPdfBlob?: (payload: { title: string; markdown: string; filename: string }) => Promise<Blob>;
}): Promise<{ tone: "info" | "success" | "error"; message: string }> {
  const {
    format,
    language,
    fixtureMode,
    ensureSidecarBaseUrl,
    resolveMarkdown,
    renderPdfBlob,
  } = options;
  let effectiveTitle = options.title;
  let effectiveMarkdown = options.markdown;
  let effectiveFileName = options.fileName;

  if (!effectiveMarkdown.trim() && resolveMarkdown && !fixtureMode) {
    try {
      const resolved = await resolveMarkdown();
      if (resolved?.markdown?.trim()) {
        effectiveMarkdown = resolved.markdown;
        if (resolved.title?.trim()) {
          effectiveTitle = resolved.title.trim();
          effectiveFileName = sanitizeExportFilename(
            effectiveTitle,
            format === "pdf" ? "pdf" : "md",
          );
        }
      }
    } catch {
      return { tone: "error", message: exportChatStatusText(language, "failed") };
    }
  }

  if (!effectiveMarkdown.trim()) {
    return { tone: "info", message: exportChatStatusText(language, "empty") };
  }
  if (format === "markdown") {
    const ok = triggerBlobDownload(
      new Blob([effectiveMarkdown], { type: "text/markdown;charset=utf-8" }),
      effectiveFileName,
    );
    return {
      tone: ok ? "success" : "error",
      message: exportChatStatusText(language, ok ? "exported" : "failed", effectiveFileName),
    };
  }
  if (fixtureMode) {
    return { tone: "info", message: exportChatStatusText(language, "previewPdfHint") };
  }
  try {
    let blob: Blob;
    if (renderPdfBlob) {
      blob = await renderPdfBlob({
        title: effectiveTitle,
        markdown: effectiveMarkdown,
        filename: effectiveFileName,
      });
    } else if (ensureSidecarBaseUrl) {
      const baseUrl = await ensureSidecarBaseUrl();
      const response = await fetch(buildV1Url(baseUrl, "/v1/library/export/render"), {
        method: "POST",
        headers: withPreviewSidecarTokenHeaders({ "Content-Type": "application/json" }),
        body: JSON.stringify({
          title: effectiveTitle,
          markdown: effectiveMarkdown,
          format: "pdf",
          filename: effectiveFileName,
        }),
      });
      if (!response.ok) {
        throw new Error(`HTTP ${response.status}`);
      }
      blob = await response.blob();
    } else {
      throw new Error("PDF export renderer unavailable");
    }
    const ok = triggerBlobDownload(blob, effectiveFileName);
    return {
      tone: ok ? "success" : "error",
      message: exportChatStatusText(language, ok ? "exported" : "failed", effectiveFileName),
    };
  } catch {
    return { tone: "error", message: exportChatStatusText(language, "failed") };
  }
}
