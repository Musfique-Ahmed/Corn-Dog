import fs from 'fs';
import multer from 'multer';
import path from 'path';
import { Router, type Request, type Response } from 'express';
import { asyncRouter, ok, fail, wrap } from '../utils/asyncHandler';
import { requireUserId } from '../middleware/currentUser';
import { config } from '../config';
import { relativeUploadPath, safeUploadPath, ensureStorageDirs } from '../storage';
import { query } from '../db/pool';
import {
  createDirectUpload,
  durableStorageEnabled,
  ensureLocalFile,
  isDirectUploadOf,
  persistFile,
  removeDurableFiles,
} from '../durableStorage';
import { userAiScope } from '../ai/userKey';
import { runInBackground } from '../utils/background';
import {
  createResource,
  deleteResource,
  getResource,
  listResources,
  processResource,
  processImageContent,
  setResourceGuidelineRegion,
} from '../resources/repository';
import { ingestUrl, ingestYouTube, parseYouTubeVideoId } from '../resources/ingest';
import { resolveAndAssertPublic, UnsafeUrlError } from '../resources/urlSafety';
import {
  sniffFileType,
  servedContentType,
  UnsupportedFileTypeError,
  type SniffedFile,
} from '../resources/fileTypes';
import { saveExtractedText } from '../storage';
import { visionDescribe } from '../resources/vision';
import { trackEvent } from '../analytics/service';
import { log } from '../logger';
import { sanitizeMessage } from '../utils/describeForCaller';
import type { GuidelineRegion } from '../../shared/types';
import { isGuidelineRegion } from '../../shared/types';
import { requireUuidParam } from '../utils/uuid';

/**
 * Parses the optional `guideline_region` field from a request body. Accepts:
 *   * null / undefined  → no region (caller decides what to do)
 *   * 'global_who'      → explicit region
 *   * any other valid GuidelineRegion code
 * Returns an error message for unknown values, null otherwise.
 */
function parseRegion(body: Record<string, unknown> | undefined): {
  region: GuidelineRegion | null | undefined;
  err?: string;
} {
  const raw = body?.guideline_region;
  if (raw === undefined || raw === null || raw === '') return { region: undefined };
  if (typeof raw !== 'string') return { region: undefined, err: 'guideline_region must be a string' };
  if (!isGuidelineRegion(raw)) return { region: undefined, err: `Unknown guideline_region: ${raw}` };
  return { region: raw };
}

const router = asyncRouter();
ensureStorageDirs();

const upload = multer({
  storage: multer.diskStorage({
    destination: (_req, _file, cb) => cb(null, path.join(config.storage.root, 'uploads')),
    filename: (_req, file, cb) => {
      const stamp = Date.now();
      const clean = path.basename(file.originalname).replace(/[^A-Za-z0-9._-]/g, '_');
      cb(null, `${stamp}_${clean}`);
    },
  }),
  limits: {
    fileSize: config.storage.maxUploadMb * 1024 * 1024,
  },
});

// GET /api/resources
router.get(
  '/',
  wrap(async (req, res) => {
    const userId = requireUserId(req);
    const items = await listResources(userId);
    return ok(res, items);
  })
);

// GET /api/resources/:id
router.get(
  '/:id',
  wrap(async (req, res) => {
    const userId = requireUserId(req);
    const r = await getResource(requireUuidParam(req.params.id, 'resource'), userId);
    if (!r) return fail(res, 'Resource not found', 404);
    return ok(res, r);
  })
);

// DELETE /api/resources/:id
router.delete(
  '/:id',
  wrap(async (req, res) => {
    const userId = requireUserId(req);
    await deleteResource(requireUuidParam(req.params.id, 'resource'), userId);
    return ok(res, { deleted: true });
  })
);

