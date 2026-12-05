import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import React from 'react';

/**
 * F4-T16 (3) — a failed app init was an infinite spinner.
 *
 * `user`/`prefs` stayed null and the loading gate had no failure
 * branch, so the application looked like it was loading — with no
 * error and no way forward.
 *
 * The properties are asserted on behaviour, not on the shape of the
 * source.
 */

// ---------------------------------------------------------------------------
// A failed app init is reported, not spun on
// ---------------------------------------------------------------------------

describe('a failed application init', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('shows the failure and a retry, rather than an endless spinner', async () => {
    const { LoadingGate } = await import('@/components/layout/LoadingGate');

    // The state the old code could not represent: the init request
    // failed, so `user` and `prefs` are null — but the failure is
    // known, so the spinner must not be what the user sees.
    render(<LoadingGate loading={false} user={null} prefs={null} error="server unreachable" />);

    expect(screen.getByText(/could not load trustcal/i)).toBeInTheDocument();
    expect(screen.getByText(/server unreachable/i)).toBeInTheDocument();
    // The spinner is the failure mode being pinned: the old gate
    // rendered "Loading TrustCal..." forever.
    expect(screen.queryByText(/loading trustcal/i)).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: /try again/i })).toBeInTheDocument();
  });

  it('shows the spinner while it is genuinely still loading', async () => {
    const { LoadingGate } = await import('@/components/layout/LoadingGate');
    render(<LoadingGate loading={true} user={null} prefs={null} error={null} />);
    expect(screen.getByText(/loading trustcal/i)).toBeInTheDocument();
  });

  it('does not flash an error before the session lookup has settled', async () => {
    // A failure cannot yet be told apart from "not loaded yet" while
    // the session lookup is in flight. Reporting it then would show
    // an error on every ordinary page load.
    const { LoadingGate } = await import('@/components/layout/LoadingGate');
    render(<LoadingGate loading={true} user={null} prefs={null} error="server unreachable" />);
    expect(screen.queryByText(/could not load trustcal/i)).not.toBeInTheDocument();
    expect(screen.getByText(/loading trustcal/i)).toBeInTheDocument();
  });

  it('renders nothing once everything has loaded', async () => {
    const { LoadingGate } = await import('@/components/layout/LoadingGate');
    const { container } = render(
      <LoadingGate loading={false} user={{ id: 'u1' }} prefs={{ theme: 'light' }} error={null} />
    );
    expect(container.textContent).toBe('');
  });
});
