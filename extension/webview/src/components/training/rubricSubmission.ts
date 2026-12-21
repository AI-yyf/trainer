import { trainerCommands } from "../../../../../shared/src/commands";
import { extractCardRubricPayload, type CardRubricPayload } from "../../../../../shared/src/rubricContract";
import { postMessage } from "../../lib/vscode";

export function buildRubricPayloadFromCard(
  candidate: unknown,
  routedCard: unknown,
): CardRubricPayload {
  return extractCardRubricPayload(candidate ?? routedCard);
}

export function submitNonCodeRubricAnswer(input: {
  submission: string;
  cardId?: string;
  cardTitle?: string;
  acceptanceCriteria: string[];
  rubric: CardRubricPayload;
}): void {
  postMessage({
    type: "command/execute",
    payload: {
      commandId: trainerCommands.evaluateSelection,
      payload: {
        nonCodeSubmission: true,
        content: input.submission,
        languageId: "markdown",
        source: "training",
        trainingPhase: "verify",
        cardId: input.cardId,
        cardTitle: input.cardTitle,
        acceptanceCriteria: input.acceptanceCriteria,
        ...input.rubric,
      },
    },
  });
}
