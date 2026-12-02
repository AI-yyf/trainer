/**
 * Share & export utilities for coach messages and full sessions (§四十八: extracted from App.tsx).
 * Pure functions — no React or state dependencies.
 */

import type { ComposerLanguage, ConversationMessage } from "./types";

type ShareLocaleCopy = {
  titleFallback: string;
  conversationFallback: string;
  userHeading: string;
  assistantHeading: string;
  thinkingHeading: string;
  artifactsHeading: string;
  referencesHeading: string;
};

/** §十五: share/export copy in eight languages (no zh/en binary). */
const SHARE_TEXT: Record<ComposerLanguage, ShareLocaleCopy> = {
  "zh-CN": {
    titleFallback: "教练回复",
    conversationFallback: "对话记录",
    userHeading: "你",
    assistantHeading: "Trainer",
    thinkingHeading: "思考摘要",
    artifactsHeading: "### 产物",
    referencesHeading: "### 引用",
  },
  "en-US": {
    titleFallback: "Coach reply",
    conversationFallback: "Conversation",
    userHeading: "You",
    assistantHeading: "Trainer",
    thinkingHeading: "Reasoning summary",
    artifactsHeading: "### Artifacts",
    referencesHeading: "### References",
  },
  "es-ES": {
    titleFallback: "Respuesta del coach",
    conversationFallback: "Conversación",
    userHeading: "Tú",
    assistantHeading: "Trainer",
    thinkingHeading: "Resumen del razonamiento",
    artifactsHeading: "### Productos",
    referencesHeading: "### Referencias",
  },
  "fr-FR": {
    titleFallback: "Réponse du coach",
    conversationFallback: "Conversation",
    userHeading: "Vous",
    assistantHeading: "Trainer",
    thinkingHeading: "Résumé de la réflexion",
    artifactsHeading: "### Produits",
    referencesHeading: "### Références",
  },
  "de-DE": {
    titleFallback: "Coach-Antwort",
    conversationFallback: "Unterhaltung",
    userHeading: "Du",
    assistantHeading: "Trainer",
    thinkingHeading: "Denkzusammenfassung",
    artifactsHeading: "### Artefakte",
    referencesHeading: "### Referenzen",
  },
  "ja-JP": {
    titleFallback: "コーチの回答",
    conversationFallback: "会話記録",
    userHeading: "あなた",
    assistantHeading: "Trainer",
    thinkingHeading: "思考の要約",
    artifactsHeading: "### 生成物",
    referencesHeading: "### 参照",
  },
  "ko-KR": {
    titleFallback: "코치 답변",
    conversationFallback: "대화 기록",
    userHeading: "나",
    assistantHeading: "Trainer",
    thinkingHeading: "사고 요약",
    artifactsHeading: "### 산출물",
    referencesHeading: "### 참조",
  },
  "pt-BR": {
    titleFallback: "Resposta do coach",
    conversationFallback: "Conversa",
    userHeading: "Você",
    assistantHeading: "Trainer",
    thinkingHeading: "Resumo do raciocínio",
    artifactsHeading: "### Produtos",
    referencesHeading: "### Referências",
  },
};

function shareCopy(language: ComposerLanguage): ShareLocaleCopy {
  return SHARE_TEXT[language] ?? SHARE_TEXT["en-US"];
}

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

