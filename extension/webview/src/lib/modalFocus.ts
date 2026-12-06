import { useEffect, useRef, type RefObject } from "react";

/**
 * Focus management for an overlay surface.
 *
 * A surface that covers the page needs three things `aria-modal` does not
 * provide: focus moved into it when it opens, Tab kept from walking out of it,
 * and focus put back where it came from when it closes. Without those a
 * keyboard learner lands outside the surface they just opened, and loses their
 * place when it closes.
 *
 * This is not a modal trap. Tab wraps at the first and last control, so the
 * browser's own order applies in between and a control inside the surface that
 * answers Tab first keeps that key. Surfaces that use it may be modal or
 * non-modal dialogs alike.
 */

const FOCUSABLE_SELECTOR = [
  "a[href]",
  "button:not(:disabled)",
  "input:not(:disabled)",
  "select:not(:disabled)",
  "textarea:not(:disabled)",
  "[tabindex]:not([tabindex='-1'])",
].join(", ");

/** Hidden and inert controls are not reachable, so they must not trap Tab. */
function isReachable(element: HTMLElement): boolean {
  if (element.getClientRects().length === 0) {
    return false;
  }
  return element.closest("[inert]") === null;
}

export function focusableControls(root: ParentNode): HTMLElement[] {
  return Array.from(root.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)).filter(isReachable);
}

export function firstEnabledInput(root: ParentNode): HTMLElement | null {
  const inputs = Array.from(root.querySelectorAll<HTMLElement>("input:not(:disabled)")).filter(
    isReachable,
  );
  return inputs[0] ?? null;
}

export type InitialFocusResolver = (
  container: HTMLElement,
  controls: HTMLElement[],
) => HTMLElement | null;

export interface ModalFocusOptions {
  containerRef: RefObject<HTMLElement | null>;
  /** Containment runs while this is true and is undone when it turns false. */
  active: boolean;
  /** Escape closes the surface; omit it to leave Escape to the surface itself. */
  onEscape?: () => void;
  /** Defaults to the first reachable control, then the container. */
  resolveInitialFocus?: InitialFocusResolver;
  /** Changing this re-runs containment while the surface stays open. */
  reopenKey?: unknown;
}

export function useModalFocus({
  containerRef,
  active,
  onEscape,
  resolveInitialFocus,
  reopenKey,
}: ModalFocusOptions): void {
  const escapeRef = useRef(onEscape);
  escapeRef.current = onEscape;
  const resolverRef = useRef(resolveInitialFocus);
  resolverRef.current = resolveInitialFocus;

  useEffect(() => {
    if (!active) {
      return;
    }
    const container = containerRef.current;
    if (!container) {
      return;
    }

    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const controls = focusableControls(container);
    const initial = resolverRef.current?.(container, controls) ?? controls[0] ?? container;
    initial.focus();

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        const escape = escapeRef.current;
        // A control inside the surface that already consumed Escape (a
        // cancelling rename field, a closing listbox) keeps the surface open.
        if (!escape || event.defaultPrevented) {
          return;
        }
        event.preventDefault();
        escape();
        return;
      }
      if (event.key !== "Tab") {
        return;
      }
      // A control inside the surface that already consumed Tab (a tab list
      // walking its own tabs, a field that keeps Tab for itself) keeps that
      // key: containment must not fight a control that answered it first.
      if (event.defaultPrevented) {
        return;
      }
      const items = focusableControls(container);
      const first = items[0];
      const last = items[items.length - 1];
      const activeElement = document.activeElement;
      const inside = activeElement instanceof Node && container.contains(activeElement);
      if (!first || !last) {
        event.preventDefault();
        container.focus();
        return;
      }
      if (event.shiftKey) {
        if (!inside || activeElement === first || activeElement === container) {
          event.preventDefault();
          last.focus();
        }
        return;
      }
      if (!inside || activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    };

    document.addEventListener("keydown", handleKeyDown);
    return () => {
      document.removeEventListener("keydown", handleKeyDown);
      const activeElement = document.activeElement;
      // Focus that has already moved somewhere deliberate stays there.
      const focusStillOurs =
        activeElement === null ||
        activeElement === document.body ||
        (activeElement instanceof Node && container.contains(activeElement));
      if (focusStillOurs && previous?.isConnected) {
        previous.focus();
      }
    };
  }, [active, containerRef, reopenKey]);
}
