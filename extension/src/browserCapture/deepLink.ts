import type * as vscode from 'vscode';

import type { ComposerLanguage } from '../../../shared/src/types';
import type { WorkbenchHost } from '../core/commandContext';
import type { HostMessage } from '../core/types';
import {
  browserCaptureHostCopy,
  type BrowserCaptureHostCopyKey,
} from './hostCopy';

/**
 * Deep-link host for the browser capture lane.
 *
 * `vscode://local.trainer-extension/library/<resourceId>` focuses the Trainer
 * workbench and hands the resource to the webview as a host-authored message.
 * The message is flat by contract (`{type, resourceId}`), because the webview
 * landing point is implemented alongside the capture extension.
 */

export const OPEN_RESOURCE_MESSAGE = 'ui/openResource';

interface TrainerLibraryDeepLink {
  kind: 'library';
  resourceId: string;
  page?: number;
}

interface TrainerWorkbenchDeepLink {
  kind: 'workbench';
  activeView: 'coach' | 'plan' | 'training' | 'progress';
  /**
   * The practice to continue with, as the browser side panel's "continue in
   * VS Code" entry names it: the training surface switches to that card.
   */
  trainingCardId?: string;
  /** A project file to open read-only, with the line to land on. */
  file?: string;
  line?: number;
}

type TrainerDeepLink = TrainerLibraryDeepLink | TrainerWorkbenchDeepLink;

const RESOURCE_ID_PATTERN = /^[A-Za-z0-9._~:@+-]{1,256}$/;
const WORKBENCH_DEEP_LINKS: Record<string, TrainerWorkbenchDeepLink['activeView']> = {
  coach: 'coach',
  chat: 'coach',
  learning: 'plan',
  plan: 'plan',
  training: 'training',
  progress: 'progress',
};

/** A project-relative file path: no scheme, nothing absolute, no climbing out. */
function parseDeepLinkFile(value: string | null): string | undefined {
  if (!value) {
    return undefined;
  }
  const candidate = value.trim();
  if (!candidate || candidate.length > 512 || /^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(candidate)) {
    return undefined;
  }
  if (candidate.startsWith('/') || candidate.startsWith('\\')) {
    return undefined;
  }
  const segments = candidate.split(/[\\/]+/);
  if (segments.some((segment) => !segment || segment === '.' || segment === '..')) {
    return undefined;
  }
  return candidate;
}

function parseDeepLinkLine(value: string | null): number | undefined {
  if (!value || !/^\d{1,7}$/.test(value)) {
    return undefined;
  }
  const line = Number(value);
  return line >= 1 ? line : undefined;
}

/** What a workbench deep link asks for beyond the surface itself. */
function parseWorkbenchTarget(
  activeView: TrainerWorkbenchDeepLink['activeView'],
  query: string,
): TrainerWorkbenchDeepLink {
  const params = new URLSearchParams(query);
  const cardId = (params.get('cardId') ?? '').trim();
  const file = parseDeepLinkFile(params.get('file'));
  const line = parseDeepLinkLine(params.get('line'));
  // A card to continue with is a practice: the training surface is where it
  // lives. A malformed id names no practice, so it moves nothing.
  const practiceId = cardId && RESOURCE_ID_PATTERN.test(cardId) ? cardId : '';
  const view = practiceId ? 'training' : activeView;
  return {
    kind: 'workbench',
    activeView: view,
    ...(practiceId ? { trainingCardId: practiceId } : {}),
    ...(file ? { file } : {}),
    ...(file && line !== undefined ? { line } : {}),
  };
}

export function parseTrainerDeepLink(uri: { path?: string; query?: string }): TrainerDeepLink | undefined {
  const rawPath = typeof uri.path === 'string' ? uri.path : '';
  const query = typeof uri.query === 'string' ? uri.query : '';
  // The capture popup and side panel use this to focus the workbench. Keep the
  // routes as compatibility aliases; the webview turns them into Chat +
  // learning drawer as needed.
  const workbenchMatch = /^\/([a-z]+)\/?$/.exec(rawPath);
  if (workbenchMatch && WORKBENCH_DEEP_LINKS[workbenchMatch[1]]) {
    return parseWorkbenchTarget(WORKBENCH_DEEP_LINKS[workbenchMatch[1]], query);
  }
  const match = /^\/library\/([^/]+)\/?$/.exec(rawPath);
  let candidate = match?.[1];
  if (!candidate) {
    // Tolerate the query form (`...?resourceId=<id>`) that some clients mint.
    const query = typeof uri.query === 'string' ? uri.query : '';
    const params = new URLSearchParams(query);
    candidate = params.get('resourceId') ?? undefined;
  }
  if (!candidate) {
    // A bare root deep link (`vscode://local.trainer-extension/`) is what the
    // capture panel and the side panel mint when they only want to focus
    // Trainer. It opens the workbench, never nothing.
    if (!rawPath || rawPath === "/") {
      return parseWorkbenchTarget("coach", query);
    }
    return undefined;
  }
  let resourceId: string;
  try {
    resourceId = decodeURIComponent(candidate);
  } catch {
    return undefined;
  }
  if (!RESOURCE_ID_PATTERN.test(resourceId)) {
    return undefined;
  }
  const page = parseDeepLinkLine(new URLSearchParams(query).get('page'));
  return {
    kind: 'library',
    resourceId,
    ...(page !== undefined ? { page } : {}),
  };
}

