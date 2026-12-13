import type { CommandContext } from "../../core/commandContext";
import { noteRequestedWorkspaceFileToolResult } from "../../core/workspaceFileSnapshot";
import { sanitizeHostToolResult } from "../../../../shared/src/errorSurfaceSanitizer";

/** Host-only organize confirm: pending proposal from tool result; armed only by user confirm click. */
const resourceOrganizationPendingByContext = new WeakMap<object, boolean>();

const resourceOrganizationArmedByContext = new WeakMap<object, boolean>();

/** True while confirmResourceOrganizationCommand awaits its stamp turn. */
const resourceOrganizationConfirmInFlightByContext = new WeakMap<object, boolean>();

function asToolResultRecord(result: unknown): Record<string, unknown> | undefined {
  if (!result || typeof result !== 'object' || Array.isArray(result)) {
    return undefined;
  }
  return result as Record<string, unknown>;
}

function organizationProposalOperationCount(result: Record<string, unknown>): number | undefined {
  const operations = result.operations;
  return Array.isArray(operations) ? operations.length : undefined;
}

const LEGACY_RESOURCE_MUTATION_TOOLS = new Set([
  'import_resource_url',
  'import_workspace_file',
  'save_lecture_note',
  'delete_resource',
  'restore_resource',
  'refresh_resource_index',
  'organize_resources',
  'curate_library_resources',
  'write_sandbox_file',
  'index_sandbox_file',
  'generate_image',
]);

export function isLibraryMutatingActivity(
  name: unknown,
  args?: unknown,
  result?: unknown,
): boolean {
  const normalized = String(name ?? '').trim();
  if (!normalized) {
    return false;
  }
  if (
    normalized === 'library_write' ||
    normalized === 'library_organize' ||
    normalized === 'save_lecture_note' ||
    normalized === 'library_exec' ||
    normalized === 'generate_image'
  ) {
    return true;
  }
  const argRecord = asToolResultRecord(args);
  const resRecord = asToolResultRecord(result);
  const action = String(argRecord?.action ?? resRecord?.action ?? '').trim().toLowerCase();
  if (normalized === 'web_fetch') {
    return action === 'import_url';
  }
  if (normalized === 'learning_action') {
    return action === 'generate_image';
  }
  return LEGACY_RESOURCE_MUTATION_TOOLS.has(normalized);
}

/**
 * Track library_write(action='organize') / organize_resources proposal/commit from agent tool results.
 * Returns a webview payload when pending state changes; null when irrelevant.
 */
export function noteResourceOrganizationToolResult(
  context: CommandContext,
  name: unknown,
  result: unknown,
): { pending: boolean; operationCount?: number } | null {
  const normalizedName = String(name ?? '').trim();
  const record = asToolResultRecord(result);
  if (!record) {
    return null;
  }
  const isOrganizeResult =
    normalizedName === 'organize_resources' ||
    ((normalizedName === 'library_write' || normalizedName === 'library_organize') &&
      (String(record.action ?? '').trim().toLowerCase() === 'organize' ||
        (!record.action && record.requires_confirmation === true)));
  if (!isOrganizeResult) {
    return null;
  }
  if (record.committed === true) {
    resourceOrganizationPendingByContext.set(context, false);
    resourceOrganizationArmedByContext.set(context, false);
    return { pending: false };
  }
  // Fail-closed: stamp-without-pending / cancel-won must not resurrect confirm UI.
  if (record.ok === false && record.requires_confirmation === true) {
    resourceOrganizationPendingByContext.set(context, false);
    resourceOrganizationArmedByContext.set(context, false);
    return { pending: false };
  }
  if (record.ok === true && record.requires_confirmation === true) {
    resourceOrganizationPendingByContext.set(context, true);
    return {
      pending: true,
      operationCount: organizationProposalOperationCount(record),
    };
  }
  return null;
}

