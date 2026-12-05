import { ReactNode, useRef, useCallback } from 'react';
import { createPortal } from 'react-dom';

import { useFocusTrap } from './useFocusTrap';

export interface ModalProps {
  open: boolean;
  onClose: () => void;
  title: ReactNode;
  children?: ReactNode;
  footer?: ReactNode;
  wide?: boolean;
  /** Whether clicking the backdrop closes the modal. Default true. */
  closeOnBackdrop?: boolean;
  /** Hide the explicit close button (when the only path is via the footer). */
  hideCloseButton?: boolean;
  /** Render as a left-edge off-canvas drawer instead of a dialog. */
  drawer?: boolean;
  /** Optional className for the inner dialog. */
  className?: string;
}

/**
 * Single Modal primitive used by every dialog in the app.
 *
 * Guarantees:
 *  - Focus trap: Tab cycles inside the modal only.
 *  - Return-focus: previous focus is restored on close.
 *  - Body scroll lock while open.
 *  - ESC closes.
 *  - Click-outside (backdrop) closes — unless `closeOnBackdrop={false}`.
 *  - aria-modal="true" + role="dialog" + aria-labelledby.
 *
 * Renders into a portal at document.body, so z-index + stacking is reliable.
 */
export function Modal({
  open,
  onClose,
  title,
  children,
  footer,
  wide = false,
  closeOnBackdrop = true,
  hideCloseButton = false,
  drawer = false,
  className,
}: ModalProps) {
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const titleIdRef = useRef<string>(`modal-title-${Math.random().toString(36).slice(2, 9)}`);

  // F4-T8 — the focus trap, the return-focus, the ESC handling and
  // the body scroll lock were a second copy of `useFocusTrap`, the
  // hook that already ships in this directory and that the bell
  // dropdown uses. Two copies of a focus trap is two copies of the
  // behaviour, and they had already drifted: the copy here excluded
  // `[tabindex]` elements from the initial focus target, while the
  // hook includes them.
  //
  // The hook is now the only implementation. `onEscape` closes the
  // modal and `lockScroll` locks the page behind it — the same two
  // behaviours the copy provided.
  useFocusTrap(dialogRef, open, { onEscape: onClose, lockScroll: true });

  const onBackdropMouseDown = useCallback(
    (e: React.MouseEvent<HTMLDivElement>) => {
      if (!closeOnBackdrop) return;
      if (e.target === e.currentTarget) onClose();
    },
    [closeOnBackdrop, onClose],
  );

  if (!open) return null;

  const dialog = (
    <div
      className={['modal-backdrop', drawer ? 'modal-backdrop--drawer' : ''].filter(Boolean).join(' ')}
      onMouseDown={onBackdropMouseDown}
      // Stop backdrop clicks bubbling to other overlays (e.g. side-panel click outside).
      onClick={(e) => e.stopPropagation()}
    >
      <div
        ref={dialogRef}
        className={[
          'modal',
          wide ? 'modal--wide' : '',
          drawer ? 'modal--drawer' : '',
          className ?? '',
        ]
          .filter(Boolean)
          .join(' ')}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleIdRef.current}
      >
        <header className="modal__header">
          <h2 id={titleIdRef.current} className="modal__title">
            {title}
          </h2>
          {!hideCloseButton && (
            <button
              type="button"
              className="modal__close focus-ring"
              aria-label="Close dialog"
              onClick={onClose}
            >
              ×
            </button>
          )}
        </header>
        <div className="modal__body">{children}</div>
        {footer ? <footer className="modal__footer">{footer}</footer> : null}
      </div>
    </div>
  );

  return createPortal(dialog, document.body);
}