// POST /api/resources/:id/reprocess
router.post(
  '/:id/reprocess',
  wrap(async (req, res) => {
    const userId = requireUserId(req);
    const r = await getResource(requireUuidParam(req.params.id, 'resource'), userId);
    if (!r) return fail(res, 'Resource not found', 404);
    runInBackground(
      processResource(r.id, userId).catch(() => {
        /* errors already recorded in resource.status */
      })
    );
    return ok(res, { reprocessing: true });
  })
);

// POST /api/resources/upload   (multipart 'file')
router.post(
  '/upload',
  upload.single('file'),
  userAiScope,
  wrap(async (req, res) => {
    const userId = requireUserId(req);
    if (!req.file) return fail(res, 'No file uploaded');
    return registerUpload(req, res, userId, req.file);
  })
);

// POST /api/resources/upload-token   { name }
//
// Asks how to upload a file. With permanent storage configured the answer
// is a token for sending it there directly; otherwise `direct` is false and
// the client posts the file to `/upload`.
router.post(
  '/upload-token',
  wrap(async (req, res) => {
    const userId = requireUserId(req);
    if (!durableStorageEnabled()) return ok(res, { direct: false });
    const name = req.body?.name;
    if (!name || typeof name !== 'string') return fail(res, 'name is required');
    return ok(res, { direct: true, ...(await createDirectUpload(userId, name)) });
  })
);

// POST /api/resources/upload-complete   { pathname, name, type?, subject?, guideline_region? }
//
// Registers a file the browser sent directly. It goes through the same
// checks as one that came through `/upload`.
router.post(
  '/upload-complete',
  wrap(async (req, res) => {
    const userId = requireUserId(req);
    const { pathname, name, type } = req.body ?? {};
    // The path is the caller's claim, so it has to be in their own folder.
    if (!durableStorageEnabled() || !isDirectUploadOf(userId, pathname)) {
      return fail(res, 'Unknown upload', 400);
    }
    const existing = await query(`SELECT 1 FROM resources WHERE file_path = $1`, [pathname]);
    if (existing.length > 0) return fail(res, 'Upload already registered', 409);
    const local = await ensureLocalFile(pathname);
    if (!local) return fail(res, 'Unknown upload', 400);
    return registerUpload(req, res, userId, {
      path: local,
      originalname: typeof name === 'string' && name ? name.slice(0, 255) : path.basename(pathname),
      mimetype: typeof type === 'string' ? type.slice(0, 255) : '',
      size: fs.statSync(local).size,
      alreadyStored: true,
    });
  })
);

/**
 * Checks an uploaded file, creates its resource, and starts processing it.
 */
