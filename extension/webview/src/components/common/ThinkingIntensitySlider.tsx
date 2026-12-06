import type { CSSProperties } from "react";
import {
  thinkingBudgetForPreset,
  type ProviderThinkingEffort,
  type ProviderThinkingPreset,
} from "../../../../../shared/src/providerThinking";
import { THINKING_INTENSITY_COPY } from "../../lib/i18n/segments/coachInlineText";
import type { ComposerLanguage } from "../../lib/types";

export const THINKING_SLIDER_PRESETS: readonly ProviderThinkingPreset[] = [
  "auto",
  "disabled",
  "low",
  "medium",
  "high",
  "xhigh",
] as const;

function isEffortPreset(preset: ProviderThinkingPreset): preset is ProviderThinkingEffort {
  return preset === "low" || preset === "medium" || preset === "high" || preset === "xhigh";
}

function formatCompactBudget(tokens: number): string {
  if (tokens >= 1024) {
    return `${Math.max(1, Math.round(tokens / 1024))}k`;
  }
  return String(Math.max(1, Math.floor(tokens)));
}

export interface ThinkingIntensitySliderProps {
  value: ProviderThinkingPreset;
  onChange: (preset: ProviderThinkingPreset) => void;
  language: ComposerLanguage;
  usesBudget?: boolean;
  budgetMax?: number;
  variant?: "composer" | "settings";
  heading?: string;
  modeBadge?: string;
  ariaLabel?: string;
  disabled?: boolean;
  showHeader?: boolean;
}

/**
 * Shared 6-stop Thinking Intensity stepped slider used by both Settings
 * (`ConnectionSettingsSection`) and the Composer Model Picker (`ComposerModelMenu`).
 *
 * Geometry invariant: the `<input type="range">` rail width is `5/6` of the
 * control width plus one thumb diameter, centered horizontally, so every thumb
 * stop, track tick mark, and clickable stop button aligns on the exact same
 * vertical axis across desktop, 340px narrow sidebar, and 170px 200%-zoom widths.
 */
export function ThinkingIntensitySlider({
  value,
  onChange,
  language,
  usesBudget = false,
  budgetMax,
  variant = "composer",
  heading,
  modeBadge,
  ariaLabel,
  disabled = false,
  showHeader = true,
}: ThinkingIntensitySliderProps) {
  const copy = THINKING_INTENSITY_COPY[language] ?? THINKING_INTENSITY_COPY["en-US"];
  const resolvedHeading = heading ?? copy.heading;
  const resolvedAriaLabel = ariaLabel ?? resolvedHeading;
  const rawIndex = THINKING_SLIDER_PRESETS.indexOf(value);
  const activeIndex = rawIndex >= 0 ? rawIndex : 0;
  const activePreset = THINKING_SLIDER_PRESETS[activeIndex];
  const pct = (activeIndex / (THINKING_SLIDER_PRESETS.length - 1)) * 100;

  const activeLabel = copy[activePreset];
  const activeBudgetHint =
    usesBudget && isEffortPreset(activePreset)
      ? formatCompactBudget(thinkingBudgetForPreset(activePreset, budgetMax))
      : undefined;
  const activeReadout = activeBudgetHint ? `${activeLabel} · ${activeBudgetHint}` : activeLabel;
  const ariaValueText = activeBudgetHint ? `${activeLabel} (${activeBudgetHint})` : activeLabel;

  return (
    <div
      className={`thinking-intensity-slider thinking-intensity-slider--${variant}`}
      data-testid="thinking-intensity-slider-root"
      data-active-preset={activePreset}
      style={{ "--slider-pct": `${pct}%` } as CSSProperties}
    >
      {showHeader ? (
        <div className="thinking-intensity-slider__head">
          <span className="thinking-intensity-slider__label">{resolvedHeading}</span>
          <span className="thinking-intensity-slider__meta">
            <span
              className="thinking-intensity-slider__value coach-meta-nums"
              data-testid="thinking-intensity-active-value"
            >
              {activeReadout}
            </span>
            {modeBadge ? (
              <span className="thinking-intensity-slider__badge">{modeBadge}</span>
            ) : null}
          </span>
        </div>
      ) : null}

      <div className="thinking-intensity-slider__track-area">
        <div className="thinking-intensity-slider__rail">
          <div className="thinking-intensity-slider__track" aria-hidden="true">
            <span className="thinking-intensity-slider__fill" />
            {THINKING_SLIDER_PRESETS.map((preset, index) => (
              <span
                key={preset}
                className={`thinking-intensity-slider__tick${index <= activeIndex ? " is-passed" : ""}${index === activeIndex ? " is-current" : ""}`}
                style={{ "--tick-index": index } as CSSProperties}
              />
            ))}
          </div>
          <input
            type="range"
            className="thinking-intensity-slider__input"
            data-testid="thinking-intensity-slider"
            min={0}
            max={THINKING_SLIDER_PRESETS.length - 1}
            step={1}
            value={activeIndex}
            disabled={disabled}
            aria-label={resolvedAriaLabel}
            aria-valuetext={ariaValueText}
            onChange={(event) => {
              const nextIndex = Number(event.target.value);
              const nextPreset = THINKING_SLIDER_PRESETS[nextIndex];
              if (nextPreset && nextPreset !== activePreset) {
                onChange(nextPreset);
              }
            }}
          />
        </div>
      </div>

      <div
        className="thinking-intensity-slider__stops"
        role="group"
        aria-label={resolvedAriaLabel}
      >
        {THINKING_SLIDER_PRESETS.map((preset) => {
          const isActive = activePreset === preset;
          const stopLabel = copy[preset];
          const stopBudget =
            usesBudget && isEffortPreset(preset)
              ? formatCompactBudget(thinkingBudgetForPreset(preset, budgetMax))
              : undefined;
          return (
            <button
              key={preset}
              type="button"
              className={`thinking-intensity-slider__stop${isActive ? " is-active" : ""}`}
              data-thinking-preset={preset}
              data-budget-hint={stopBudget}
              aria-pressed={isActive}
              // The range input above is this setting's control: it takes the
              // arrow keys, carries the value text and is one tab stop. These
              // stops are the same six choices laid out for the pointer, and
              // leaving them in the tab order turned one setting into seven.
              tabIndex={-1}
              disabled={disabled}
              title={stopBudget ? `${stopLabel} (${stopBudget})` : stopLabel}
              onClick={() => {
                if (preset !== activePreset) {
                  onChange(preset);
                }
              }}
            >
              <span className="thinking-intensity-slider__stop-label">{stopLabel}</span>
            </button>
          );
        })}
      </div>
    </div>
  );
}
