import { describe, it, expect, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import React from 'react';

import type { User, UserPreferences } from '@shared/types';
import { SettingsPage } from '@/pages/SettingsPage';
import { ToastProvider } from '@/components/common/Toaster';

/**
 * F4-T7 — the settings page offers nothing that cannot be completed.
 *
 * The defect: the account section carried two rows that did nothing.
 *
 * 1. **"Change password (local)"** collected a current password and a
 *    new password and had **no way to submit them**. There was no
 *    button, no form, and no `api` method for it. The values were
 *    written into local state and read back only by the two inputs'
 *    `value` attributes — so the page asked the user for a password
 *    and threw it away. A user who typed a password there had every
 *    reason to believe it had been changed.
 *
 * 2. **"Two-factor authentication"** read *"Disabled (local-first
 *    single user)"*. It described an action the application does not
 *    perform, and offered nothing to do.
 *
 * The properties pinned here:
 *
 *   1. The page carries no password input.
 *   2. The page carries no row describing two-factor authentication.
 *   3. What is left on the page can be completed: the name field has
 *      a Save button that calls the API.
 *   4. The removal is not a hiding — the elements are gone from the
 *      source, not merely hidden with CSS.
 */

/**
 * A user with everything the settings page reads.
 */
function user(): User {
  return {
    id: 'u-1',
    email: 'med.student@example.edu',
    name: 'Ada',
    role: 'student',
    created_at: '2026-01-01T00:00:00.000Z',
    updated_at: '2026-01-01T00:00:00.000Z',
  };
}

/**
 * Preferences with everything the settings page reads.
 */
function prefs(): UserPreferences {
  return {
    user_id: 'u-1',
    theme: 'system',
    response_style: 'balanced',
    study_level: 'clinical',
    language: 'english',
    medical_terminology: 'standard',
    show_sources: true,
    show_confidence: true,
    show_insights: true,
    strict_source_mode: false,
    audiobook_enabled: false,
    show_visualizations: false,
  };
}

/**
 * Renders the settings page with the providers it needs.
 */
function renderPage() {
  return render(
    <ToastProvider>
      <SettingsPage
        prefs={prefs()}
        setPrefs={() => {}}
        user={user()}
        setUser={() => {}}
      />
    </ToastProvider>
  );
}

describe('the settings page', () => {
  it('carries no password input', () => {
    renderPage();

    // A password field with no way to submit it asks the user for a
    // secret and then discards it.
    expect(document.querySelector('input[type="password"]')).toBeNull();
    expect(screen.queryByLabelText(/current password/i)).toBeNull();
    expect(screen.queryByLabelText(/new password/i)).toBeNull();
    expect(screen.queryByText(/change password/i)).toBeNull();
  });

  it('carries no row describing two-factor authentication', () => {
    renderPage();

    expect(screen.queryByText(/two-factor/i)).toBeNull();
    expect(screen.queryByText(/2fa/i)).toBeNull();
  });

  it('does not mention a security control the application does not have', () => {
    renderPage();

    // Nothing on the page may advertise a capability the application
    // does not perform.
    const text = document.body.textContent ?? '';
    expect(text).not.toMatch(/two-factor/i);
    expect(text).not.toMatch(/change password/i);
  });

  it('keeps the name field, and the Save button that completes it', async () => {
    const user_ = userEvent.setup();
    const { api } = await import('@/lib/api');
    const update = vi.spyOn(api, 'updateProfile').mockResolvedValue(user());

    renderPage();

    // The account section still has the one control that can actually
    // be completed.
    const nameField = screen.getByLabelText(/default name/i);
    expect(nameField).toBeInTheDocument();

    const save = screen.getByRole('button', { name: /save/i });
    expect(save).toBeInTheDocument();

    await user_.clear(nameField);
    await user_.type(nameField, 'Grace');
    await user_.click(save);

    expect(update).toHaveBeenCalledWith({ name: 'Grace' });
  });

  it('still offers the other sections', async () => {
    const user_ = userEvent.setup();
    renderPage();

    // The account section is one of five; removing two rows from it
    // must not have removed the page.
    expect(screen.getByRole('tab', { name: 'Appearance' })).toBeInTheDocument();
    await user_.click(screen.getByRole('tab', { name: 'Appearance' }));
    expect(screen.getByRole('tabpanel')).toBeInTheDocument();
  });
});

describe('the settings page source', () => {
  it('has no password state left behind', async () => {
    const fs = await import('node:fs');
    const path = await import('node:path');

    const source = fs.readFileSync(
      path.join(process.cwd(), 'client', 'src', 'pages', 'SettingsPage.tsx'),
      'utf-8'
    );

    // The state that collected the password is gone with the rows that
    // used it. A state hook that nothing reads is dead code, and the
    // F4-T5 work removed exactly this kind.
    expect(source).not.toMatch(/setP\b/);
    expect(source).not.toMatch(/type="password"/);
  });
});
