import { describe, it, expect, vi, beforeEach } from 'vitest';
import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import React from 'react';

import { UploadModal } from '@/components/upload/UploadModal';
import { ToastProvider } from '@/components/common/Toaster';

/**
 * F4-T7 — the upload drop zone is reachable from the keyboard.
 *
 * The defect: the drop zone was a `<div>` carrying an `onClick`. A
 * `div` is not focusable, does not appear in the tab order, and does
 * not respond to Enter or Space. A keyboard user could not reach the
 * file picker at all — the only way to open it was to point at it.
 *
 * The file input it triggered was `display: none`, which removes it
 * from the accessibility tree and the tab order entirely, so there
 * was no second route in either.
 *
 * The properties pinned here:
 *
 *   1. The drop zone is a focusable control with an accessible name.
 *   2. Activating it from the keyboard opens the file picker.
 *   3. The picker itself is not removed from the accessibility tree.
 *   4. The pointer behaviour is unchanged: a click still opens it,
 *      and a dropped file still uploads.
 *   5. The drop zone is a **button**, not a `div` with `role` and
 *      `tabIndex` — the role is what makes the keyboard work, and a
 *      hand-rolled role would have to reimplement what the element
 *      gives for free.
 */

/**
 * Renders the upload modal with the providers it needs.
 *
 * The `<Modal>` primitive moves focus to its first focusable element
 * on mount, in a `setTimeout(…, 0)`. A test that focuses a control
 * before that timeout fires has its focus stolen a moment later, and
 * the keystroke then goes to the wrong element. The modal is
 * therefore allowed to settle before the test touches it.
 */
async function renderModal(onUploaded = vi.fn()) {
  const result = render(
    <ToastProvider>
      <UploadModal
        open
        onClose={() => {}}
        onUploaded={onUploaded}
      />
    </ToastProvider>
  );
  await waitFor(() => {
    expect(document.activeElement).not.toBe(document.body);
  });
  return result;
}

/**
 * The drop zone — the control the user drops a file onto or clicks to
 * browse.
 */
function dropZone(): HTMLElement {
  // The drop zone is the button whose name mentions browsing. The
  // modal's own buttons ("Cancel") are not it.
  const button = screen
    .getAllByRole('button')
    .find((b) => /browse/i.test(b.textContent ?? ''));
  expect(button, 'the drop zone is not a button').toBeDefined();
  return button!;
}

/**
 * The hidden file input the drop zone opens.
 */
function filePicker(): HTMLInputElement {
  const input = document.getElementById('file-picker') as HTMLInputElement | null;
  expect(input, 'the file picker is not in the document').not.toBeNull();
  return input!;
}

describe('the upload drop zone', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it('is a button', async () => {
    await renderModal();

    // The role is what makes the keyboard work. A `div` with
    // `role="button"` would have to reimplement Enter and Space
    // handling and the focus ring; the element gives both.
    const zone = dropZone();
    expect(zone.tagName).toBe('BUTTON');
    expect(zone).toHaveAttribute('type', 'button');
  });

  it('receives keyboard focus', async () => {
    const user = userEvent.setup();
    await renderModal();

    const zone = dropZone();

    await user.tab();
    // The modal traps focus, so the zone may not be the very first
    // stop. What matters is that it is *reachable*: tabbing forward
    // must eventually land on it.
    let reached = false;
    for (let i = 0; i < 20 && !reached; i += 1) {
      if (document.activeElement === zone) reached = true;
      else await user.tab();
    }

    expect(reached, 'the drop zone is not in the tab order').toBe(true);
    expect(zone).toHaveFocus();
  });

  it('opens the file picker when activated from the keyboard', async () => {
    const user = userEvent.setup();
    await renderModal();

    const picker = filePicker();
    // The picker is opened by the drop zone's click handler calling
    // `click()` on it. jsdom does not implement `HTMLInputElement`'s
    // `click()` opening a file dialog, so the call is observed
    // directly: that the activation reached the picker is the
    // property under test.
    const click = vi.spyOn(picker, 'click');

    const zone = dropZone();
    zone.focus();
    expect(zone).toHaveFocus();

    await user.keyboard('{Enter}');

    expect(click, 'the keyboard did not open the file picker').toHaveBeenCalled();
  });

  it('opens the file picker when activated with the space bar', async () => {
    const user = userEvent.setup();
    await renderModal();

    const picker = filePicker();
    const click = vi.spyOn(picker, 'click');

    const zone = dropZone();
    zone.focus();
    await user.keyboard(' ');

    expect(click, 'the space bar did not open the file picker').toHaveBeenCalled();
  });

  it('opens the file picker on a pointer click too', async () => {
    const user = userEvent.setup();
    await renderModal();

    const picker = filePicker();
    const click = vi.spyOn(picker, 'click');

    await user.click(dropZone());

    expect(click).toHaveBeenCalled();
  });

  it('keeps the picker in the accessibility tree', async () => {
    await renderModal();

    const picker = filePicker();

    // `display: none` removes an element from the accessibility tree
    // entirely. The visually-hidden technique — clipped to a single
    // pixel — keeps it reachable.
    expect(picker.style.display).not.toBe('none');
    expect(picker).toBeInTheDocument();
  });

  it('is not nested inside the button', async () => {
    await renderModal();

    // A `<button>`'s content model forbids interactive descendants, and
    // a nested file input would re-trigger the button's own click
    // handler — opening the picker twice.
    const zone = dropZone();
    expect(zone.contains(filePicker())).toBe(false);
  });

  it('uploads a file that is dropped onto it', async () => {
    const { api } = await import('@/lib/api');
    const upload = vi.spyOn(api, 'uploadFile').mockResolvedValue({
      id: 'r-1',
      name: 'notes.pdf',
      type: 'pdf',
    } as any);

    await renderModal();

    const file = new File(['hello'], 'notes.pdf', { type: 'application/pdf' });
    const zone = dropZone();

    // jsdom's `DataTransfer` is not constructible, so the files are
    // attached to the event object directly.
    const event = new Event('drop', { bubbles: true, cancelable: true });
    Object.defineProperty(event, 'dataTransfer', {
      value: { files: [file] } as unknown as DataTransfer,
    });

    // The upload is asynchronous — it sets the busy state, calls the
    // API and pushes a toast — so the dispatch and the settling are
    // both inside `act`, or React warns about an update that landed
    // outside one.
    await act(async () => {
      zone.dispatchEvent(event);
    });

    expect(upload, 'the dropped file was not uploaded').toHaveBeenCalled();
  });
});

describe('the upload picker', () => {
  it('accepts the format the selected tab names', async () => {
    const user = userEvent.setup();
    await renderModal();

    // The default tab is PDF.
    expect(filePicker().getAttribute('accept')).toBe('.pdf');

    // The "Notes" tab accepts documents.
    await user.click(screen.getByRole('button', { name: 'Notes' }));
    const accept = filePicker().getAttribute('accept') ?? '';
    expect(accept).toContain('.docx');
    expect(accept).toContain('.txt');
    expect(accept).toContain('.md');

    // The "Image" tab accepts images.
    await user.click(screen.getByRole('button', { name: 'Image' }));
    expect(filePicker().getAttribute('accept')).toBe('image/*');
  });
});
