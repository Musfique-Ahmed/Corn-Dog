import React, { useCallback, useEffect, useState } from 'react';
import { api } from '@/lib/api';
import { useSession } from '@/context/SessionContext';
import * as sessionHint from '@/lib/session';
import { Icons } from '@/components/common/Icon';
import { LogoMark } from '@/components/common/LogoMark';
import {
  Banner,
  Button,
  Card,
  Field,
  Input,
  Segmented,
  Tabs,
} from '@/components/ui';
import type { Persona } from '@shared/types';

/**
 * Phase 9 — real auth + Phase D primitive migration.
 *
 * Tabs:
 *   - Log in  — email + password → POST /api/auth/login
 *   - Sign up — name + email + password → POST /api/auth/sign-up
 *   - Dev personas — only when the server reports `dev_enabled=true`.
 *
 * Composition: <Card> as the surface, <Tabs> for the three modes,
 * <Field> + <Input> for every text field, <Button> for submit and
 * persona actions, <Banner> for the error / info surface. Preserves
 * every existing data-testid so the QA harness still finds its targets.
 */
type Tab = 'login' | 'signup' | 'dev';

export function SignInPage() {
  const { signIn, signInWithPassword, signUp } = useSession();
  const [tab, setTab] = useState<Tab>('login');
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [asTeacher, setAsTeacher] = useState(false);
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [info, setInfo] = useState<string | null>(null);

  const [devEnabled, setDevEnabled] = useState(false);
  const [personas, setPersonas] = useState<Persona[]>([]);

  const fetchDevState = useCallback(async () => {
    try {
      const { dev_enabled } = await api.auth.devEnabled();
      setDevEnabled(dev_enabled);
      if (dev_enabled) {
        try {
          const list = await api.auth.personas();
          setPersonas(list);
        } catch {
          /* dev personas route may be 404 in some envs — ignore */
        }
      }
    } catch {
      /* whoami-style fallback path: silently disable dev */
      setDevEnabled(false);
    }
  }, []);

  useEffect(() => {
    fetchDevState();
  }, [fetchDevState]);

  // Reset error/info when switching tabs.
  useEffect(() => {
    setErr(null);
    setInfo(null);
  }, [tab]);

  const navigateForRole = (role: 'student' | 'teacher' | 'admin' | null) => {
    window.location.hash = role === 'teacher' || role === 'admin' ? '#/teacher/dashboard' : '#/';
  };

  const submitLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setErr(null);
    setInfo(null);
    try {
      // F4-T2 — the session is refreshed by the context, so the
      // application stops rendering this form once the sign-in
      // succeeds. The page used to call the API itself and navigate,
      // which left the session's user null and the form on screen.
      const sess = await signInWithPassword(email.trim().toLowerCase(), password);
      navigateForRole(sess.role);
    } catch (err: any) {
      // F4-T3 — the failure carries the response's status, so the
      // branch below is reachable.
      const status: number | undefined = err?.status;
      const msg =
        status === 401
          ? 'Invalid email or password.'
          : (err?.message ?? 'Login failed.');
      setErr(msg);
      setBusy(false);
    }
  };

  const submitSignup = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setErr(null);
    setInfo(null);
    if (password.length < 8) {
      setErr('Password must be at least 8 characters.');
      setBusy(false);
      return;
    }
    try {
      // F4-T2 — the session is refreshed by the context, for the same
      // reason as the sign-in above.
      const sess = await signUp({
        name: name.trim(),
        email: email.trim().toLowerCase(),
        password,
        ...(asTeacher ? { code: code.trim() } : {}),
      });
      navigateForRole(sess.role);
    } catch (err: any) {
      // F4-T3 — the failure carries the response's status, so the
      // branch below is reachable.
      const status: number | undefined = err?.status;
      const msg =
        status === 409
          ? 'An account with that email already exists. Try logging in.'
          : (err?.message ?? 'Sign-up failed.');
      setErr(msg);
      setBusy(false);
    }
  };

  const onPickDevPersona = async (p: Persona) => {
    setBusy(true);
    setErr(null);
    try {
      await signIn(p.email);
      navigateForRole(p.role);
    } catch (e: any) {
      setErr(e?.message ?? 'Sign-in failed');
      setBusy(false);
    }
  };

  const lastEmail = sessionHint.getHint();
  const lastPersona = lastEmail ? personas.find((p) => p.email === lastEmail) : null;

  const tabItems = [
    { value: 'login' as const, label: 'Log in' },
    { value: 'signup' as const, label: 'Sign up' },
    ...(devEnabled ? [{ value: 'dev' as const, label: 'Dev personas' }] : []),
  ];

  return (
    <div className="sign-in-page">
      <Card as="section" padded="none" className="sign-in-card">
        <header className="sign-in-header">
          <span className="brand-mark brand-mark--lg" aria-hidden>
            <LogoMark size={38} />
          </span>
          <h1>Welcome to TrustCal</h1>
          <p className="sign-in-subtitle">
            {tab === 'login'
              ? 'Log in to continue.'
              : tab === 'signup'
              ? 'Create your account.'
              : 'Pick a dev persona to continue.'}
          </p>
        </header>

        <Tabs<Tab>
          value={tab}
          onChange={setTab}
          items={tabItems.map((t) => ({
            value: t.value,
            label:
              t.value === 'dev' ? (
                <span data-testid="dev-tab">{t.label}</span>
              ) : (
                t.label
              ),
          }))}
          aria-label="Sign-in mode"
        />

        {err && (
          <div style={{ marginTop: 12 }}>
            <Banner tone="danger">{err}</Banner>
          </div>
        )}
        {info && (
          <div style={{ marginTop: 12 }}>
            <Banner tone="info">{info}</Banner>
          </div>
        )}

        {tab === 'login' && (
          <form
            className="sign-in-form"
            onSubmit={submitLogin}
            noValidate
            style={{ marginTop: 16, display: 'flex', flexDirection: 'column', gap: 12 }}
          >
            <Field label="Email" required>
              <Input
                type="email"
                autoComplete="email"
                required
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                disabled={busy}
                placeholder="you@example.com"
                data-testid="login-email"
              />
            </Field>
            <Field label="Password" required>
              <Input
                type="password"
                autoComplete="current-password"
                required
                minLength={8}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                disabled={busy}
                placeholder="At least 8 characters"
                data-testid="login-password"
              />
            </Field>
            <Button
              type="submit"
              variant="primary"
              size="lg"
              fullWidth
              loading={busy}
              disabled={!email || !password}
              data-testid="login-submit"
              style={{ marginTop: 4 }}
            >
              {busy ? 'Logging in…' : 'Log in'}
            </Button>
          </form>
        )}

        {tab === 'signup' && (
          <form
            className="sign-in-form"
            onSubmit={submitSignup}
            noValidate
            style={{ marginTop: 16, display: 'flex', flexDirection: 'column', gap: 12 }}
          >
            <Segmented<'student' | 'teacher'>
              aria-label="I am a"
              value={asTeacher ? 'teacher' : 'student'}
              onChange={(v) => setAsTeacher(v === 'teacher')}
              options={[
                { value: 'student', label: 'I’m a student' },
                { value: 'teacher', label: 'I’m a teacher' },
              ]}
            />
            <Field label="Name" required>
              <Input
                type="text"
                autoComplete="name"
                required
                value={name}
                onChange={(e) => setName(e.target.value)}
                disabled={busy}
                placeholder="Your display name"
                data-testid="signup-name"
              />
            </Field>
            <Field label="Email" required>
              <Input
                type="email"
                autoComplete="email"
                required
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                disabled={busy}
                placeholder="you@example.com"
                data-testid="signup-email"
              />
            </Field>
            <Field label="Password" required>
              <Input
                type="password"
                autoComplete="new-password"
                required
                minLength={8}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                disabled={busy}
                placeholder="At least 8 characters"
                data-testid="signup-password"
              />
              <PasswordStrengthMeter value={password} />
            </Field>
            {asTeacher && (
              <Field
                label="Teacher code"
                required
                help="From whoever runs TrustCal at your school."
              >
                <Input
                  type="text"
                  autoComplete="off"
                  autoCapitalize="characters"
                  spellCheck={false}
                  value={code}
                  onChange={(e) => setCode(e.target.value)}
                  disabled={busy}
                  data-testid="signup-code"
                />
              </Field>
            )}
            <Button
              type="submit"
              variant="primary"
              size="lg"
              fullWidth
              loading={busy}
              disabled={!name || !email || password.length < 8 || (asTeacher && !code.trim())}
              data-testid="signup-submit"
              style={{ marginTop: 4 }}
            >
              {busy ? 'Creating account…' : 'Create account'}
            </Button>
          </form>
        )}

        {tab === 'dev' && devEnabled && (
          <div
            role="tabpanel"
            aria-label="Dev personas"
            className="sign-in-dev"
            style={{ marginTop: 16, display: 'flex', flexDirection: 'column', gap: 12 }}
          >
            <p className="sign-in-note">
              Dev-only — these accounts bypass the password flow. Disable with
              <code> TRUSTCAL_ENABLE_DEV_AUTH=false</code>.
            </p>
            {lastPersona && !busy && (
              <Button
                variant="ghost"
                leftIcon={<Icons.Refresh size={14} />}
                onClick={() => onPickDevPersona(lastPersona)}
                aria-label={`Sign back in as ${lastPersona.email}`}
                data-testid="dev-sign-back-in"
              >
                Sign back in as {lastPersona.email}
              </Button>
            )}
            <div className="persona-picker">
              {personas.length === 0 && (
                <div className="sign-in-loading">
                  <span className="spinner" /> Loading personas…
                </div>
              )}
              {personas.map((p) => (
                <button
                  key={p.id}
                  type="button"
                  className="persona-card"
                  onClick={() => onPickDevPersona(p)}
                  disabled={busy}
                  aria-label={`Sign in as ${p.email}`}
                  data-testid="dev-persona-card"
                >
                  <span className={`persona-role persona-role--${p.role}`}>{p.role}</span>
                  <span className="persona-name">{p.name}</span>
                  <span className="persona-email sign-in-subtitle">{p.email}</span>
                </button>
              ))}
            </div>
          </div>
        )}
      </Card>
    </div>
  );
}

