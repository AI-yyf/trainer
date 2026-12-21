import { normalizeProviderProtocol } from '../../../../shared/src/providerProtocols';
import type { ComposerLanguage } from '../../../../shared/src/types';
import type { CommandContext } from '../../core/commandContext';
import type { ProviderConfig } from '../../core/types';
import { toOperationStatus } from '../../core/workbenchData';
import { providerHostCopy } from '../providerHostCopy';
import { getRuntimeWorkspaceId } from '../workspaceContext';
import {
  activeProviderModelLookupGeneration,
  isCurrentProviderModelLookup,
  isHardBlockingProviderError,
  sameCurrentProviderConfig,
} from './lookupConfigHelpers';

export async function reconcileProviderSuccessState(
  context: CommandContext,
  config: ProviderConfig,
  apiKey: string,
  generation?: number,
): Promise<void> {
  if (!(await isCurrentProviderModelLookup(context, config, apiKey, generation))) {
    return;
  }

  const lastTestResult = context.providerStore.getLastTestResult(config, {
    workspaceId: getRuntimeWorkspaceId(context),
  });
  if (!lastTestResult || lastTestResult.ok || !isHardBlockingProviderError(lastTestResult.errorCategory)) {
    return;
  }

  await context.providerStore.clearLastTestResult(config, {
    workspaceId: getRuntimeWorkspaceId(context),
  });

  const currentView = context.getHostState().bootstrap.providerConfig;
  if (
    currentView.name !== config.name ||
    currentView.baseUrl !== config.baseUrl ||
    normalizeProviderProtocol(currentView.protocol) !== normalizeProviderProtocol(config.protocol)
  ) {
    return;
  }

  await context.patchWorkbenchData({
    providerConfig: {
      ...currentView,
      lastTestResult: undefined,
    },
  });
}

export async function finalizeSavedProviderConnection(
  context: CommandContext,
  inputs: {
    savedConfig: ProviderConfig;
    providerChangeGeneration: number;
    responseLanguage?: ComposerLanguage;
  },
): Promise<void> {
  const { savedConfig, providerChangeGeneration, responseLanguage } = inputs;

  // P0 save-and-go: the save already persisted and applied itself above. This
  // The detached tail only acknowledges the local save. It never re-emits a
  // provider snapshot or contacts /provider/models or /provider/test. If a
  // newer save superseded this one, it owns the outcome.
  if (activeProviderModelLookupGeneration(context) !== providerChangeGeneration) {
    return;
  }
  if (!sameCurrentProviderConfig(context, savedConfig)) return;
  // saveProviderFromWebviewExclusive already emitted the saved snapshot.
  // A detached duplicate can overwrite a newer UI draft with the same data.
  if (typeof context.workbench.postMessage !== 'function') {
    return;
  }
  await context.workbench.postMessage(
    toOperationStatus(true, providerHostCopy(responseLanguage, 'saveApplied')),
  );
}
