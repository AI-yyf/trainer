import { useId,useState } from "react";
import type { ProviderProtocol } from "../../../../../shared/src/models";
import { isNewApiConnectionType,parseProviderConnectionPaste } from "../../../../../shared/src/providerGateway";
import { providerBaseUrlIsLocalService } from "../../../../../shared/src/providerStatus";
import type { ComposerLanguage } from "../../../../../shared/src/types";
import { resolveCopy } from "../../lib/i18n/copy";
import { QUICK_SETUP_COPY,type QuickSetupLanguage } from "../../lib/i18n/segments/settingsInlineText";
import { ONBOARDING_QUICK_PROVIDERS, onboardingQuickCopy } from "../firstlook/onboardingQuickCopy";
import { CheckMarkIcon } from "../icons";
import { DoneIcon } from "../icons/inline";

interface ProviderQuickSetupDraft {
  name: string;
  protocol?: ProviderProtocol;
  baseUrl: string;
  model: string;
  apiKey: string;
}

interface ProviderQuickSetupProps {
  language: ComposerLanguage;
  draft: ProviderQuickSetupDraft;
  hasStoredApiKey: boolean;
  trusted: boolean;
  onTrustWindow?: () => void;
  busy: boolean;
  onDraftChange: (patch: Partial<ProviderQuickSetupDraft & { apiKey: string }>) => void;
  onSave: () => void;
}

function copy(language: ComposerLanguage, key: string): string {
  const table = QUICK_SETUP_COPY[(language as QuickSetupLanguage) ?? "en-US"] ?? QUICK_SETUP_COPY["en-US"];
  return table[key] ?? QUICK_SETUP_COPY["en-US"][key] ?? key;
}