async function registerUpload(
  req: Request,
  res: Response,
  userId: string,
  file: {
    path: string;
    originalname: string;
    mimetype: string;
    size: number;
    /** The file is already in permanent storage. */
    alreadyStored?: boolean;
  }
) {
  // F2-T7 — the kind comes from the file, not from the declaration.
  //
  // `file.mimetype` is whatever the client put in the multipart
  // part's headers. It is a claim by the party the server is
  // defending against, so it does not decide what the file is. The
  // sniff reads the file's own bytes and its extension; a file
  // outside the permitted kinds is refused, and a file whose content
  // contradicts its name is refused too.
  let sniffed: SniffedFile;
  try {
    sniffed = await sniffFileType(file.path, file.originalname);
  } catch (err) {
    if (err instanceof UnsupportedFileTypeError) {
      // The uploaded file stays on disk — multer has already written
      // it — so it is removed rather than left behind.
      try {
        fs.unlinkSync(file.path);
      } catch {
        /* the file may already be gone */
      }
      await removeDurableFiles([relativeUploadPath(file.path)]);
      log.warn('upload refused', {
        name: file.originalname,
        extension: err.extension,
        reason: err.reason,
      });
      return fail(res, 'That file type is not supported', 415);
    }
    throw err;
  }
  const kind = sniffed.kind;

  const subject = (req.body?.subject as string) || undefined;
  const regionParsed = parseRegion(req.body);
  if (regionParsed.err) return fail(res, regionParsed.err, 400);

  if (!file.alreadyStored) await persistFile(relativeUploadPath(file.path));

  const r = await createResource({
    userId,
    name: file.originalname,
    type: kind,
    subject,
    file_path: relativeUploadPath(file.path),
    // The **sniffed** type is stored, not the declared one. The
    // declared type is recorded in the metadata so the operator can
    // see that a file was mislabelled.
    mime_type: sniffed.mimeType,
    size: file.size,
    status: 'uploading',
    guideline_region: regionParsed.region,
    metadata: {
      declared_mime_type: file.mimetype,
      sniffed_mime_type: sniffed.mimeType,
      extension: sniffed.extension,
    },
  });

  await trackEvent(userId, 'resource_uploaded', { resource_id: r.id, type: kind });

  // Kick off processing asynchronously.
  runInBackground((async () => {
    if (kind === 'image') {
      try {
        const text = await visionDescribe(file.path, sniffed.mimeType);
        await processImageContent(r.id, userId, text);
      } catch (err) {
        // F3-T4 — the recorded reason names the failure but not the
        // model's error body. The detail goes to the log.
        log.error('resource ingestion failed', {
          resource_id: r.id,
          err: err instanceof Error ? err.message : String(err),
        });
        const msg = sanitizeMessage(err instanceof Error ? err.message : String(err));
        await import('../db/pool').then(({ query }) =>
          query(
            `UPDATE resources SET status='failed', error=$1 WHERE id=$2`,
            [msg, r.id]
          )
        );
      }
    } else {
      try {
        await processResource(r.id, userId);
      } catch {
        /* error captured in resource.status */
      }
    }
  })());

  return ok(res, r);
}

// POST /api/resources/url   { url, subject?, guideline_region? }
router.post(
  '/url',
  wrap(async (req, res) => {
    const userId = requireUserId(req);
    const { url, subject } = req.body ?? {};
    if (!url || typeof url !== 'string') return fail(res, 'url is required');
    const regionParsed = parseRegion(req.body);
    if (regionParsed.err) return fail(res, regionParsed.err, 400);
    let safeUrl: URL;
    try {
      safeUrl = new URL(url);
      if (!['http:', 'https:'].includes(safeUrl.protocol))
        return fail(res, 'Only http(s) URLs are supported');
    } catch {
      return fail(res, 'Invalid URL');
    }

    // F2-T6 — refuse the URL before anything is written or fetched.
    //
    // The address is checked here, before the resource row exists, so a
    // refused URL leaves no trace in the database and no request is
    // made on the server's behalf. The check is on the resolved
    // address, not on the hostname: a hostname that looks public can
    // resolve to a private address.
    //
    // The answer does not disclose whether the host resolved at all —
    // a caller probing for internal services learns only that the URL
    // was refused.
    try {
      await resolveAndAssertPublic(safeUrl.toString());
    } catch (err) {
      if (err instanceof UnsafeUrlError) {
        log.warn('url ingestion refused', {
          address: err.address,
          reason: err.reason,
        });
        return fail(res, 'That URL is not allowed');
      }
      throw err;
    }

    const r = await createResource({
      userId,
      name: safeUrl.hostname,
      type: 'url',
      subject,
      source_url: safeUrl.toString(),
      status: 'processing',
      guideline_region: regionParsed.region,
    });

    runInBackground((async () => {
      try {
        const out = await ingestUrl(safeUrl.toString());
        if (!out) {
          await query(`UPDATE resources SET status='failed', error='URL could not be fetched' WHERE id=$1`, [r.id]);
          return;
        }
        const relPath = saveExtractedText(`url_${r.id}`, out.text);
        await persistFile(relPath);
        await query(
          `UPDATE resources SET file_path = $1, name = $2 WHERE id = $3`,
          [relPath, out.title, r.id]
        );
        await processResource(r.id, userId);
      } catch (err) {
        // F3-T4 — the recorded reason names the failure but not the
        // upstream error body. The detail goes to the log.
        log.error("resource ingestion failed", {
          resource_id: r.id,
          err: err instanceof Error ? err.message : String(err),
        });
        const msg = sanitizeMessage(err instanceof Error ? err.message : String(err));
        await query(`UPDATE resources SET status='failed', error=$1 WHERE id=$2`, [msg, r.id]);
      }
    })());

    return ok(res, r);
  })
);

