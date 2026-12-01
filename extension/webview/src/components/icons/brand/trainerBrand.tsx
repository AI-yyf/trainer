/**
 * §四十五 Brand-adjacent status icons.
 *
 * The TSX brand-mark mirror (TrainerMarkIcon) was removed as dead code; the
 * canonical mark still lives in extension/media/trainer-icon.svg (Activity
 * Bar), extension/media/trainer.svg and media/trainer-icon.png — change all
 * of them together if the mark is ever re-introduced as a component.
 */
import { TrainerIconBase,type TrainerIconProps } from "../TrainerIconBase";

/** §四十五: Remote icon — two nodes connected by an arc (local ↔ remote). */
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
