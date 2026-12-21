import { providerErrorHint } from "../../../../../shared/src/providerStatus";
import { appUiCopy } from "../../lib/i18n/appUiCopy";
import {
  LIVE_PLAN_TASK_MINT_PENDING_COPY,
  LIVE_PLAN_UPDATE_PENDING_COPY,
  TRAINING_GENERATE_CARD_PENDING_COPY,
} from "../../lib/i18n/segments/pendingWorkCopy";
import {
  type PartialResourceDeletionFailure,
  partialResourceDeletionFailureMessage,
  resourceOperationFailureCopy,
} from "../../lib/i18n/segments/resourceOperationCopy";
import {
  providerRecoveryMessage,
  sanitizeOperationFailureMessage,
} from "../../lib/operationMessageGovernance";
import type { ComposerLanguage, HostMessage, HostProviderTestSummary } from "../../lib/types";
import type { ResourceOperationKind, ResourceOperationStatus } from "./typesAndConstants";

export function parseResourceOperationStatus(
  message: HostMessage,
  fallbackMessage: string,
): ResourceOperationStatus | undefined {
  if (message.type !== "operation/status" || !message.payload.resourceOperation) {
    return undefined;
  }
  const { kind, requestId } = message.payload.resourceOperation;
  if (kind === "save-research-brief" || !requestId) {
    return undefined;
  }
  return {
    kind,
    requestId,
    message: message.payload.message.trim() || fallbackMessage,
  };
}

export function livePlanTaskMintPendingMessage(language: ComposerLanguage): string {
  return LIVE_PLAN_TASK_MINT_PENDING_COPY[language];
}

export function livePlanUpdatePendingMessage(language: ComposerLanguage): string {
  return LIVE_PLAN_UPDATE_PENDING_COPY[language];
}

export function trainingGenerateCardPendingMessage(language: ComposerLanguage): string {
  return TRAINING_GENERATE_CARD_PENDING_COPY[language];
}

export function trainingPersistenceFailureMessage(language: ComposerLanguage): string {
  return appUiCopy(language, "训练记录没有保存，因此没有开始教练流式回复。输入已保留，可以重试。");
}

/**
 * A durable training command (status transition, reflect, return, attempt
 * lifecycle) whose persistence ack never landed. Unlike
 * `trainingPersistenceFailureMessage` this says nothing about a coach stream,
 * because no reply was going to start.
 */
export function trainingDurableCommandFailureMessage(language: ComposerLanguage): string {
  return appUiCopy(language, "训练操作没有保存，请重试。");
}

function parsePartialResourceDeletionFailure(
  message: string,
): PartialResourceDeletionFailure | undefined {
  const trimmedMessage = message.trim();
  const summaryRefreshSuffix = " The workspace summary could not be refreshed.";
  const summaryRefreshFailed = trimmedMessage.endsWith(summaryRefreshSuffix);
  const aggregateMessage = summaryRefreshFailed
    ? trimmedMessage.slice(0, -summaryRefreshSuffix.length)
    : trimmedMessage;
  const match = /^Deleted\s+(\d+)\s+resources?\.\s+(\d+)\s+resources?\s+could not be deleted\.$/i.exec(
    aggregateMessage,
  );
  if (!match) {
    return undefined;
  }

  const deletedCount = Number.parseInt(match[1] ?? "", 10);
  const failedCount = Number.parseInt(match[2] ?? "", 10);
  if (
    !Number.isSafeInteger(deletedCount) ||
    !Number.isSafeInteger(failedCount) ||
    deletedCount < 1 ||
    failedCount < 1
  ) {
    return undefined;
  }

  return { deletedCount, failedCount, summaryRefreshFailed };
}

function resourceOperationFailureMessage(
  kind: ResourceOperationKind | undefined,
  language: ComposerLanguage,
): string | undefined {
  if (kind !== "upload" && kind !== "index") {
    return undefined;
  }
  return resourceOperationFailureCopy(language)[kind];
}

// Provider failures carry a structured category from the host. Rendering a
// localized hint from that category keeps the message actionable (wrong key vs.
// unreachable service vs. unknown model) without ever trusting host error prose.
function providerCategoryFailureMessage(
  summary: HostProviderTestSummary | undefined,
  language: ComposerLanguage,
): string | undefined {
  const category = summary?.errorCategory?.trim();
  if (!category) {
    return undefined;
  }
  return providerErrorHint(
    { modelErrorCategory: category, modelListDetail: undefined },
    language,
  );
}

export function sanitizeHostFailureMessage(
  message: HostMessage,
  language: ComposerLanguage,
  isProviderAction = false,
  resourceOperationKind?: ResourceOperationKind,
): HostMessage {
  if (message.type !== "operation/status" || message.payload.tone !== "error") {
    return message;
  }
  const sanitized = sanitizeOperationFailureMessage(message.payload, language, {
    resolveFallback: (op) => {
      const partialDeletion = parsePartialResourceDeletionFailure(op.message);
      if (partialDeletion) {
        return partialResourceDeletionFailureMessage(partialDeletion, language);
      }
      const resourceRecovery = resourceOperationFailureMessage(resourceOperationKind, language);
      if (resourceRecovery) {
        return resourceRecovery;
      }
      if (isProviderAction) {
        return providerCategoryFailureMessage(op.providerTest, language) ?? providerRecoveryMessage(language);
      }
      return undefined;
    },
  });
  return { ...message, payload: sanitized };
}
