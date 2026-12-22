import { extractCardRubricPayload } from "../../../../../shared/src/rubricContract";
import { nonEmptyString, omitUndefined } from "../chromeSidePanelHelpers";
import type { BootstrapData } from "../types";
import type { SidePanelAuthAndClient } from "./authAndClient";
import type { SidePanelCoreServices, SidePanelMutableState } from "./types";

export async function handleSidePanelNonCodeEvaluation(
  payload: Record<string, unknown>,
  deps: {
    state: SidePanelMutableState;
    services: SidePanelCoreServices;
    authClient: SidePanelAuthAndClient;
    fetchBootstrapSnapshot: (
      requestedSessionId?: string,
      optionsOverride?: { createNewSession?: boolean; follow?: boolean; allowAutoPair?: boolean },
    ) => Promise<BootstrapData | undefined>;
  },
): Promise<void> {
  const { state, services, authClient } = deps;
  const content = typeof payload.content === "string" ? payload.content.trim() : "";
  if (!content) {
    services.emitOperationStatus("error", "Answer text is required.");
    return;
  }
  const auth = await authClient.requirePairedAuth();
  if (!auth) return;
  const rubric = extractCardRubricPayload(payload);
  const acceptanceCriteria = Array.isArray(payload.acceptanceCriteria ?? payload.acceptance_criteria)
    ? (payload.acceptanceCriteria ?? payload.acceptance_criteria)
    : [];
  const learnerDeliverables = Array.isArray(payload.learnerDeliverables ?? payload.learner_deliverables)
    ? (payload.learnerDeliverables ?? payload.learner_deliverables)
    : [];
  const body = omitUndefined({
    target: "snippet",
    non_code_submission: true,
    language_id: nonEmptyString(payload.languageId ?? payload.language_id) ?? "markdown",
    content,
    diagnostics: [],
    evaluation_source: "training",
    training_card_id: nonEmptyString(payload.cardId ?? payload.training_card_id),
    training_card_title: nonEmptyString(payload.cardTitle ?? payload.training_card_title),
    acceptance_criteria: acceptanceCriteria,
    learner_deliverables: learnerDeliverables,
    rubric_items: rubric.rubricItems,
    card_config: rubric.cardConfig,
    subject_family: rubric.subjectFamily,
    ...(rubric?.anchorText ? { anchor_text: rubric.anchorText } : {}),
  });
  const response = await authClient.fetchSidecar(auth, "/v1/verify/evaluate", {
    method: "POST",
    includeSession: true,
    body,
  });
  if (!response?.ok) {
    services.emitOperationStatus("error", authClient.formatHttpFailure("Rubric evaluation failed", response));
    return;
  }
  await deps.fetchBootstrapSnapshot(state.activeSessionId || undefined, { follow: false });
  services.emitOperationStatus("success", "OK");
}
