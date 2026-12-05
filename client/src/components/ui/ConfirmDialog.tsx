import { ReactNode, useState } from 'react';
import { Modal } from './Modal';
import { Button } from './Button';

export type ConfirmTone = 'default' | 'danger';

export interface ConfirmDialogProps {
  open: boolean;
  onClose: () => void;
  onConfirm: () => void | Promise<void>;
  title: string;
  body?: ReactNode;
  tone?: ConfirmTone;
  confirmLabel?: string;
  cancelLabel?: string;
  /** When true, the confirm button shows a spinner and is disabled. */
  busy?: boolean;
}

/**
 * Confirmation dialog primitive. Composes the shared `<Modal>` so it
 * inherits focus trap, ESC, outside-click, return-focus, body scroll
 * lock, and aria-modal for free.
 *
 * Replaces all 5 `window.confirm()` calls across the app (Sidebar,
 * Resources, Assignments, Notes, StudentDetail).
 */
export function ConfirmDialog({
  open,
  onClose,
  onConfirm,
  title,
  body,
  tone = 'default',
  confirmLabel = 'Confirm',
  cancelLabel = 'Cancel',
  busy = false,
}: ConfirmDialogProps) {
  const [internalBusy, setInternalBusy] = useState(false);

  const handleConfirm = async () => {
    try {
      setInternalBusy(true);
      await onConfirm();
    } finally {
      setInternalBusy(false);
    }
  };

  const isBusy = busy || internalBusy;

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={title}
      footer={
        <div className="cluster" style={{ gap: 'var(--sp-2)' }}>
          <Button
            variant="secondary"
            onClick={onClose}
            disabled={isBusy}
          >
            {cancelLabel}
          </Button>
          <Button
            variant={tone === 'danger' ? 'danger' : 'primary'}
            onClick={handleConfirm}
            loading={isBusy}
          >
            {confirmLabel}
          </Button>
        </div>
      }
    >
      {body && <div className="confirm-dialog__body">{body}</div>}
    </Modal>
  );
}
