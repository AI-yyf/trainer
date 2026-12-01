import { learnerActionText } from "./learnerInstructions";

/**
 * Coach conversation is person-centric; workspace admission only gates
 * formal project plans, tasks, repo-bound goals, or resource writes.
 */
export function canConverseBeforeAdmission(status: string | undefined, payload: unknown): boolean {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) return false;
  const request = payload as Record<string, unknown>;
  if (typeof request.text !== "string" || !request.text.trim()) return false;
  if (request.formalPlanMutation === true) return false;
  if (request.intent === "plan" || request.intent === "task") return false;
  if (request.resourceComposerIntent && typeof request.resourceComposerIntent === "object") {
    const mode = (request.resourceComposerIntent as Record<string, unknown>).mode;
    if (mode === "download" || mode === "organize" || mode === "cards") return false;
  }
  if (status === "managed") return true;
  if (request.goalMode === true) return false;
  if (request.activeView === "resources") {
    return !/保存|存下|落盘|写入|记录|\b(?:save|persist|record|write)\b/iu.test(
      learnerActionText(request.text),
    );
  }
  return true;
}
