import type {
  ActiveWorkbenchView,
  ComposerLanguage,
  ConversationMessage,
  MessageAttachment,
} from "../lib/types";

export interface RetryPlan {
  prompt: string;
  attachments: MessageAttachment[];
  activeView: ActiveWorkbenchView;
  branchAnchor?: { anchorMessageId: string; excerpt: string };
}

const CONTINUE_TURN_PROMPTS: Record<ComposerLanguage, string> = {
  "zh-CN": "请紧接上一条最后一句继续补全剩余内容，不要重复前面已经写过的部分。",
  "en-US": "Continue directly from the last sentence of the previous reply without repeating earlier content.",
  "es-ES": "Continúa directamente desde la última frase de la respuesta anterior sin repetir lo ya escrito.",
  "fr-FR": "Poursuivez directement à partir de la dernière phrase de la réponse précédente sans répéter ce qui précède.",
  "de-DE": "Fahre direkt ab dem letzten Satz der vorherigen Antwort fort, ohne bereits Gesagtes zu wiederholen.",
  "ja-JP": "直前の回答の最後の文から続けて、残りの内容を重複なく補完してください。",
  "ko-KR": "이전 답변의 마지막 문장에서 바로 이어서, 이미 작성한 내용을 반복하지 말고 나머지를 완성해 주세요.",
  "pt-BR": "Continue diretamente da última frase da resposta anterior sem repetir o que já foi escrito.",
};

export function buildContinueTurnPrompt(language: ComposerLanguage): string {
  return CONTINUE_TURN_PROMPTS[language] ?? CONTINUE_TURN_PROMPTS["en-US"];
}

export function buildRetryTurnPlan(
  conversation: ConversationMessage[],
  targetMessageId: string,
): RetryPlan | null {
  const index = conversation.findIndex((item) => item.id === targetMessageId);
  let userIndex = -1;
  let userMsg: ConversationMessage | undefined;
  for (let i = index > 0 ? index - 1 : conversation.length - 1; i >= 0; i--) {
    const candidate = conversation[i];
    if (
      candidate.role === "user" &&
      (candidate.body.trim() || (candidate.imagePreviews?.length ?? 0) > 0)
    ) {
      userIndex = i;
      userMsg = candidate;
      break;
    }
  }
  if (!userMsg) {
    return null;
  }
  const prompt = userMsg.body.trim();
  const attachments: MessageAttachment[] = (userMsg.imagePreviews ?? [])
    .map((preview, idx): MessageAttachment | null => {
      const match = /^data:([^;,]+);base64,(.+)$/i.exec(preview.dataUrl || "");
      if (!match) {
        return null;
      }
      return {
        id: preview.id || `retry-img-${idx + 1}`,
        kind: "image",
        name: preview.name,
        mimeType: preview.mimeType || match[1],
        dataBase64: match[2],
      };
    })
    .filter((item): item is MessageAttachment => item !== null);
  const anchorBefore =
    userIndex > 0
      ? conversation
          .slice(0, userIndex)
          .reverse()
          .find((item) => item.role !== "system")
      : undefined;
  const branchAnchor = anchorBefore
    ? {
        anchorMessageId: anchorBefore.id,
        excerpt: anchorBefore.body.replace(/\s+/g, " ").trim().slice(0, 40),
      }
    : conversation.length > 0
      ? {
          anchorMessageId: "__root__",
          excerpt: (prompt || userMsg.id).replace(/\s+/g, " ").trim().slice(0, 40),
        }
      : undefined;
  return {
    prompt,
    attachments,
    activeView: userMsg.sourceView ?? "coach",
    branchAnchor,
  };
}
