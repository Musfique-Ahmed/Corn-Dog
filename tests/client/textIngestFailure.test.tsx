import { describe, it, expect, vi, afterEach } from 'vitest';
import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import React from 'react';

import { UploadModal } from '@/components/upload/UploadModal';
import { ToastProvider } from '@/components/common/Toaster';

/**
 * F4-T16 (4) — a failed text ingest was an unhandled rejection.
 *
 * The catch block was missing, so the user saw nothing and the modal
 * simply stopped being busy, which looks like success.
 *
 * The properties are asserted on behaviour, not on the shape of the
 * source.
 */

// ---------------------------------------------------------------------------
// A failed text ingest is reported
// ---------------------------------------------------------------------------

describe('the text ingest', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('reports a failure instead of leaving an unhandled rejection', async () => {
    const api = (await import('@/lib/api')).api;
    vi.spyOn(api, 'ingestText').mockRejectedValue(new Error('Text is too large'));

    render(
      <ToastProvider>
        <UploadModal open onClose={() => {}} onUploaded={vi.fn()} />
      </ToastProvider>
    );

    const user = userEvent.setup();

    // Switch to the "Paste text" tab.
    await user.click(screen.getByRole('button', { name: /paste text/i }));

    const nameInput = screen.getByPlaceholderText(/notes on the ecg/i) as HTMLInputElement;
    const bodyInput = screen.getByPlaceholderText(/paste your text/i) as HTMLTextAreaElement;
    await user.type(nameInput, 'notes');
    await user.type(bodyInput, 'some content');

    await act(async () => {
      await user.click(screen.getByRole('button', { name: /^save$/i }));
    });

    await waitFor(() => {
      expect(screen.getByText(/text is too large/i)).toBeInTheDocument();
    });
  });
});
