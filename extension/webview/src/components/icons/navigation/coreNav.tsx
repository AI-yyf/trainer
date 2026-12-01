/**
 * §四十五 §四十八 Core navigation icons — redesigned per the Trainer visual
 * language (§四十六 Premium Soft Outline + Selective Fill).
 *
 * Design notes per icon:
 * - Resources: layered knowledge pages (not a bar chart)
 * - Training: focused practice frame with a center diamond (not a checklist)
 *
 * Each icon accepts `active` to show its Selective Fill element.
 */
import { TrainerIconBase,type TrainerIconProps } from "../TrainerIconBase";

type NavIconProps = Omit<TrainerIconProps, "active"> & { active?: boolean };

export function HistoryIcon({ active, ...props }: NavIconProps) {
  return (
    <TrainerIconBase {...props} active={active}>
      {/* Rewind arc sweeping out of the corner bracket */}
      <path d="M2.6 10a7.4 7.4 0 1 0 7.4-7.4 8 8 0 0 0-5.53 2.25L2.6 6.6" />
      {/* Arrow bracket the arc rewinds into */}
      <path d="M2.6 2.7v3.9h3.9" />
      {/* Clock hands */}
      <path d="M10 5.9v4.1l3.2 1.6" />
    </TrainerIconBase>
  );
}

export function CoachNavIcon({ active, ...props }: NavIconProps) {
  return (
    <TrainerIconBase {...props} active={active}>
      <path d="M4 4.2h12A1.8 1.8 0 0 1 17.8 6v5.8a1.8 1.8 0 0 1-1.8 1.8H9.2l-3.9 2.8v-2.8H4a1.8 1.8 0 0 1-1.8-1.8V6A1.8 1.8 0 0 1 4 4.2z" />
      {active ? (
        <circle cx="10" cy="8.9" r="1.5" fill="currentColor" stroke="none" />
      ) : (
        <path d="M7.2 8.9h5.6" />
      )}
    </TrainerIconBase>
  );
}

export function LearningNavIcon({ active, ...props }: NavIconProps) {
  return (
    <TrainerIconBase {...props} active={active}>
      <path d="M10 5.2C8.5 4 6.6 3.5 4 3.5v10.2c2.6 0 4.5.5 6 1.7 1.5-1.2 3.4-1.7 6-1.7V3.5c-2.6 0-4.5.5-6 1.7z" />
      <path d="M10 5.2v10.2" />
      {active ? (
        <path d="M10 5.2c-1.5-1.2-3.4-1.7-6-1.7v10.2c2.6 0 4.5.5 6 1.7z" fill="currentColor" stroke="none" opacity={0.18} />
      ) : null}
    </TrainerIconBase>
  );
}

export function RemoteIcon({ active, ...props }: TrainerIconProps & { active?: boolean }) {
  return (
    <TrainerIconBase {...props} active={active}>
      <rect x="2" y="12" width="6" height="5" rx="1" />
      <rect x="12" y="3" width="6" height="5" rx="1" />
      <path d="M5 12V8a3 3 0 0 1 3-3h4" />
      {active ? <circle cx="10" cy="5" r="1.2" fill="currentColor" stroke="none" /> : null}
    </TrainerIconBase>
  );
}
