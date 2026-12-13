import { useEffect,useId,useMemo,useRef,useState } from "react";
import type { OnboardingStep } from "../../../../../shared/src/onboarding";
import { parseProviderConnectionPaste } from "../../../../../shared/src/providerGateway";
import { providerBaseUrlIsLocalService } from "../../../../../shared/src/providerStatus";
import type { CopyKey } from "../../lib/i18n/copy";
import { useTranslation } from "../../lib/i18n/context";
import { CheckMarkIcon } from "../icons/CoachIcons";
import { BrowserExtensionWizardCard, browserWizardPromoCopy } from "../settings/BrowserExtensionWizardCard";
import { ONBOARDING_QUICK_PROVIDERS, onboardingQuickCopy } from "./onboardingQuickCopy";

/**
 * §十六 conversation-first cold start (§四十八: extracted component).
 *
 * The composer leads — the learner can type before any setup exists and the
 * draft stays in the box. Setup is a two-row status card, not a 1→2→3
 * ladder: each row expands into the existing full panel (workspace root,
 * trust, paste-to-connect) only when the learner asks for it, and flips to a
 * quiet ✓ as the host patches bootstrap state in.
 */

interface OnboardingWizardProps {
  steps: OnboardingStep[];
  activeStepId?: OnboardingWizardStepId;
  complete: boolean;
  busy: boolean;
  trialBusy: boolean;
  draftBaseUrl: string;
  draftApiKey: string;
  draftModel: string;
  hasStoredApiKey: boolean;
  onDraftChange: (patch: { baseUrl?: string; apiKey?: string; model?: string }) => void;
  onListModels?: (baseUrl: string, apiKey: string) => Promise<string[]>;
  onChooseWorkspaceRoot?: () => void;
  onTrustWindow?: () => void;
  onSaveConnection: () => void;
  onStartTrial?: () => void;
  onOpenSettings?: () => void;
  onInstallBrowserCapture?: () => void;
}

type OnboardingWizardStepId = OnboardingStep["id"];

const STEP_LABEL_KEY: Record<OnboardingWizardStepId, CopyKey> = {
  workspace_root: "onboardingStepWorkspaceRoot",
  trust_window: "onboardingStepTrust",
  connect_model: "onboardingStepConnectModel",
};

