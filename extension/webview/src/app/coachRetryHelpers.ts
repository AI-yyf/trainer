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

export function buildContinueTurnPrompt(language: ComposerLanguage): string {
  return language === "zh-CN"
    ? "请紧接上一条最后一句继续补全剩余内容，不要重复前面已经写过的部分。"
    : "Continue directly from the last sentence of the previous reply without repeating earlier content.";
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
