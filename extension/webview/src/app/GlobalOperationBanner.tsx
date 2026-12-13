import { sanitizeErrorSurfaceText } from "../../../../shared/src/errorSurfaceSanitizer";
import type { TrainerOperationMessage } from "../../../../shared/src/protocol";
import { StreamRecoveryActions } from "../components/coach/StreamRecoveryActions";
import { SidePanelUpdatePill } from "../components/common/SidePanelUpdatePill";
import { SystemState } from "../components/common/WorkbenchStateBlocks";
import { appUiCopy } from "../lib/i18n/appUiCopy";
import {
  operationStatusMessageText,
  type OperationMessageSurface,
} from "../lib/operationMessageGovernance";
import type { ActiveWorkbenchView, ComposerLanguage } from "../lib/types";
import { isBrowserSidePanelSurface, postMessage } from "../lib/vscode";

export interface GlobalOperationBannerProps {
  language: ComposerLanguage;
  activeView: ActiveWorkbenchView;
  isStreaming: boolean;
  hasDraft: boolean;
  streamError?: string;
  providerConfigured: boolean;
  canRetry: boolean;
  operationMessage?: TrainerOperationMessage;
  operationMessageVisible: boolean;
  operationMessageSurface: OperationMessageSurface;
  onDismiss: () => void;
  onRetryStream: () => void;
  onSwitchModel: () => void;
  onOpenConnectionSettings: () => void;
}

export function GlobalOperationBanner({
  language,
  activeView,
  isStreaming,
  hasDraft,
  streamError,
  providerConfigured,
  canRetry,
  operationMessage,
  operationMessageVisible,
  operationMessageSurface,
  onDismiss,
  onRetryStream,
  onSwitchModel,
  onOpenConnectionSettings,
}: GlobalOperationBannerProps) {
  const showBanner = Boolean(
    operationMessage &&
      operationMessageVisible &&
      operationMessageSurface !== "training" &&
      operationMessageSurface !== "plan" &&
      !(
        operationMessageSurface === "global" &&
        operationMessage.tone === "success" &&
        activeView !== "coach" &&
        activeView !== "settings"
      ),
  );
  const showStreamRecovery = Boolean(
    showBanner &&
      operationMessage?.tone === "error" &&
      !isStreaming &&
      streamError?.trim(),
  );

  return (
    <>
      <SidePanelUpdatePill
        language={language}
        isStreaming={isStreaming}
        hasDraft={hasDraft}
      />
      {showBanner && operationMessage ? (
        <div className="template-global-state">
          <SystemState
            kind={
              operationMessage.tone === "error"
                ? "recoverable-error"
                : operationMessage.tone === "success"
                  ? "success"
                  : "information"
            }
            title={sanitizeErrorSurfaceText(
              operationStatusMessageText(operationMessage, language),
              language,
            )}
          >
            {operationMessage.openInVsCode ? (
              <button
                type="button"
                className="button button--ghost button--compact"
                data-testid="operation-open-in-vscode"
                onClick={() =>
                  postMessage({
                    type: "ui/openInVsCode",
                    payload: { target: operationMessage.openInVsCode },
                  })
                }
              >
                {appUiCopy(language, "在 VS Code 中继续")}
              </button>
            ) : null}
            {showStreamRecovery ? (
              <StreamRecoveryActions
                language={language}
                canRetry={canRetry}
                showModelSwitch={providerConfigured && !isBrowserSidePanelSurface()}
                showSettings
                onRetry={onRetryStream}
                onSwitchModel={onSwitchModel}
                onOpenSettings={() => {
                  if (isBrowserSidePanelSurface()) {
                    onDismiss();
                    postMessage({
                      type: "ui/openInVsCode",
                      payload: { target: "settings" },
                    });
                    return;
                  }
                  onOpenConnectionSettings();
                }}
              />
            ) : null}
            {operationMessage.tone === "error" ? (
              <button
                type="button"
                className="template-back"
                aria-label={appUiCopy(language, "关闭提示")}
                onClick={onDismiss}
              >
                ×
              </button>
            ) : null}
          </SystemState>
        </div>
      ) : null}
    </>
  );
}
