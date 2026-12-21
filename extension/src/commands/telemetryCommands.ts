import type { CommandContext } from '../core/commandContext';
import type { CommandExecutionResult } from '../core/types';
import { hostCommandCopy, resolveHostCommandLanguage } from './hostCommandCopy';
import { sidecarStatusMessage } from '../core/sidecarStatusCopy';
import { trainingHostCopy } from './trainingHostCopy';

/**
 * Opt-in anonymous telemetry consent (P2 #18).
 *
 * The sidecar owns the truth: consent lives in the sidecar data dir and is
 * audited there. The host never mirrors consent into workspace-scoped state
 * and never sends event data anywhere — the only two operations surfaced to
 * the workbench are "read the consent fact" and "change the consent fact".
 * The sidecar is never woken just to read the fact (a dark sidecar stays
 * dark); the settings surface refreshes lazily when the sidecar is already
 * running.
 */

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

export async function refreshTelemetryStatusCommand(
  context: CommandContext,
  _payload?: unknown,
): Promise<CommandExecutionResult> {
  const lang = resolveHostCommandLanguage(context);
  const status = context.sidecarManager.getStatus();
  if (status.lifecycle !== 'ready' || !status.port) {
    // Deliberately do NOT start the sidecar to read consent: the default is
    // off, so showing "off/unknown" on a dark sidecar is fail-closed.
    return { ok: false, message: trainingHostCopy(lang, 'telemetryOffWithoutSidecar') };
  }
  let consent: unknown;
  try {
    consent = await context.sidecarClient.getJson<unknown>(status.port, '/v1/learning/state?kind=telemetry_status');
  } catch (error) {
    return { ok: false, message: trainingHostCopy(lang, 'telemetryStatusUnreadable') };
  }
  const optIn = asRecord(consent)?.opt_in === true;
  await context.patchWorkbenchData({ telemetryOptIn: optIn });
  await context.workbench.syncState();
  return {
    ok: true,
    message: trainingHostCopy(lang, optIn ? 'telemetryOptInOn' : 'telemetryOptInOff'),
  };
}

export async function setTelemetryOptInCommand(
  context: CommandContext,
  payload?: unknown,
): Promise<CommandExecutionResult> {
  const lang = resolveHostCommandLanguage(context);
  const enabled = asRecord(payload)?.enabled === true;
  const status = await context.sidecarManager.ensureRunning();
  if (status.lifecycle !== 'ready' || !status.port) {
    return { ok: false, message: sidecarStatusMessage(status, lang) ?? hostCommandCopy(lang, 'sidecarUnavailable') };
  }
  let consent: unknown;
  try {
    consent = await context.sidecarClient.postJson<unknown>(status.port, '/v1/learning/memory/action', {
      op: 'telemetry_consent',
      opt_in: enabled,
      source: 'settings',
    });
  } catch (error) {
    return { ok: false, message: trainingHostCopy(lang, 'telemetryConsentNotRecorded') };
  }
  const optIn = asRecord(consent)?.opt_in === true;
  if (optIn !== enabled) {
    // The sidecar is the single source of truth; the UI must never show a
    // consent state the server did not answer.
    return { ok: false, message: trainingHostCopy(lang, 'telemetryConsentNotApplied') };
  }
  await context.patchWorkbenchData({ telemetryOptIn: optIn });
  await context.workbench.syncState();
  return {
    ok: true,
    message: trainingHostCopy(
      lang,
      optIn ? 'telemetryEnabledNotice' : 'telemetryStaysOffNotice',
    ),
  };
}