// POST /api/resources/youtube   { url, subject?, guideline_region? }
router.post(
  '/youtube',
  wrap(async (req, res) => {
    const userId = requireUserId(req);
    const { url, subject } = req.body ?? {};
    if (!url || typeof url !== 'string') return fail(res, 'url is required');
    const regionParsed = parseRegion(req.body);
    if (regionParsed.err) return fail(res, regionParsed.err, 400);

    // F4-T14 — the URL is checked before a resource is created, so a
    // submission that is not a YouTube video never becomes a stored row.
    // The stored value is also the *canonical* watch URL rather than
    // whatever was submitted: the id is the only part of the URL the
    // application keeps, and it is held to YouTube's own shape, so an
    // attacker-chosen path segment cannot reach the embed path the
    // client builds or the watch-page URL the server fetches.
    const videoId = parseYouTubeVideoId(url);
    if (!videoId) {
      return fail(
        res,
        'url must be a YouTube video link (for example https://www.youtube.com/watch?v=dQw4w9WgXcQ)',
        400
      );
    }
    const canonicalUrl = `https://www.youtube.com/watch?v=${videoId}`;

    const r = await createResource({
      userId,
      name: 'YouTube resource',
      type: 'youtube',
      subject,
      source_url: canonicalUrl,
      status: 'processing',
      guideline_region: regionParsed.region,
    });

    runInBackground((async () => {
      try {
        const out = await ingestYouTube(canonicalUrl);
        if (!out) {
          await query(`UPDATE resources SET status='failed', error='YouTube resource could not be parsed' WHERE id=$1`, [r.id]);
          return;
        }
        const joinedText = (out.chunks ?? [])
          .map((c) => c.text)
          .join(' ')
          .trim();
        const relPath = saveExtractedText(
          `yt_${r.id}`,
          joinedText || '(no transcript available)'
        );
        await persistFile(relPath);
        // Persist per-chunk timing in resources.metadata so processResource can
        // attribute seek_seconds/duration_seconds to each persisted chunk.
        await query(
          `UPDATE resources
              SET file_path = $1,
                  name = $2,
                  status = $3,
                  metadata = COALESCE(metadata, '{}'::jsonb)
                              || jsonb_build_object('youtube_chunks', $4::jsonb)
            WHERE id = $5`,
          [
            relPath,
            out.title,
            joinedText ? 'uploading' : 'failed',
            JSON.stringify(out.chunks ?? []),
            r.id,
          ]
        );
        if (joinedText) {
          await processResource(r.id, userId);
        } else {
          await query(
            `UPDATE resources SET status='failed', error='No English transcript available' WHERE id=$1`,
            [r.id]
          );
        }
      } catch (err) {
        // F3-T4 — the recorded reason names the failure but not the
        // upstream error body. The detail goes to the log.
        log.error("resource ingestion failed", {
          resource_id: r.id,
          err: err instanceof Error ? err.message : String(err),
        });
        const msg = sanitizeMessage(err instanceof Error ? err.message : String(err));
        await query(`UPDATE resources SET status='failed', error=$1 WHERE id=$2`, [msg, r.id]);
      }
    })());

    return ok(res, r);
  })
);

