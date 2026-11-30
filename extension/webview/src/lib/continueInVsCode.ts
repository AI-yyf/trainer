import type { ComposerLanguage } from "./types";

/**
 * The browser side panel cannot write or test local code. Where a practice
 * needs that, it offers one way back into the editor instead of a control that
 * cannot run here — and that way lands on the practice itself, and on the file
 * it touches when the step names one.
 */

/** The deep-link path the editor's URI handler parses: `/training?cardId=<id>&file=<path>`. */
export function continueInVsCodeTarget(rawPayload: Record<string, unknown>): string {
  const params = new URLSearchParams();
  const cardId = String(rawPayload.cardId ?? rawPayload.card_id ?? "").trim();
  if (cardId) {
    params.set("cardId", cardId);
  }
  const files = Array.isArray(rawPayload.filesToTouch) ? rawPayload.filesToTouch : [];
  const file = files.find((item): item is string => typeof item === "string" && item.trim().length > 0);
  if (file) {
    params.set("file", file.trim());
  }
  return params.toString() ? `training?${params.toString()}` : "coach";
}

export const CONTINUE_IN_VS_CODE_COPY: Record<
  ComposerLanguage,
  { label: string; title: string }
> = {
  "zh-CN": {
    label: "在 VS Code 中继续实践",
    title: "这一步要写或测试本地代码，在 VS Code 里继续",
  },
  "en-US": {
    label: "Continue in VS Code",
    title: "This step writes or tests local code — continue in VS Code",
  },
  "es-ES": {
    label: "Continuar en VS Code",
    title: "Este paso escribe o prueba código local: continúa en VS Code",
  },
  "fr-FR": {
    label: "Continuer dans VS Code",
    title: "Cette étape écrit ou teste du code local — continuez dans VS Code",
  },
  "de-DE": {
    label: "In VS Code fortfahren",
    title: "Dieser Schritt schreibt oder testet lokalen Code – in VS Code fortfahren",
  },
  "ja-JP": {
    label: "VS Code で続ける",
    title: "このステップではローカルのコードを書く・検証します。VS Code で続けてください",
  },
  "ko-KR": {
    label: "VS Code에서 계속하기",
    title: "이 단계는 로컬 코드를 작성하거나 테스트합니다 — VS Code에서 계속하세요",
  },
  "pt-BR": {
    label: "Continuar no VS Code",
    title: "Este passo escreve ou testa código local — continue no VS Code",
  },
};
