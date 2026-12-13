import { COMMAND_IDS } from './constants';
import type { TrainerWebviewMessage } from './types';

interface ResolvedWebviewCommand {
  commandId: string;
  payload?: unknown;
}

/**
 * One routing table for every workbench webview surface (sidebar view and the
 * open-in-editor panel). Both surfaces run the same bundle, so a message that
 * resolves to a host command must resolve identically wherever it was posted.
 * Lifecycle messages (`webview/ready`, `state/ack`, `request/bootstrap`, ...)
 * return undefined: each surface owns its own lifecycle bookkeeping.
 */
export function resolveWebviewCommand(
  message: TrainerWebviewMessage,
): ResolvedWebviewCommand | undefined {
  switch (message.type) {
        case 'command/execute': {
      const cmdPayload = message.payload.payload;
      if (message.payload.commandId === COMMAND_IDS.uploadResource) {
        return {
          commandId: message.payload.commandId,
          payload: stripWebviewFilePaths(cmdPayload),
        };
      }
      return {
        commandId: message.payload.commandId,
        payload: cmdPayload,
      };
    }
    case 'settings/primeProviderModels':
      return { commandId: COMMAND_IDS.primeProviderModels };
    case 'session/sendMessage':
      return { commandId: COMMAND_IDS.sendMessage, payload: message.payload };
    case 'session/sendStreamMessage':
      return { commandId: COMMAND_IDS.sendStreamMessage, payload: message.payload };
    case 'session/cancelStreamMessage':
      return { commandId: COMMAND_IDS.cancelStreamMessage, payload: message.payload };
    case 'ui/openInVsCode':
      return { commandId: COMMAND_IDS.openWorkbench };
    case 'workspace/openFile':
      return { commandId: COMMAND_IDS.openWorkspaceFile, payload: message.payload };
    case 'session/steerStreamMessage':
      return { commandId: COMMAND_IDS.steerStreamMessage, payload: message.payload };
    case 'settings/saveCoach':
      return { commandId: COMMAND_IDS.saveCoachSettings, payload: message.payload };
    case 'plan/generate':
      return { commandId: COMMAND_IDS.generatePlan };
    case 'plan/freeze':
      return {
        commandId: COMMAND_IDS.updatePlan,
        payload: { frozen: message.payload.frozen },
      };
    case 'task/next':
      return { commandId: COMMAND_IDS.nextTask };
    case 'resource/upload':
      return {
        commandId: COMMAND_IDS.uploadResource,
        payload: stripWebviewFilePaths(message.payload),
      };
    case 'resource/open':
      return {
        commandId: COMMAND_IDS.openResource,
        payload: message.payload,
      };
    case 'ui/liveFollow':
    case 'ui/focus':
    case 'ui/collapseToSidebar':
      return undefined;
    default:
      return undefined;
  }
}

function stripWebviewFilePaths(payload: unknown): Record<string, unknown> {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    return { __fromWebview: true };
  }
  const rest = { ...(payload as Record<string, unknown>) };
  delete rest.filePaths;
  return { ...rest, __fromWebview: true };
}