export function ProviderQuickSetup({
  language,
  draft,
  hasStoredApiKey,
  trusted = false,
  busy,
  onTrustWindow,
  onDraftChange,
  onSave,
}: ProviderQuickSetupProps) {
  const [pasteHint, setPasteHint] = useState<string | null>(null);
  const quickCopy = onboardingQuickCopy(language);
  // The tick beside a step is a picture; the words behind it are what a
  // screen reader needs, so each finished step names itself in text.
  const doneLabel = resolveCopy(language).stageDone;
  const step1DoneId = useId();
  const step2DoneId = useId();
  const step3DoneId = useId();

  const baseUrlReady = draft.baseUrl.trim().length > 0;
  const keyReady =
    draft.apiKey.trim().length > 0 ||
    hasStoredApiKey ||
    providerBaseUrlIsLocalService(draft.baseUrl);
  const modelReady = draft.model.trim().length > 0;
  const step1Done = baseUrlReady;
  const step2Done = keyReady;
  const step3Done = modelReady;
  const canSave = baseUrlReady && keyReady && modelReady;

  const handlePasteOrType = (value: string) => {
    const parsed = parseProviderConnectionPaste(value);
    if (parsed) {
      onDraftChange({
        ...(isNewApiConnectionType(parsed.connectionType) ? { name: "New API" } : {}),
        baseUrl: parsed.baseUrl,
        apiKey: parsed.apiKey,
      });
      setPasteHint(copy(language, "parsedHint"));
      return;
    }
    setPasteHint(null);
    onDraftChange({ baseUrl: value });
  };

  return (
    <form className="settings-quick-setup" onSubmit={(event) => {
      event.preventDefault();
      if (canSave && !busy) onSave();
    }}>
      <div className="settings-quick-setup__head">
        <strong>{copy(language, "title")}</strong>
      </div>

      <div className="onboarding-setup__presets" role="group" aria-label={quickCopy.quickProvidersLabel}>
        {ONBOARDING_QUICK_PROVIDERS.map((preset) => {
          const selected = draft.baseUrl.trim() === preset.baseUrl;
          return (
            <button
              key={preset.id}
              type="button"
              className={`button button--ghost button--compact onboarding-setup__preset${selected ? " is-selected" : ""}`}
              aria-pressed={selected}
              onClick={() => {
                setPasteHint(null);
                onDraftChange({
                  name: preset.id,
                  protocol: preset.protocol,
                  baseUrl: preset.baseUrl,
                  model: preset.model,
                });
              }}
            >
              {preset.label}
            </button>
          );
        })}
      </div>

      <label className="settings-field">
        <span>
          {copy(language, "pasteLabel")}
          {step1Done ? (
            <span className="settings-quick-setup__done" aria-hidden="true">
              <DoneIcon size={12} />
            </span>
          ) : null}
        </span>
        <input
          type="text"
          value={draft.baseUrl}
          aria-describedby={step1Done ? step1DoneId : undefined}
          placeholder={copy(language, "pastePlaceholder")}
          onChange={(event) => handlePasteOrType(event.target.value)}
        />
        {pasteHint ? (
          <p className="settings-sheet__note settings-sheet__note--compact">{pasteHint}</p>
        ) : null}
      </label>
      {step1Done ? (
        <span className="sr-only" id={step1DoneId}>
          {doneLabel}
        </span>
      ) : null}

      <label className="settings-field">
        <span>
          {copy(language, "keyLabel")}
          {step2Done ? (
            <span className="settings-quick-setup__done" aria-hidden="true">
              <DoneIcon size={12} />
            </span>
          ) : null}
        </span>
        <input
          type="password"
          value={draft.apiKey}
          aria-describedby={step2Done ? step2DoneId : undefined}
          placeholder={hasStoredApiKey && !draft.apiKey ? copy(language, "keyStored") : copy(language, "keyPlaceholder")}
          onChange={(event) => onDraftChange({ apiKey: event.target.value })}
        />
      </label>
      {step2Done ? (
        <span className="sr-only" id={step2DoneId}>
          {doneLabel}
        </span>
      ) : null}

      <label className="settings-field">
        <span>
          {copy(language, "modelLabel")}
          {step3Done ? (
            <span className="settings-quick-setup__done" aria-hidden="true">
              <DoneIcon size={12} />
            </span>
          ) : null}
        </span>
        <input
          type="text"
          value={draft.model}
          aria-describedby={step3Done ? step3DoneId : undefined}
          placeholder={copy(language, "modelPlaceholder")}
          onChange={(event) => onDraftChange({ model: event.target.value })}
        />
        <p className="settings-sheet__note settings-sheet__note--compact">
          {copy(language, "modelHint")}
        </p>
      </label>
      {step3Done ? (
        <span className="sr-only" id={step3DoneId}>
          {doneLabel}
        </span>
      ) : null}

      {/* r1-g2-3: the trust step is a real control, not gray prose — an
          unconfirmed marker + button before trusting, a confirmed state after. */}
      {onTrustWindow ? (
        trusted ? (
          <p className="settings-quick-setup__trust is-trusted" data-settings-trust-action="true">
            <span className="settings-trust-action__state" data-trust-state="trusted" aria-hidden="true" />
            <span>{copy(language, "trustDone")}</span>
          </p>
        ) : (
          <button
            type="button"
            className="button button--ghost button--compact settings-quick-setup__trust settings-trust-action"
            data-settings-trust-action="true"
            onClick={() => onTrustWindow()}
          >
            <span className="settings-trust-action__state" data-trust-state="untrusted" aria-hidden="true" />
            <span>{copy(language, "trustTitle")}</span>
          </button>
        )
      ) : null}

      <button
        type="submit"
        className="action-button action-button--accent"
        disabled={!canSave || busy}
      >
        {busy ? (
          <>
            <span aria-hidden="true" className="trainer-spinner trainer-spinner--sm" />
            {copy(language, "saving")}
          </>
        ) : (
          <>
            <CheckMarkIcon size={14} />
            {copy(language, "saveLabel")}
          </>
        )}
      </button>

    </form>
  );
}