/**
 * Visual strength meter for the password field. Pure UI — the server is
 * the only authority on what's accepted (>= 8 chars). We render an
 * extra "too short" cue while typing before the user submits.
 */
function PasswordStrengthMeter({ value }: { value: string }) {
  const score = scoreStrength(value);
  if (!value) return null;
  const labels = ['Too short', 'Weak', 'Okay', 'Good', 'Strong'];
  const colors = ['var(--danger)', 'var(--danger)', 'var(--warning)', 'var(--accent)', 'var(--accent)'];
  const idx = Math.min(labels.length - 1, Math.max(0, Math.floor(score * labels.length)));
  return (
    <div className="sign-in-strength" aria-live="polite">
      <div className="sign-in-strength-bar">
        <div
          className="sign-in-strength-fill"
          style={{
            width: `${Math.max(8, Math.round(score * 100))}%`,
            background: colors[idx],
          }}
        />
      </div>
      <span className="sign-in-strength-label">{labels[idx]}</span>
    </div>
  );
}

function scoreStrength(pw: string): number {
  if (!pw) return 0;
  if (pw.length < 8) return pw.length / 16; // 0 → 0.4375 across the 0–7 range
  const hasLower = /[a-z]/.test(pw);
  const hasUpper = /[A-Z]/.test(pw);
  const hasDigit = /\d/.test(pw);
  const hasSymbol = /[^A-Za-z0-9]/.test(pw);
  const classes = [hasLower, hasUpper, hasDigit, hasSymbol].filter(Boolean).length;
  if (pw.length >= 24 && classes >= 3) return 1;
  if (classes >= 3) return 0.75;
  if (classes === 2 && (hasUpper || hasSymbol)) return 0.75;
  if (classes === 2) return 0.5;
  return 0.25;
}
