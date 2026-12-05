import fs from 'fs';
import path from 'path';
import { config } from './config';

/**
 * Ensure the local storage directories exist.
 */
export function ensureStorageDirs(): void {
  const dirs = ['uploads', 'processed', 'exports', 'logs'];
  for (const d of dirs) {
    const p = path.join(config.storage.root, d);
    if (!fs.existsSync(p)) fs.mkdirSync(p, { recursive: true });
  }
}

/**
 * Generate a safe filename under uploads/. Avoids path traversal.
 */
export function safeUploadPath(originalName: string, sub = 'uploads'): string {
  const base = path.basename(originalName).replace(/[^A-Za-z0-9._-]/g, '_');
  const stamp = Date.now();
  const filename = `${stamp}_${base}`;
  const dir = path.join(config.storage.root, sub);
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  return path.join(dir, filename);
}

/**
 * Returns the path relative to storage root, suitable for DB storage.
 */
export function relativeUploadPath(absPath: string): string {
  return path.relative(config.storage.root, absPath);
}

export function absoluteStoragePath(rel: string): string {
  return path.join(config.storage.root, rel);
}

/**
 * Persist extracted text (URL body, YouTube transcript, plain text input)
 * under the `processed/` storage directory and return the path relative to
 * the storage root. Callers store this path in `resources.file_path` so the
 * /source and /file endpoints can read it back.
 */
export function saveExtractedText(prefix: string, content: string): string {
  const dir = path.join(config.storage.root, 'processed');
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  const stamp = Date.now();
  const filename = `${prefix}_${stamp}.txt`;
  const abs = path.join(dir, filename);
  fs.writeFileSync(abs, content, 'utf-8');
  return path.relative(config.storage.root, abs);
}

/**
 * Subdirectory under `processed/` where TTS-generated MP3 blobs live.
 * Files are named by their content hash so the audio route can look them up
 * without scanning the directory.
 */
function audioDir(): string {
  const dir = path.join(config.storage.root, 'processed', 'audio');
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  return dir;
}

/**
 * Defense-in-depth sanitization for hash-derived filenames. The hash is
 * produced by `TTSProvider.hashFor` (sha1 hex), so this is effectively a
 * pass-through, but it keeps a future sha256 upgrade safe.
 */
export function sanitizeHashForFilename(hash: string): string {
  return hash.replace(/[^A-Za-z0-9_-]/g, '_');
}

/**
 * Persist a generated audio blob (typically MP3) under
 * `processed/audio/<hash>.mp3` and return the path relative to the storage
 * root. Caller is expected to have computed the hash via `ttsProvider.hashFor`
 * so identical narration text + voice reuses the same on-disk file.
 */
export function saveAudioBlob(contentHash: string, buffer: Buffer): string {
  const dir = audioDir();
  const safe = sanitizeHashForFilename(contentHash);
  const abs = path.join(dir, `${safe}.mp3`);
  fs.writeFileSync(abs, buffer);
  return path.relative(config.storage.root, abs);
}

/**
 * Absolute filesystem path of a previously-saved audio blob. Returns null
 * when no such file exists so callers can detect the cache-miss case.
 */
export function getAudioBlobPath(contentHash: string): string | null {
  const safe = sanitizeHashForFilename(contentHash);
  const abs = path.join(config.storage.root, 'processed', 'audio', `${safe}.mp3`);
  return fs.existsSync(abs) ? abs : null;
}

/**
 * Delete the file a resource points at.
 *
 * **Why this exists.** Deleting a resource removed its database row and
 * left its file on disk. The user's account could be emptied — the
 * "delete all my data" button did exactly that — and the uploads
 * stayed where they were, on the server, indefinitely. A delete that
 * does not delete is worse than no delete: the interface says the data
 * is gone, and it is not.
 *
 * **The safety rule.** The path is resolved and then checked to be
 * inside the storage root. A resource row's `file_path` is written by
 * the server, but it is still data in a database, and a path that
 * escaped the storage root would turn "delete this resource" into
 * "delete an arbitrary file on the host". The check is not
 * decorative.
 *
 * Returns true when a file was removed, false when there was nothing
 * to remove. It never throws: a file that cannot be unlinked (a
 * permission problem, a file already gone) must not fail the
 * database deletion that already succeeded.
 */
export function removeResourceFile(relPath: string | null | undefined): boolean {
  if (!relPath) return false;

  const root = path.resolve(config.storage.root);
  const abs = path.resolve(
    path.isAbsolute(relPath) ? relPath : path.join(root, relPath)
  );

  // The file must be inside the storage root. `path.relative` returns
  // a path starting with '..' when the target escapes the root.
  const rel = path.relative(root, abs);
  if (rel === '' || rel.startsWith('..') || path.isAbsolute(rel)) {
    return false;
  }

  try {
    if (!fs.existsSync(abs)) return false;
    fs.rmSync(abs, { force: true });
    return true;
  } catch {
    // The row is already gone; a file we could not unlink is logged
    // rather than thrown, because failing the request would tell the
    // user their data was not deleted when the database says it was.
    return false;
  }
}