/**
 * Non-stream `/session/message` and `/turn` mirror stream tool_result handling:
 * surface the same pending confirm proposal when organize_resources requires confirmation.
 */
export function noteResourceOrganizationFromSessionResponse(
  context: CommandContext,
  response: unknown,
  responseLanguage?: string,
): { pending: boolean; operationCount?: number } | null {
  let latest: { pending: boolean; operationCount?: number } | null = null;
  const consider = (name: unknown, result: unknown): void => {
    const sanitized = sanitizeHostToolResult(result, responseLanguage);
    const noted = noteResourceOrganizationToolResult(context, name, sanitized);
    noteRequestedWorkspaceFileToolResult(context, name, sanitized);
    if (noted) {
      latest = noted;
    }
  };

  const visitToolEvents = (events: unknown): void => {
    if (!Array.isArray(events)) {
      return;
    }
    for (const event of events) {
      const record = asToolResultRecord(event);
      if (!record || String(record.type ?? '').trim() !== 'tool_result') {
        continue;
      }
      consider(record.name ?? record.tool_name, record.result);
    }
  };

  const visitParts = (parts: unknown): void => {
    if (!Array.isArray(parts)) {
      return;
    }
    for (const part of parts) {
      const record = asToolResultRecord(part);
      if (!record || String(record.type ?? '').trim() !== 'tool_result') {
        continue;
      }
      consider(record.name, record.result);
    }
  };

  const root = asToolResultRecord(response);
  if (!root) {
    return null;
  }

  const agentMeta =
    asToolResultRecord(root.agent_meta) ??
    asToolResultRecord(root.agentMeta) ??
    asToolResultRecord(root.agent);
  if (agentMeta) {
    visitToolEvents(agentMeta.tool_events ?? agentMeta.toolEvents);
  }

  const reply = asToolResultRecord(root.reply);
  const replyMetadata = asToolResultRecord(reply?.metadata);
  if (replyMetadata) {
    visitParts(replyMetadata.parts);
  }

  const snapshot = asToolResultRecord(root.snapshot);
  const messages = snapshot?.messages;
  if (Array.isArray(messages)) {
    for (const message of messages) {
      const record = asToolResultRecord(message);
      if (!record) {
        continue;
      }
      visitParts(record.parts);
      const metadata = asToolResultRecord(record.metadata);
      if (metadata) {
        visitParts(metadata.parts);
      }
    }
  }

  return latest;
}

/** Arm one-shot host stamp only when a proposal is pending. Webview cannot self-arm. */
export function armResourceOrganizationConfirm(context: CommandContext): boolean {
  if (resourceOrganizationPendingByContext.get(context) !== true) {
    return false;
  }
  resourceOrganizationArmedByContext.set(context, true);
  return true;
}

export function cancelResourceOrganizationConfirm(context: CommandContext): void {
  resourceOrganizationPendingByContext.set(context, false);
  resourceOrganizationArmedByContext.set(context, false);
}

export function markResourceOrganizationConfirmInFlight(
  context: CommandContext,
  inFlight: boolean,
): void {
  resourceOrganizationConfirmInFlightByContext.set(context, inFlight);
}

export function isResourceOrganizationConfirmInFlight(context: CommandContext): boolean {
  return resourceOrganizationConfirmInFlightByContext.get(context) === true;
}

/**
 * Consume the host-armed stamp for the outgoing sidecar request.
 * Fail-closed: webview payload flags are ignored; only an armed host click stamps.
 */
export function consumeResourceOrganizationConfirmed(context: CommandContext): boolean {
  if (resourceOrganizationArmedByContext.get(context) !== true) {
    return false;
  }
  resourceOrganizationArmedByContext.set(context, false);
  return true;
}

export async function notifyResourceOrganizationPending(
  context: CommandContext,
  payload: { pending: boolean; operationCount?: number },
): Promise<void> {
  await context.workbench.postMessage({
    type: 'resourceOrganization/pending',
    payload,
  });
}