export function sanitizeExportFilename(title: string, extension: "md" | "pdf"): string {
  const cleaned = String(title ?? "")
    .replace(/[\\/:*?"<>|\u0000-\u001f]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 64);
  const stem = cleaned || "trainer-export";
  return stem.toLowerCase().endsWith(`.${extension}`) ? stem : `${stem}.${extension}`;
}

function coachReplyTitle(
  message: ConversationMessage,
  language: ComposerLanguage,
): string {
  const firstLine = message.body
    .split("\n")
    .map((line) => line.replace(/^[#>*`\-\s]+/, "").trim())
    .find((line) => line.length > 0);
  const fallback = shareCopy(language).titleFallback;
  if (!firstLine) {
    return fallback;
  }
  return firstLine.length > 48 ? `${firstLine.slice(0, 48)}\u2026` : firstLine;
}

export function coachReplyMarkdown(
  message: ConversationMessage,
  language: ComposerLanguage,
): { title: string; markdown: string } {
  const copy = shareCopy(language);
  const title = coachReplyTitle(message, language);
  const sections = [`# ${title}`, ""];
  if (message.body.trim()) {
    sections.push(message.body.trim(), "");
  }
  const artifacts = message.artifacts ?? [];
  if (artifacts.length > 0) {
    sections.push(copy.artifactsHeading.replace(/^###/, "##"));
    for (const artifact of artifacts) {
      const detail = artifact.summary ?? artifact.teaser ?? "";
      sections.push(`- **${artifact.title}**${detail ? ` \u2014 ${detail}` : ""}`);
    }
    sections.push("");
  }
  const attachments = message.attachments ?? [];
  if (attachments.length > 0) {
    sections.push(copy.referencesHeading.replace(/^###/, "##"));
    for (const attachment of attachments) {
      sections.push(`- ${attachment.label}: ${attachment.value}`);
    }
    sections.push("");
  }
  return { title, markdown: sections.join("\n").trim() };
}

export function coachConversationMarkdown(
  conversation: readonly ConversationMessage[],
  sessionTitle: string | undefined,
  language: ComposerLanguage,
): { title: string; markdown: string } {
  const copy = shareCopy(language);
  const firstUserLine = conversation
    .find((msg) => msg.role === "user" && msg.body.trim())
    ?.body.split("\n")
    .map((line) => line.replace(/^[#>*`\-\s]+/, "").trim())
    .find((line) => line.length > 0);
  const rawTitle =
    sessionTitle?.trim() ||
    (firstUserLine
      ? firstUserLine.length > 48
        ? `${firstUserLine.slice(0, 48)}\u2026`
        : firstUserLine
      : copy.conversationFallback);
  const lines: string[] = [`# ${rawTitle}`, ""];
  for (const message of conversation) {
    if (message.role === "system") {
      continue;
    }
    const speaker = message.role === "user" ? copy.userHeading : copy.assistantHeading;
    const stamp = message.timestamp?.trim() ? ` (${message.timestamp.trim()})` : "";
    lines.push(`## ${speaker}${stamp}`, "");
    if (message.body.trim()) {
      lines.push(message.body.trim(), "");
    }
    const artifacts = message.artifacts ?? [];
    if (artifacts.length > 0) {
      lines.push(copy.artifactsHeading);
      for (const artifact of artifacts) {
        const detail = artifact.summary ?? artifact.teaser ?? "";
        lines.push(`- **${artifact.title}**${detail ? ` \u2014 ${detail}` : ""}`);
      }
      lines.push("");
    }
    const attachments = message.attachments ?? [];
    if (attachments.length > 0) {
      lines.push(copy.referencesHeading);
      for (const attachment of attachments) {
        lines.push(`- ${attachment.label}: ${attachment.value}`);
      }
      lines.push("");
    }
  }
  return { title: rawTitle, markdown: lines.join("\n").trim() };
}

export async function runBrowserPreviewChatExport(options: {
  format: "markdown" | "pdf";
  title: string;
  markdown: string;
  fileName: string;
  language: ComposerLanguage;
  fixtureMode: boolean;
  ensureSidecarBaseUrl: () => Promise<string>;
}): Promise<{ tone: "info" | "success" | "error"; message: string }> {
  const { format, title, markdown, fileName, language, fixtureMode, ensureSidecarBaseUrl } = options;
  if (!markdown.trim()) {
    return { tone: "info", message: exportChatStatusText(language, "empty") };
  }
  if (format === "markdown") {
    const ok = triggerBlobDownload(
      new Blob([markdown], { type: "text/markdown;charset=utf-8" }),
      fileName,
    );
    return {
      tone: ok ? "success" : "error",
      message: exportChatStatusText(language, ok ? "exported" : "failed", fileName),
    };
  }
  if (fixtureMode) {
    return { tone: "info", message: exportChatStatusText(language, "previewPdfHint") };
  }
  try {
    const baseUrl = await ensureSidecarBaseUrl();
    const response = await fetch(`${baseUrl}/resource/export/render`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ title, markdown, format: "pdf", filename: fileName }),
    });
    if (!response.ok) {
      throw new Error(`HTTP ${response.status}`);
    }
    const blob = await response.blob();
    const ok = triggerBlobDownload(blob, fileName);
    return {
      tone: ok ? "success" : "error",
      message: exportChatStatusText(language, ok ? "exported" : "failed", fileName),
    };
  } catch {
    return { tone: "error", message: exportChatStatusText(language, "failed") };
  }
}