interface TrainerUriHandlerDeps {
  workbench: Pick<WorkbenchHost, 'show' | 'postMessage'> & { isVisible?: () => boolean };
  outputChannel: Pick<vscode.OutputChannel, 'appendLine'>;
  /** Copy language for the output-channel diagnostics (defaults to en-US). */
  language?: ComposerLanguage;
  /** Test seam: awaited between delivery attempts (defaults to a real timer). */
  delayFn?: (milliseconds: number) => Promise<void>;
  /** Opens a project file read-only in the editor, when the link names one. */
  openFile?: (target: { path: string; line?: number }) => Promise<void>;
  /** Opens a library resource directly (e.g. a PDF at a specific page). */
  openResource?: (target: { resourceId: string; page?: number }) => Promise<void>;
}

/** Output-channel diagnostics in the caller's language (en-US when unset). */
function logCopy(
  deps: TrainerUriHandlerDeps,
): (key: BrowserCaptureHostCopyKey, params?: Record<string, string | number>) => string {
  const language = deps.language ?? 'en-US';
  return (key, params) => browserCaptureHostCopy(language, key, params);
}

const MAX_DELIVERY_ATTEMPTS = 6;
const DELIVERY_RETRY_MS = 300;

function delay(milliseconds: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, milliseconds);
  });
}

/**
 * A deep link can be the first thing that touches the workbench in a window:
 * `show()` reveals the container and VS Code resolves the webview view
 * asynchronously, so the first post can land before any surface exists. Retry
 * (bounded) until the workbench reports itself visible; an openResource
 * message is idempotent for the webview, so a repeat is harmless.
 */
async function deliverOpenResource(
  deps: TrainerUriHandlerDeps,
  resourceId: string,
): Promise<number> {
  const message: HostMessage = { type: OPEN_RESOURCE_MESSAGE, resourceId };
  for (let attempt = 0; attempt < MAX_DELIVERY_ATTEMPTS; attempt += 1) {
    await deps.workbench.postMessage(message);
    if (deps.workbench.isVisible?.() !== false) {
      return attempt + 1;
    }
    if (attempt < MAX_DELIVERY_ATTEMPTS - 1) {
      await (deps.delayFn ?? delay)(DELIVERY_RETRY_MS);
    }
  }
  deps.outputChannel.appendLine(
    `[browser-capture] ${logCopy(deps)('deepLinkUnconfirmedLog', {
      resourceId,
      attempts: MAX_DELIVERY_ATTEMPTS,
    })}`,
  );
  return MAX_DELIVERY_ATTEMPTS;
}

export function createTrainerUriHandler(deps: TrainerUriHandlerDeps): vscode.UriHandler {
  return {
    async handleUri(uri: vscode.Uri): Promise<void> {
      await handleTrainerDeepLink(deps, uri);
    },
  };
}

export async function handleTrainerDeepLink(
  deps: TrainerUriHandlerDeps,
  uri: { path?: string; query?: string; toString(): string },
): Promise<{ handled: boolean; resourceId?: string; page?: number; deliveryAttempts?: number }> {
  const target = parseTrainerDeepLink(uri);
  if (!target) {
    deps.outputChannel.appendLine(
      `[browser-capture] ${logCopy(deps)('deepLinkIgnoredLog', { uri: uri.toString() })}`,
    );
    return { handled: false };
  }
  await deps.workbench.show();
  if (target.kind === 'workbench') {
    let deliveryAttempts = MAX_DELIVERY_ATTEMPTS;
    // Retry because the webview may still be resolving after show().
    for (let attempt = 0; attempt < MAX_DELIVERY_ATTEMPTS; attempt += 1) {
      await deps.workbench.postMessage({
        type: 'ui/restoreView',
        payload: {
          activeView: target.activeView,
          ...(target.trainingCardId ? { trainingCardId: target.trainingCardId } : {}),
        },
      });
      if (deps.workbench.isVisible?.() !== false) {
        deliveryAttempts = attempt + 1;
        break;
      }
      if (attempt < MAX_DELIVERY_ATTEMPTS - 1) {
        await (deps.delayFn ?? delay)(DELIVERY_RETRY_MS);
      }
    }
    // The file the practice touches, opened read-only beside the coach. A file
    // that cannot be opened is a note in the log, not a failed link: the
    // practice itself is already on screen.
    if (target.file && deps.openFile) {
      try {
        await deps.openFile(
          target.line !== undefined ? { path: target.file, line: target.line } : { path: target.file },
        );
      } catch (error) {
        deps.outputChannel.appendLine(
          `[browser-capture] could not open ${target.file}: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
    }
    return { handled: true, deliveryAttempts };
  }
  const deliveryAttempts = await deliverOpenResource(deps, target.resourceId);
  if (target.page !== undefined && deps.openResource) {
    try {
      await deps.openResource({ resourceId: target.resourceId, page: target.page });
    } catch (error) {
      deps.outputChannel.appendLine(
        `[browser-capture] could not open resource ${target.resourceId} at page ${target.page}: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }
  deps.outputChannel.appendLine(
    `[browser-capture] ${logCopy(deps)('deepLinkOpenedLog', {
      resourceId: target.resourceId,
      attempts: deliveryAttempts,
    })}`,
  );
  return {
    handled: true,
    resourceId: target.resourceId,
    ...(target.page !== undefined ? { page: target.page } : {}),
    deliveryAttempts,
  };
}
