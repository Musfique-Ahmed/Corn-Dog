/** Is the server reachable? `navigator.onLine` alone is true on a dead Wi-Fi. */
export async function serverAnswers(): Promise<boolean> {
  if (!navigator.onLine) return false;
  try {
    await fetch('/api/health/live', { cache: 'no-store', signal: AbortSignal.timeout(8000) });
    return true;
  } catch {
    return false;
  }
}

/**
 * Load the app again, but only when the server answers: a reload without a
 * connection would swap the app for the browser's own error page.
 */
export async function reloadIfOnline(reload = () => window.location.reload()): Promise<boolean> {
  if (!(await serverAnswers())) return false;
  reload();
  return true;
}

const KEY = 'trustcal:reloads';

/**
 * A page opened just before a new version went out asks for files that are
 * gone; loading the app again gets the new ones. Each failure (its message
 * names the file) reloads once a minute at most, so that a file which is
 * really missing cannot make it loop.
 */
export async function recoverFromMissingFile(error: unknown, reload?: () => void): Promise<void> {
  const failure = String((error as Error | undefined)?.message ?? error);
  await reloadIfOnline(() => {
    try {
      const now = Date.now();
      const recent = Object.entries(
        JSON.parse(window.sessionStorage.getItem(KEY) ?? '{}') as Record<string, number>
      ).filter(([, at]) => now - at < 60_000);
      if (recent.some(([known]) => known === failure)) return;
      window.sessionStorage.setItem(KEY, JSON.stringify(Object.fromEntries([...recent, [failure, now]])));
    } catch {
      return; // no storage, so nothing would stop a loop
    }
    (reload ?? (() => window.location.reload()))();
  });
}
