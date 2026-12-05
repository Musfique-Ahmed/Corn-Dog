import React from 'react';

/**
 * The gate the application sits behind until it knows who the user is.
 *
 * **The defect this replaces.** The gate had two states — loading and
 * loaded — and the init request's failure belonged to neither. When
 * `getProfile` failed, `user` and `prefs` stayed null, the gate
 * rendered the spinner, and the spinner spun forever. The application
 * looked like it was loading: no error, no explanation, and no way
 * forward.
 *
 * The gate now has a third state. A failure says what happened and
 * offers a retry.
 *
 * It is its own component rather than a branch inside `App.tsx` for two
 * reasons: the failure path is a real, reachable state that deserves
 * its own name, and it can be rendered on its own — the whole
 * application root cannot be mounted in the test environment, because
 * the shell pulls in components the jsdom setup does not provide.
 */
export interface LoadingGateProps {
  /** True while the session lookup is still in flight. */
  loading: boolean;
  /** The profile, once it has loaded. */
  user: unknown;
  /** The preferences, once they have loaded. */
  prefs: unknown;
  /** The failure message, if the init request failed. */
  error?: string | null;
}

export function LoadingGate({ loading, user, prefs, error }: LoadingGateProps) {
  // A failure is only reported once the session lookup has settled.
  // While it is still in flight, a failure cannot yet be distinguished
  // from "not loaded yet" — reporting it early would flash an error
  // on every ordinary page load.
  if (error && !loading) {
    return (
      <div style={{ display: 'grid', placeItems: 'center', height: '100vh' }}>
        <div className="card error-card" style={{ padding: 32, maxWidth: 520 }}>
          <h2>Could not load TrustCal</h2>
          <p className="muted">{error}</p>
          <p className="muted">
            The server may be starting, or unreachable. Check that it is running, then try again.
          </p>
          <button className="btn" onClick={() => window.location.reload()}>
            Try again
          </button>
        </div>
      </div>
    );
  }

  if (loading || !user || !prefs) {
    return (
      <div style={{ display: 'grid', placeItems: 'center', height: '100vh' }}>
        <div className="card" style={{ padding: 32, display: 'flex', gap: 12, alignItems: 'center' }}>
          <span className="spinner" />
          <span>Loading TrustCal...</span>
        </div>
      </div>
    );
  }

  return null;
}
