import { resolveCapability } from "../../../../../shared/src/capabilityResolution";
import {
  describeOfficialModelProfile,
  restoreOfficialDefaults,
} from "../../../../../shared/src/officialModelProfile";
import { formatCompactTokenLimit } from "../../../../../shared/src/smartTokenBudget";
import type { CapabilityFlags } from "../../../../../shared/src/models";
import type { ComposerLanguage } from "../../lib/types";
import { officialProfileText } from "./officialProfileCopy";

interface OfficialModelProfileCardProps {
  language: ComposerLanguage;
  model: string;
  draftCapabilities: CapabilityFlags;
  toolsLabel: string;
  visionLabel: string;
  toolsObservedState?: string;
  visionObservedState?: string;
  catalogTools?: boolean;
  catalogVision?: boolean;
  requestDefaults?: Record<string, unknown>;
  onPatchDraft: (patch: {
    capabilities?: CapabilityFlags;
    requestDefaults?: Record<string, unknown>;
    contextWindowTokens?: number;
    maxOutputTokens?: number;
  }) => void;
}

export function OfficialModelProfileCard({
  language,
  model,
  draftCapabilities,
  toolsLabel,
  visionLabel,
  toolsObservedState,
  visionObservedState,
  catalogTools,
  catalogVision,
  requestDefaults,
  onPatchDraft,
}: OfficialModelProfileCardProps) {
  const profile = describeOfficialModelProfile(model);
  const toolsChecked = resolveCapability({
    model,
    capability: "tools",
    override: draftCapabilities.toolsOverride,
    observedState: toolsObservedState,
    catalogCapability: catalogTools,
  }).enabled;
  const visionChecked = resolveCapability({
    model,
    capability: "vision",
    override: draftCapabilities.visionOverride,
    observedState: visionObservedState,
    catalogCapability: catalogVision,
  }).enabled;

  const summaryItems: string[] = [];
  if (profile.matched) {
    if (profile.contextWindowTokens) {
      summaryItems.push(
        `${officialProfileText(language, "contextLabel")}: ${formatCompactTokenLimit(profile.contextWindowTokens)}`,
      );
    }
    if (profile.maxOutputTokens) {
      summaryItems.push(
        `${officialProfileText(language, "maxOutputLabel")}: ${formatCompactTokenLimit(profile.maxOutputTokens)}`,
      );
    }
    const thinkingValue = profile.thinkingSupported
      ? profile.defaultEffort || officialProfileText(language, "auto")
      : officialProfileText(language, "off");
    summaryItems.push(`${officialProfileText(language, "thinkingLabel")}: ${thinkingValue}`);
    summaryItems.push(
      `${officialProfileText(language, "visionLabel")}: ${officialProfileText(language, profile.vision ? "on" : "off")}`,
    );
    summaryItems.push(
      `${officialProfileText(language, "toolsLabel")}: ${officialProfileText(language, profile.tools ? "on" : "off")}`,
    );
  }

  return (
    <div
      className="settings-advanced-card__capabilities"
      data-testid="settings-model-capabilities"
    >
      <div className="settings-advanced-card__section-heading">
        <strong>{officialProfileText(language, "heading")}</strong>
        <span>{officialProfileText(language, "hint")}</span>
      </div>
      {profile.matched ? (
        <div
          className="settings-sheet__note settings-sheet__note--compact"
          data-testid="official-model-profile-summary"
        >
          <span>
            {officialProfileText(
              language,
              profile.confidence === "official" ? "autoBadge" : "inferredBadge",
              profile.model,
            )}
          </span>
          {summaryItems.length > 0 ? <span>{summaryItems.join(" / ")}</span> : null}
          <button
            type="button"
            className="settings-button settings-button--ghost"
            data-testid="restore-official-model-defaults"
            onClick={() => {
              const restored = restoreOfficialDefaults({
                model: profile.model,
                capabilities: draftCapabilities,
                requestDefaults,
              });
              onPatchDraft({
                capabilities: restored.capabilities,
                requestDefaults: restored.requestDefaults,
                contextWindowTokens: restored.contextWindowTokens,
                maxOutputTokens: restored.maxOutputTokens,
              });
            }}
          >
            {officialProfileText(language, "resetDefaults")}
          </button>
        </div>
      ) : null}
      <label className="settings-advanced-toggle">
        <input
          type="checkbox"
          checked={toolsChecked}
          onChange={(event) =>
            onPatchDraft({
              capabilities: {
                ...draftCapabilities,
                tools: event.target.checked,
                toolsOverride: event.target.checked,
              },
            })
          }
        />
        <span>{toolsLabel}</span>
      </label>
      <label className="settings-advanced-toggle">
        <input
          type="checkbox"
          checked={visionChecked}
          onChange={(event) =>
            onPatchDraft({
              capabilities: {
                ...draftCapabilities,
                vision: event.target.checked,
                visionOverride: event.target.checked,
              },
            })
          }
        />
        <span>{visionLabel}</span>
      </label>
    </div>
  );
}
