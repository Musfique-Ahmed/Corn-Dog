import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { api } from '@/lib/api';
import { AI_KEY_CHANGED, AiKeySection } from '@/components/settings/AiKeySection';
import { ToastProvider } from '@/components/common/Toaster';

const NONE = { configured: false, hint: null, model: null, site_ai: false };
const SAVED = { configured: true, hint: 'x7Qp', model: 'gemini-3.6-flash', site_ai: false };

const show = () => render(<ToastProvider><AiKeySection /></ToastProvider>);

beforeEach(() => {
  vi.restoreAllMocks();
  vi.spyOn(api, 'aiKeyStatus').mockResolvedValue(NONE);
});

describe('the AI key settings', () => {
  it('saves a key, shows only its ending, and tells the app', async () => {
    const save = vi.spyOn(api, 'saveAiKey').mockResolvedValue(SAVED);
    const changed = vi.fn();
    window.addEventListener(AI_KEY_CHANGED, changed);
    show();
    await userEvent.type(await screen.findByLabelText('Gemini API key'), ' my-secret-key ');
    await userEvent.click(screen.getByRole('button', { name: 'Check and save' }));
    expect(await screen.findByText('x7Qp')).toBeTruthy();
    expect(save).toHaveBeenCalledWith('my-secret-key');
    expect(document.body.innerHTML).not.toContain('my-secret-key');
    expect(changed).toHaveBeenCalledOnce();
    window.removeEventListener(AI_KEY_CHANGED, changed);
  });

  it('shows why a key was refused and keeps what was typed', async () => {
    vi.spyOn(api, 'saveAiKey').mockRejectedValue(new Error('Google did not accept this key.'));
    show();
    const field = await screen.findByLabelText('Gemini API key');
    await userEvent.type(field, 'wrong');
    await userEvent.click(screen.getByRole('button', { name: 'Check and save' }));
    expect(await screen.findByText('Google did not accept this key.')).toBeTruthy();
    expect((field as HTMLInputElement).value).toBe('wrong');
  });

  it('can be walked through from start to end by pressing the picture', async () => {
    show();
    const field = await screen.findByLabelText('Gemini API key');
    const picture = screen.getByRole('group', { name: 'Practice picture' });
    for (const name of ['I’ve signed in', 'Tick the box', 'Continue', 'Create API key', 'Create key', 'Copy key', 'Paste the key in the box', 'Check and save']) {
      const button = Array.from(picture.querySelectorAll('button')).find((b) => (b.getAttribute('aria-label') ?? b.textContent?.trim()) === name);
      expect(button, name).toBeTruthy();
      await userEvent.click(button!);
    }
    expect(screen.getByText(/Step 7 of 7/)).toBeTruthy();
    // A look-alike of Google's page must never take anything typed into it.
    expect(picture.querySelector('input, textarea, form')).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: 'Add my key' }));
    await waitFor(() => expect(document.activeElement).toBe(field));
  });
});

describe('the phone menu', () => {
  it('is not shown on the sign-in page, where it covered the sign-up button', async () => {
    const source = (await import('node:fs')).readFileSync('client/src/components/layout/AppShell.tsx', 'utf8');
    expect(source).toMatch(/showBottomNav = isMobile && route\.name !== 'sign-in'/);
  });
});
