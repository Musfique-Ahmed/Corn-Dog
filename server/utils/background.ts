import { waitUntil } from '@vercel/functions';
import { log } from '../logger';

/**
 * Whether the server runs as short-lived functions rather than as one
 * long-lived process. Vercel sets `VERCEL` itself.
 */
export function isServerless(): boolean {
  return Boolean(process.env.VERCEL);
}

/**
 * Runs work that outlives the response.
 *
 * A long-lived process simply carries on. A serverless instance may be
 * frozen as soon as it has answered, so the work is registered with the
 * platform, which keeps the instance running until it settles.
 */
export function runInBackground(work: Promise<unknown>): void {
  const settled = work.catch((err) => {
    log.error('background work failed', {
      err: err instanceof Error ? err.message : String(err),
    });
  });
  if (isServerless()) waitUntil(settled);
}