export function OnboardingWizard({
  steps,
  activeStepId,
  complete,
  busy,
  trialBusy,
  draftBaseUrl,
  draftApiKey,
  draftModel,
  hasStoredApiKey,
  onDraftChange,
  onListModels,
  onChooseWorkspaceRoot,
  onTrustWindow,
  onSaveConnection,
  onStartTrial,
  onOpenSettings,
  onInstallBrowserCapture,
}: OnboardingWizardProps) {
  const { language, t } = useTranslation();
  const [pasteHint, setPasteHint] = useState<string | null>(null);
  const stepToPanel = (id?: OnboardingWizardStepId): "model" | "workspace" | null =>
    id === "workspace_root" || id === "trust_window" ? "workspace" : id === "connect_model" ? "model" : null;
  const [expandedPanel, setExpandedPanel] = useState<"model" | "workspace" | "browser" | null>(
    () => stepToPanel(activeStepId),
  );
  const userToggledRef = useRef(false);
  const fetchSeqRef = useRef(0);
  const [modelOptions, setModelOptions] = useState<string[]>([]);
  const [modelAutoState, setModelAutoState] = useState<"idle" | "loading" | "auto" | "failed">("idle");
  const fetchedModelsKeyRef = useRef("");
  const modelPanelId = useId();
  const workspacePanelId = useId();
  const browserPanelId = useId();
  const browserPromo = browserWizardPromoCopy(language);
  const quickCopy = onboardingQuickCopy(language);

  useEffect(() => {
    if (userToggledRef.current || !activeStepId) return;
    const next = stepToPanel(activeStepId);
    if (next) setExpandedPanel(next);
  }, [activeStepId]);

  const stepById = useMemo(
    () => new Map(steps.map((step) => [step.id, step] as const)),
    [steps],
  );
  const modelStep = stepById.get("connect_model");
  const workspaceStep = stepById.get("workspace_root");
  const trustDone = useMemo(
    () => steps.find((step) => step.id === "trust_window")?.status === "done",
    [steps],
  );
  const modelDone = modelStep?.status === "done";
  const rootDone = workspaceStep?.status === "done";
  const isLocalService = providerBaseUrlIsLocalService(draftBaseUrl);
  const connectionReady =
    Boolean(draftBaseUrl.trim()) &&
    (Boolean(draftApiKey.trim()) || hasStoredApiKey || isLocalService) &&
    Boolean(draftModel.trim());

  // A relay paste carries only address + key. The save path demands a model,
  // so fetch the catalog once address and key exist and prefill the first
  // entry — without this the wizard's Save & connect can never succeed.
  const modelFetchKey = `${expandedPanel === "model"}\u0000${draftBaseUrl.trim()}\u0000${draftApiKey.trim()}`;
  const draftModelTrimmed = draftModel.trim();
  const listModels = onListModels;
  useEffect(() => {
    const [expanded, base, key] = modelFetchKey.split("\u0000");
    if (expanded !== "true" || !listModels) {
      return;
    }
    if (!base || !(key || hasStoredApiKey || providerBaseUrlIsLocalService(base))) {
      return;
    }
    if (fetchedModelsKeyRef.current === modelFetchKey) {
      return;
    }
    const seq = ++fetchSeqRef.current;
    const timer = window.setTimeout(() => {
      fetchedModelsKeyRef.current = modelFetchKey;
      setModelAutoState("loading");
      listModels(base, key)
        .then((models) => {
          if (fetchSeqRef.current !== seq) {
            return;
          }
          setModelOptions(models);
          setModelAutoState(models.length > 0 ? "auto" : "failed");
          if (models.length > 0 && !draftModelTrimmed) {
            onDraftChange({ model: models[0] });
          }
        })
        .catch(() => {
          if (fetchSeqRef.current !== seq) {
            return;
          }
          setModelAutoState("failed");
        });
    }, 500);
    return () => {
      window.clearTimeout(timer);
    };
  }, [modelFetchKey, listModels, hasStoredApiKey, draftModelTrimmed, onDraftChange]);

  if (complete) {
    return null;
  }

  const handlePaste = (value: string) => {
    const parsed = parseProviderConnectionPaste(value);
    if (parsed) {
      onDraftChange({ baseUrl: parsed.baseUrl, apiKey: parsed.apiKey });
      setPasteHint(t("onboardingModelParsed"));
      return;
    }
    setPasteHint(null);
    onDraftChange({ baseUrl: value });
  };

  const togglePanel = (panel: "model" | "workspace") => {
    userToggledRef.current = true;
    setExpandedPanel((current) => (current === panel ? null : panel));
  };

  const rowState = (done: boolean) => (done ? "onboarding-setup__row is-done" : "onboarding-setup__row");

  return (
    <div className="onboarding-setup" role="group" aria-label={t("onboardingTitle")}>
      <div className="onboarding-setup__header">
        <h3 className="onboarding-setup__invite">{t("onboardingSetupInvite")}</h3>
        <p className="onboarding-setup__hint">{t("onboardingSetupCaption")}</p>
      </div>

      <div className="onboarding-setup__rows">
        <div
          className={rowState(modelDone)}
          aria-current={modelStep?.status === "active" && !modelDone ? "step" : undefined}
        >
          <span className="onboarding-setup__marker" aria-hidden>
            {modelDone ? (
              <CheckMarkIcon size={12} />
            ) : (
              <svg viewBox="0 0 16 16" width="12" height="12" fill="none" stroke="currentColor" strokeWidth="1.5">
                <circle cx="8" cy="8" r="4.8" />
              </svg>
            )}
          </span>
          <span className="onboarding-setup__name">{t(STEP_LABEL_KEY.connect_model)}</span>
          <button
            type="button"
            className="button button--ghost onboarding-setup__action"
            aria-expanded={expandedPanel === "model"}
            aria-controls={expandedPanel === "model" ? modelPanelId : undefined}
            onClick={() => togglePanel("model")}
          >
            {modelDone ? t("onboardingSetupModelDone") : t("onboardingSetupModelAction")}
          </button>
        </div>
        {expandedPanel === "model" ? (
          <div className="onboarding-setup__panel" id={modelPanelId}>
            <p className="onboarding-setup__detail">{t("onboardingModelDetail")}</p>
            <div className="onboarding-setup__presets" role="group" aria-label={quickCopy.quickProvidersLabel}>
              {ONBOARDING_QUICK_PROVIDERS.map((preset) => {
                const selected = draftBaseUrl.trim() === preset.baseUrl;
                return (
                  <button
                    key={preset.id}
                    type="button"
                    className={`button button--ghost button--compact onboarding-setup__preset${selected ? " is-selected" : ""}`}
                    aria-pressed={selected}
                    onClick={() => {
                      setPasteHint(null);
                      onDraftChange({ baseUrl: preset.baseUrl, model: preset.model });
                    }}
                  >
                    {preset.label}
                  </button>
                );
              })}
            </div>
            <label className="onboarding-setup__field">
              <span>{t("onboardingModelPasteLabel")}</span>
              <input
                type="text"
                value={draftBaseUrl}
                placeholder={t("onboardingModelPastePlaceholder")}
                onChange={(event) => handlePaste(event.target.value)}
              />
            </label>
            {pasteHint ? <p className="onboarding-setup__hint">{pasteHint}</p> : null}
            <label className="onboarding-setup__field">
              <span>{t("onboardingModelKeyLabel")}</span>
              <input
                type="password"
                value={draftApiKey}
                placeholder={
                  hasStoredApiKey && !draftApiKey
                    ? t("onboardingModelKeyStored")
                    : t("onboardingModelKeyPlaceholder")
                }
                onChange={(event) => onDraftChange({ apiKey: event.target.value })}
              />
            </label>
            <label className="onboarding-setup__field">
              <span>{t("onboardingModelNameLabel")}</span>
              <input
                type="text"
                value={draftModel}
                placeholder={t("onboardingModelNamePlaceholder")}
                list="onboarding-model-options"
                onChange={(event) => onDraftChange({ model: event.target.value })}
              />
              <datalist id="onboarding-model-options">
                {modelOptions.map((model) => (
                  <option key={model} value={model} />
                ))}
              </datalist>
            </label>
            {modelAutoState === "loading" ? (
              <p className="onboarding-setup__hint" role="status">{quickCopy.modelsLoading}</p>
            ) : modelAutoState === "auto" && modelOptions.length > 0 ? (
              <p className="onboarding-setup__hint">{t("onboardingModelNameAuto")}</p>
            ) : modelAutoState === "failed" ? (
              <p className="onboarding-setup__hint">{quickCopy.modelsFetchFailed}</p>
            ) : null}
            <button
              type="button"
              className="button button--accent"
              disabled={!connectionReady || busy}
              onClick={() => onSaveConnection()}
            >
              {t("onboardingModelSave")}
            </button>
            {onStartTrial ? (
              <div className="onboarding-setup__trial">
                <button
                  type="button"
                  className="button button--ghost"
                  disabled={trialBusy}
                  onClick={() => onStartTrial()}
                >
                  {t("onboardingTrialAction")}
                </button>
                <p className="onboarding-setup__hint">{t("onboardingTrialHint")}</p>
              </div>
            ) : null}
            {onOpenSettings ? (
              <button
                type="button"
                className="onboarding-setup__link"
                onClick={() => onOpenSettings()}
              >
                {t("onboardingOpenSettings")}
              </button>
            ) : null}
          </div>
        ) : null}

        <div
          className={rowState(rootDone)}
          aria-current={workspaceStep?.status === "active" && !rootDone ? "step" : undefined}
        >
          <span className="onboarding-setup__marker" aria-hidden>
            {rootDone ? (
              <CheckMarkIcon size={12} />
            ) : (
              <svg viewBox="0 0 16 16" width="12" height="12" fill="none" stroke="currentColor" strokeWidth="1.5">
                <circle cx="8" cy="8" r="4.8" />
              </svg>
            )}
          </span>
          <span className="onboarding-setup__name">{t(STEP_LABEL_KEY.workspace_root)}</span>
          <button
            type="button"
            className="button button--ghost onboarding-setup__action"
            aria-expanded={expandedPanel === "workspace"}
            aria-controls={expandedPanel === "workspace" ? workspacePanelId : undefined}
            onClick={() => togglePanel("workspace")}
          >
            {rootDone ? t("onboardingSetupRootDone") : t("onboardingSetupRootAction")}
          </button>
        </div>
        {expandedPanel === "workspace" ? (
          <div className="onboarding-setup__panel" id={workspacePanelId}>
            <p className="onboarding-setup__detail">{t("onboardingRootDetail")}</p>
            <button
              type="button"
              className="button button--accent"
              disabled={busy}
              onClick={() => onChooseWorkspaceRoot?.()}
            >
              {t("onboardingRootAction")}
            </button>
            {!trustDone && onTrustWindow ? (
              <div className="onboarding-setup__trust">
                <p className="onboarding-setup__detail">{t("onboardingTrustInlineHint")}</p>
                <button
                  type="button"
                  className="button button--ghost"
                  onClick={() => onTrustWindow()}
                >
                  {t("onboardingTrustAction")}
                </button>
              </div>
            ) : null}
          </div>
        ) : null}

        {onInstallBrowserCapture ? (
          <>
            <div className="onboarding-setup__row onboarding-setup__row--companion" data-testid="onboarding-browser-extension-row">
              <span className="onboarding-setup__marker" aria-hidden>✦</span>
              <span className="onboarding-setup__name">
                {browserPromo.title}
                <span className="onboarding-setup__subbadge">{browserPromo.badge}</span>
              </span>
              <button
                type="button"
                className="button button--ghost onboarding-setup__action"
                data-testid="onboarding-browser-extension-toggle"
                aria-expanded={expandedPanel === "browser"}
                aria-controls={expandedPanel === "browser" ? browserPanelId : undefined}
                onClick={() => setExpandedPanel((current) => (current === "browser" ? null : "browser"))}
              >
                {expandedPanel === "browser" ? browserPromo.close : browserPromo.action}
              </button>
            </div>
            {expandedPanel === "browser" ? (
              <div className="onboarding-setup__panel onboarding-setup__panel--browser" id={browserPanelId}>
                <BrowserExtensionWizardCard
                  language={language}
                  compact
                  onInstallBrowserCapture={onInstallBrowserCapture}
                />
              </div>
            ) : null}
          </>
        ) : null}
      </div>
    </div>
  );
}