// POST /api/resources/text   { name, content, subject?, guideline_region? }
router.post(
  '/text',
  wrap(async (req, res) => {
    const userId = requireUserId(req);
    const { name, content, subject } = req.body ?? {};
    if (!name || !content) return fail(res, 'name and content required');
    // The pasted-text cap. The body is JSON, so it is bounded by the
    // parser's own limit — but that limit is sized for control bodies,
    // and its refusal message ("request body too large") does not tell
    // the user how much they pasted or what the limit is. This one
    // does, and it is checked on the *content* rather than the whole
    // request, so a long title does not eat into the allowance.
    const contentBytes = Buffer.byteLength(typeof content === 'string' ? content : String(content), 'utf8');
    if (contentBytes > config.storage.maxTextBytes) {
      const limitMb = Math.floor(config.storage.maxTextBytes / (1024 * 1024));
      return fail(
        res,
        `text too large — ${contentBytes} bytes, the limit is ${limitMb} MB`,
        413
      );
    }
    const regionParsed = parseRegion(req.body);
    if (regionParsed.err) return fail(res, regionParsed.err, 400);
    const relPath = saveExtractedText(`text_${Date.now()}`, content);
    await persistFile(relPath);
    const r = await createResource({
      userId,
      name: String(name).slice(0, 200),
      type: 'text',
      subject,
      file_path: relPath,
      mime_type: 'text/plain',
      size: content.length,
      status: 'uploading',
      guideline_region: regionParsed.region,
    });
    runInBackground(
      processResource(r.id, userId).catch(() => {
        /* errors already recorded in resource.status */
      })
    );
    return ok(res, r);
  })
);

// GET /api/resources/:id/source — returns the raw text of an extracted resource
router.get(
  '/:id/source',
  wrap(async (req, res) => {
    const userId = requireUserId(req);
    const r = await getResource(requireUuidParam(req.params.id, 'resource'), userId);
    if (!r) return fail(res, 'Resource not found', 404);
    if (!r.file_path) return fail(res, 'Resource has no file_path', 400);
    const abs = await ensureLocalFile(r.file_path);
    if (!abs) return fail(res, 'File missing on disk', 404);
    const text = fs.readFileSync(abs, 'utf-8');
    res.setHeader('Content-Type', 'text/plain; charset=utf-8');
    res.send(text);
  })
);

// GET /api/resources/:id/chunk/:chunkId — single chunk preview
router.get(
  '/:id/chunk/:chunkId',
  wrap(async (req, res) => {
    const userId = requireUserId(req);
    const r = await getResource(requireUuidParam(req.params.id, 'resource'), userId);
    if (!r) return fail(res, 'Resource not found', 404);
    const rows = await query<{
      id: string;
      content: string;
      page_number: number | null;
      section: string | null;
      page_label: string | null;
      source_start: number | null;
      source_end: number | null;
      seek_seconds: number | null;
      duration_seconds: number | null;
    }>(
      `SELECT id, content, page_number, section,
              page_label, source_start, source_end, seek_seconds, duration_seconds
         FROM resource_chunks
        WHERE id = $1 AND resource_id = $2`,
      [requireUuidParam(req.params.chunkId, 'chunk'), r.id]
    );
    if (rows.length === 0) return fail(res, 'Chunk not found', 404);
    return ok(res, rows[0]);
  })
);

/**
 * GET /api/resources/:id/file — stream the original binary file (PDF / video).
 * Used by the Resource Viewer. Supports HTTP Range so <video> scrubbing
 * works against local files. YouTube resources don't go through this route
 * (no media file is persisted for those — the viewer embeds the YouTube
 * iframe directly).
 */
