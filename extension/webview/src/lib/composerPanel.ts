import type { RefObject } from "react";

/**
 * The contract every composer menu panel shares.
 *
 * A panel that opens over the composer without taking focus cannot be reached
 * with a forward Tab: it renders before the control that opened it, so Tab
 * from that control walks past it. Naming the panel and handing it a ref lets
 * the opener move focus inside, keep Tab inside, and give focus back when it
 * closes.
 */
export interface ComposerPanelProps {
  panelId: string;
  panelRef: RefObject<HTMLElement>;
  panelLabel: string;
}

/**
 * The composer menus that are panels.
 *
 * The history overlay opens over the composer too, but it is a surface of its
 * own: it never takes focus through the panel contract. The set lives here, as
 * a function, so the hook asks one tested question instead of repeating a
 * disjunction that a later edit can quietly widen.
 */
export function isComposerPanel(openMenu: string | undefined): boolean {
  return openMenu === "resources" || openMenu === "model" || openMenu === "context";
}

/**
 * The attributes that make a panel a dialog the opener can drive.
 *
 * `tabIndex` is what lets the panel itself take focus when it holds no
 * reachable control; the label is what a screen reader announces when focus
 * lands inside.
 */
export function composerPanelAttributes({ panelId, panelRef, panelLabel }: ComposerPanelProps) {
  return {
    id: panelId,
    ref: panelRef,
    role: "dialog" as const,
    tabIndex: -1,
    "aria-label": panelLabel,
  };
}
