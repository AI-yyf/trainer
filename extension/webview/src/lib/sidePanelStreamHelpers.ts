import { asRecord } from "../../../../shared/src/snapshotMapper";

function nonEmpty(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

function mapHttpStatusToCategory(status: number, code?: string): string | undefined {
  const loweredCode = (code ?? "").trim().toLowerCase();
  if (loweredCode.includes("timeout") || status === 408 || status === 504) return "timeout";
  if (status === 401 || status === 403) return "invalid_key_or_permission";
  if (status === 429) return "rate_limit";
  if (status === 409) return "conflict";
  if (status >= 500) return "upstream_unavailable";
  return undefined;
}

/**
 * Extract a clean learner-facing error message from a non-OK sidecar HTTP body.
 * Passing raw JSON strings into `stream/error` causes error-surface sanitization
 * to hide the entire JSON body and fall back to a generic failure notice.
 */
export function parseSidecarHttpError(
  rawBody: string,
  status: number,
  fallback: string,
): { error: string; category?: string } {
  const trimmed = String(rawBody || "").trim();
  let message: string | undefined;
  let code: string | undefined;
  if (trimmed.startsWith("{")) {
    try {
      const parsed = asRecord(JSON.parse(trimmed));
      const detailObj = asRecord(parsed?.detail);
      code = nonEmpty(detailObj?.code ?? parsed?.code);
      message =
        nonEmpty(detailObj?.message) ??
        nonEmpty(parsed?.detail) ??
        nonEmpty(parsed?.message) ??
        nonEmpty(parsed?.error);
    } catch {
      // Fall back to plain-text handling below.
    }
  } else if (trimmed && !trimmed.startsWith("<")) {
    message = trimmed.slice(0, 260);
  }
  const category = mapHttpStatusToCategory(status, code);
  return {
    error: message ?? (status ? `${fallback} (HTTP ${status})` : fallback),
    ...(category ? { category } : {}),
  };
}

export function extractSidePanelCompleteExtras(
  parsed: Record<string, unknown>,
  responseObj: Record<string, unknown> | undefined,
): {
  stopReason: string;
  summary?: string;
  nextStep?: string;
  agentic?: boolean;
  toolCount?: number;
  nextStepRequiresConfirmation?: boolean;
} {
  const agent = asRecord(responseObj?.agent) ?? asRecord(responseObj?.agent_meta);
  const coachTurn = asRecord(responseObj?.coach_turn);
  const stopReason =
    nonEmpty(parsed.stop_reason) ??
    nonEmpty(parsed.stopReason) ??
    nonEmpty(agent?.stop_reason) ??
    nonEmpty(agent?.stopReason) ??
    "completed";
  const summary = nonEmpty(agent?.summary);
  const nextStep = nonEmpty(agent?.next_step ?? agent?.nextStep);
  const rawToolEvents = Array.isArray(agent?.tool_events) ? agent.tool_events : [];
  const toolCount = rawToolEvents.filter(
    (item) => Boolean(item && typeof item === "object" && (item as Record<string, unknown>).type === "tool_call"),
  ).length;
  const nextStepRequiresConfirmation =
    responseObj?.next_step_requires_confirmation === true ||
    coachTurn?.requires_confirmation === true ||
    coachTurn?.requiresConfirmation === true ||
    agent?.next_step_requires_confirmation === true ||
    agent?.nextStepRequiresConfirmation === true;

  return {
    stopReason,
    ...(summary ? { summary } : {}),
    ...(nextStep ? { nextStep } : {}),
    ...(agent?.agentic === true ? { agentic: true } : {}),
    ...(toolCount > 0 ? { toolCount } : {}),
    ...(nextStepRequiresConfirmation ? { nextStepRequiresConfirmation: true } : {}),
  };
}