router.get(
  '/:id/file',
  wrap(async (req, res) => {
    const userId = requireUserId(req);
    const r = await getResource(requireUuidParam(req.params.id, 'resource'), userId);
    if (!r) return fail(res, 'Resource not found', 404);
    if (!r.file_path) return fail(res, 'Resource has no file_path', 400);
    if (r.type === 'youtube') {
      return fail(res, 'YouTube resources do not have a local file', 400);
    }
    const abs = await ensureLocalFile(r.file_path);
    if (!abs) return fail(res, 'File missing on disk', 404);

    const stat = fs.statSync(abs);
    const total = stat.size;
    // F2-T7 — the served type is the **stored** type, which was
    // sniffed from the file at upload time. The uploader's declaration
    // is never used: it is a claim about a file, and the file is what
    // matters.
    const mime = servedContentType(r.mime_type || guessMime(abs));
    const range = req.headers.range;
    res.setHeader('Accept-Ranges', 'bytes');
    res.setHeader('Content-Type', mime);
    // The browser must not second-guess the type, and must not render
    // the file as a document in the application's origin. A stored
    // study resource is not something the application needs the browser
    // to interpret, so it is served as an attachment.
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="${attachmentName(r.name, mime)}"`
    );

    if (range) {
      const m = /^bytes=(\d*)-(\d*)$/.exec(range);
      if (!m) {
        res.setHeader('Content-Range', `bytes */${total}`);
        return fail(res, 'Invalid Range header', 416);
      }
      const start = m[1] ? parseInt(m[1], 10) : 0;
      const end = m[2] ? parseInt(m[2], 10) : total - 1;
      if (start >= total || end >= total || start > end) {
        res.setHeader('Content-Range', `bytes */${total}`);
        return fail(res, 'Range not satisfiable', 416);
      }
      res.status(206);
      res.setHeader('Content-Range', `bytes ${start}-${end}/${total}`);
      res.setHeader('Content-Length', String(end - start + 1));
      const stream = fs.createReadStream(abs, { start, end });
      stream.on('error', () => {
        if (!res.headersSent) fail(res, 'Read error', 500);
        else res.end();
      });
      stream.pipe(res);
      return;
    }

    res.setHeader('Content-Length', String(total));
    const stream = fs.createReadStream(abs);
    stream.on('error', () => {
      if (!res.headersSent) fail(res, 'Read error', 500);
      else res.end();
    });
    stream.pipe(res);
  })
);

/**
 * The name a stored file is served under.
 *
 * The name is the resource's own name, with the characters a
 * `Content-Disposition` header cannot carry removed, and with the
 * extension taken from the **served** type rather than from the name.
 * A resource named `report.pdf` that is stored as a PDF keeps its
 * name; a resource whose name says one thing and whose content is
 * another is served under a name that matches the content.
 */
function attachmentName(name: string, mimeType: string): string {
  const base = path.basename(name || 'file');
  const safe = base.replace(/[^A-Za-z0-9._ -]/g, '_').replace(/["\\]/g, '_');
  const trimmed = safe.slice(0, 120) || 'file';

  // The extension that matches the served type. The name's own
  // extension is dropped: the name is user-supplied, and the type is
  // not.
  const known: Record<string, string> = {
    'application/pdf': '.pdf',
    'text/plain; charset=utf-8': '.txt',
    'text/markdown; charset=utf-8': '.md',
    'text/plain': '.txt',
    'image/png': '.png',
    'image/jpeg': '.jpg',
    'image/gif': '.gif',
    'image/webp': '.webp',
    'image/bmp': '.bmp',
    'video/mp4': '.mp4',
    'video/webm': '.webm',
    'video/quicktime': '.mov',
    'video/x-m4v': '.m4v',
  };
  const extension = known[mimeType];
  if (!extension) return trimmed;

  const withoutExtension = trimmed.replace(/\.[A-Za-z0-9]{1,10}$/, '');
  return `${withoutExtension}${extension}`;
}

function guessMime(abs: string): string {
  const ext = path.extname(abs).toLowerCase();
  switch (ext) {
    case '.pdf':
      return 'application/pdf';
    case '.mp4':
      return 'video/mp4';
    case '.webm':
      return 'video/webm';
    case '.mov':
      return 'video/quicktime';
    case '.m4v':
      return 'video/x-m4v';
    case '.txt':
    case '.md':
      return 'text/plain; charset=utf-8';
    case '.png':
      return 'image/png';
    case '.jpg':
    case '.jpeg':
      return 'image/jpeg';
    default:
      return 'application/octet-stream';
  }
}

export default router;
