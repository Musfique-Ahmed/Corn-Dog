import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { PageBoundary } from '@/components/layout/PageBoundary';
import { recoverFromMissingFile, reloadIfOnline } from '@/lib/pageLoad';

const online = (value: boolean) => vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(value);
const server = vi.fn();
const missing = (file: string) => new TypeError(`Failed to fetch dynamically imported module: ${file}`);

beforeEach(() => {
  window.sessionStorage.clear();
  server.mockReset().mockResolvedValue(new Response('ok'));
  vi.stubGlobal('fetch', server);
  online(true);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it('does not reload while offline or when the server cannot be reached', async () => {
  const reload = vi.fn();
  server.mockRejectedValue(new TypeError('Failed to fetch'));
  expect(await reloadIfOnline(reload)).toBe(false);
  online(false);
  await recoverFromMissingFile(missing('/a.js'), reload);
  expect(reload).not.toHaveBeenCalled();
  // The failed attempt is not counted: once back online it recovers.
  online(true);
  server.mockResolvedValue(new Response('ok'));
  await recoverFromMissingFile(missing('/a.js'), reload);
  expect(reload).toHaveBeenCalledTimes(1);
});

it('holds back only a repeat of the same failure, for a minute', async () => {
  const reload = vi.fn();
  const now = vi.spyOn(Date, 'now').mockReturnValue(1_000_000);
  for (const file of ['/a.js', '/b.js', '/a.js', '/b.js']) await recoverFromMissingFile(missing(file), reload);
  expect(reload).toHaveBeenCalledTimes(2);
  now.mockReturnValue(1_061_000);
  await recoverFromMissingFile(missing('/a.js'), reload);
  expect(reload).toHaveBeenCalledTimes(3);
});

it('says offline when the browser thinks it is online but the server is out of reach', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
  server.mockRejectedValue(new TypeError('Failed to fetch'));
  const Broken = () => {
    throw missing('/a.js');
  };
  render(
    <PageBoundary>
      <Broken />
    </PageBoundary>
  );
  expect(await screen.findByText(/You seem to be offline/)).toBeTruthy();
});

it('keeps the app on screen when a page fails, and clears on another page', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
  online(false);
  const Broken = () => {
    throw missing('/a.js');
  };
  const app = (page: string, child: React.ReactNode) => (
    <>
      <nav>Menu</nav>
      <PageBoundary page={page}>{child}</PageBoundary>
    </>
  );
  const { rerender } = render(app('#/practice', <Broken />));
  expect(screen.getByText('Menu')).toBeTruthy();
  expect(screen.getByText(/You seem to be offline/)).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
  await vi.waitFor(() =>
    expect((screen.getByRole('button', { name: 'Try again' }) as HTMLButtonElement).disabled).toBe(false)
  );
  rerender(app('#/', <p>Home</p>));
  expect(screen.getByText('Home')).toBeTruthy();
});
