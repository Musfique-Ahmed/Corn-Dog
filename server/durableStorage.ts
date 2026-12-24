import fs from 'fs';
import path from 'path';
import { Readable } from 'stream';
import { pipeline } from 'stream/promises';
import { config } from './config';
import { log } from './logger';

/**
 * Permanent file storage for hosts whose disk does not last.
 *
 * On a normal server the storage root *is* the storage and every function
 * here is a no-op. On a serverless host the disk is temporary and is not
 * shared between instances, so the files are kept in a private Vercel Blob
 * store and the storage root is only a cache in front of it. A file has the
 * same relative path in both, so `resources.file_path` means the same thing
 * on either kind of host.
 *
 * It is on when `BLOB_READ_WRITE_TOKEN` is set, which Vercel does when a
 * store is connected to the project.
 */
export function durableStorageEnabled(): boolean {
  return Boolean(process.env.BLOB_READ_WRITE_TOKEN);
}

/** The address `@vercel/blob` sends the browser's direct uploads to, and nothing else on that host. */
export const BLOB_UPLOAD_URL = 'https://vercel.com/api/blob/';

// Loaded on first use: a server without a store never needs the package.
const blob = () => import('@vercel/blob');

/**
 * Splits a stored path into its place on disk and its key in the store.
 * Returns null for a path outside the storage root.
 */
function locate(stored: string): { abs: string; key: string } | null {
  const root = path.resolve(config.storage.root);
  const abs = path.resolve(root, stored);
  const rel = path.relative(root, abs);
  if (rel === '' || rel.startsWith('..') || path.isAbsolute(rel)) return null;
  return { abs, key: rel.split(path.sep).join('/') };
}

/** Copies a file that was just written locally to permanent storage. */
export async function persistFile(stored: string): Promise<void> {
  if (!durableStorageEnabled()) return;
  const at = locate(stored);
  if (!at) throw new Error('cannot store a file outside the storage root');
  const { put } = await blob();
  await put(at.key, await fs.promises.readFile(at.abs), {
    access: 'private',
    addRandomSuffix: false,
    allowOverwrite: true,
  });
}

/**
 * The absolute path of a stored file, fetched from permanent storage first
 * when this instance does not have it. Null when the file does not exist.
 */
export async function ensureLocalFile(stored: string): Promise<string | null> {
  if (!durableStorageEnabled()) {
    const abs = path.isAbsolute(stored) ? stored : path.join(config.storage.root, stored);
    return fs.existsSync(abs) ? abs : null;
  }
  const at = locate(stored);
  if (!at) return null;
  if (fs.existsSync(at.abs)) return at.abs;

  const { get } = await blob();
  const found = await get(at.key, { access: 'private' });
  if (!found || !found.stream) return null;

  // Written under a temporary name and renamed, so a concurrent request
  // cannot read a half-downloaded file.
  await fs.promises.mkdir(path.dirname(at.abs), { recursive: true });
  const partial = `${at.abs}.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2)}`;
  try {
    await pipeline(
      Readable.fromWeb(found.stream as Parameters<typeof Readable.fromWeb>[0]),
      fs.createWriteStream(partial)
    );
    await fs.promises.rename(partial, at.abs);
  } catch (err) {
    await fs.promises.rm(partial, { force: true });
    throw err;
  }
  return at.abs;
}

/**
 * Deletes files from permanent storage. Never throws, for the same reason
 * as `removeResourceFile`: the database deletion has already succeeded.
 */
export async function removeDurableFiles(stored: Array<string | null | undefined>): Promise<void> {
  if (!durableStorageEnabled()) return;
  const keys = stored.flatMap((s) => {
    const at = s ? locate(s) : null;
    return at ? [at.key] : [];
  });
  if (keys.length === 0) return;
  try {
    const { del } = await blob();
    await del(keys);
  } catch (err) {
    log.error('could not delete stored files', {
      count: keys.length,
      err: err instanceof Error ? err.message : String(err),
    });
  }
}

/** The folder one user's direct uploads go to. */
const directUploadPrefix = (userId: string) => `uploads/${userId}/`;

/**
 * Permission for the browser to upload one file straight to permanent
 * storage. A serverless host caps the size of a request body well below the
 * upload allowance, so the file cannot travel through this server.
 *
 * The token is good for this one path and size limit, for a short time.
 */
export async function createDirectUpload(
  userId: string,
  originalName: string
): Promise<{ pathname: string; token: string }> {
  const clean = path.basename(originalName).replace(/[^A-Za-z0-9._-]/g, '_').slice(-150);
  const pathname = `${directUploadPrefix(userId)}${Date.now()}_${clean}`;
  const { generateClientTokenFromReadWriteToken } = await import('@vercel/blob/client');
  const token = await generateClientTokenFromReadWriteToken({
    pathname,
    maximumSizeInBytes: config.storage.maxUploadMb * 1024 * 1024,
    validUntil: Date.now() + 15 * 60 * 1000,
    addRandomSuffix: false,
    allowOverwrite: false,
  });
  return { pathname, token };
}

/** Whether a path is one `createDirectUpload` could have issued to this user. */
export function isDirectUploadOf(userId: string, pathname: unknown): pathname is string {
  if (typeof pathname !== 'string') return false;
  const prefix = directUploadPrefix(userId);
  return pathname.startsWith(prefix) && /^\d+_[A-Za-z0-9._-]+$/.test(pathname.slice(prefix.length));
}
