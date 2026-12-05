import { useEffect, useRef, type RefObject } from 'react';

/**
 * Focus trap + return-focus + ESC-to-close hook. Used by `<Modal>` and any
 * popover that needs the same a11y guarantees without the centered-modal UX
 * (e.g. the bell dropdown, which is anchored to its trigger button).
 *
 * - Tab / Shift+Tab cycle inside the referenced element.
 * - On mount, focus moves to the first focusable child.
 * - On unmount, focus returns to the previously focused element.
 * - If `onEscape` is provided, pressing Escape calls it.
 * - Optionally locks body scroll while active (`lockScroll`).
 */

/**
 * The elements the trap considers focusable.
 *
 * One list, used for both the Tab cycling and the initial focus. The
 * two used to differ — the Tab cycling included `[tabindex]` elements
 * and the initial focus did not — so a dialog whose first control
 * carried a `tabindex` cycled through it but never received focus
 * when it opened.
 */
const FOCUSABLE =
  'a[href], button:not([disabled]), textarea:not([disabled]), input:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])';

export function useFocusTrap(
  ref: RefObject<HTMLElement | null>,
  active: boolean,
  options: { onEscape?: () => void; lockScroll?: boolean } = {},
) {
  const { onEscape, lockScroll = false } = options;

  // F4-T8 — the escape handler is read through a ref, so that a new
  // `onEscape` identity — which is what a parent passing an inline
  // arrow function produces on every render — does not tear the
  // effect down and start the trap again.
  const escapeRef = useRef(onEscape);
  escapeRef.current = onEscape;

  // The element focus returns to when the trap closes, and whether
  // the initial focus has already been applied for this activation.
  //
  // These are refs rather than state because they describe the
  // activation's lifecycle, not the render's: the effect below must
  // run exactly once per activation, no matter how many times the
  // component re-renders while it is open.
  const returnFocusTo = useRef<HTMLElement | null>(null);
  const didInitialFocus = useRef(false);

  /**
   * The activation lifecycle: capture the return-focus target, move
   * focus inside once, and restore the return-focus target when the
   * trap closes.
   *
   * This effect's dependencies are the activation, not the handler,
   * so a re-render does not yank the user's focus back to the top of
   * the dialog.
   */
  useEffect(() => {
    if (!active) return;
    const el = ref.current;
    if (!el) return;

    if (!didInitialFocus.current) {
      didInitialFocus.current = true;
      returnFocusTo.current = document.activeElement as HTMLElement | null;
    }

    let prevOverflow = '';
    if (lockScroll) {
      prevOverflow = document.body.style.overflow;
      document.body.style.overflow = 'hidden';
    }

    const t = window.setTimeout(() => {
      const focusables = el.querySelectorAll<HTMLElement>(FOCUSABLE);
      focusables[0]?.focus();
    }, 0);

    return () => {
      window.clearTimeout(t);
      if (lockScroll) document.body.style.overflow = prevOverflow;
      // Only restore focus when the trap is genuinely closing. The
      // cleanup also runs when `active` flips to false, which is the
      // close; but it also runs if the element itself unmounts, which
      // is the close too.
      returnFocusTo.current?.focus?.();
      didInitialFocus.current = false;
      returnFocusTo.current = null;
    };
  }, [active, lockScroll, ref]);

  /**
   * The key handler lifecycle: Tab cycling and Escape.
   *
   * Kept separate from the activation lifecycle so that a new
   * `onEscape` identity does not restart the trap. The handler reads
   * the current handler through `escapeRef`.
   */
  useEffect(() => {
    if (!active) return;
    const el = ref.current;
    if (!el) return;

    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && escapeRef.current) {
        e.stopPropagation();
        escapeRef.current();
        return;
      }
      if (e.key !== 'Tab') return;
      const focusables = el.querySelectorAll<HTMLElement>(FOCUSABLE);
      if (focusables.length === 0) return;
      const first = focusables[0];
      const last = focusables[focusables.length - 1];
      if (e.shiftKey && document.activeElement === first) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && document.activeElement === last) {
        e.preventDefault();
        first.focus();
      }
    };
    document.addEventListener('keydown', onKey);

    return () => {
      document.removeEventListener('keydown', onKey);
    };
  }, [active, ref]);
}
