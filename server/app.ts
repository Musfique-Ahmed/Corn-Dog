import path from 'path';
import fs from 'fs';
import cors from 'cors';
import compression from 'compression';
import express, { type Express, type Request, type Response, type NextFunction } from 'express';
import cookieParser from 'cookie-parser';
import { config } from './config';
import { currentUserMiddleware } from './middleware/currentUser';
import { limiterFor, exactPaths } from './middleware/rateLimit';
import { securityHeaders, nonceFor } from './middleware/securityHeaders';
import { isAllowedOrigin } from './middleware/origins';
import { userAiScope } from './ai/userKey';
import aiKeyRouter from './routes/aiKey';
import { sameOriginGuard } from './middleware/originCheck';
import { requestContext } from './middleware/requestContext';
import { log } from './logger';
import { HttpError } from './utils/httpError';
import { describeForCaller, logFault } from './utils/describeForCaller';

import { healthRouter } from './routes/health';
import chatsRouter from './routes/chats';
import chatStreamRouter from './routes/chat';
import resourcesRouter from './routes/resources';
import practiceRouter from './routes/practice';
import analyticsRouter from './routes/analytics';
import audioRouter from './routes/audio';
import userRouter from './routes/user';

import authRouter from './routes/auth';
import cohortsRouter from './routes/cohorts';
import studentsRouter from './routes/students';
import assignmentsRouter from './routes/assignments';
import announcementsRouter from './routes/announcements';
import teacherNotesRouter from './routes/teacherNotes';
import reportsRouter from './routes/reports';
import leaderboardRouter from './routes/leaderboard';
import adminRouter from './routes/admin';
import notificationsRouter from './routes/notifications';

/**
 * The Express application, assembled without starting anything.
 *
 * `server/index.ts` imports `createApp()`, runs the migrations, and listens.
 * The authorization tests import it too and drive it over in-process HTTP
 * requests, so the suite exercises the shipped routing and middleware
 * rather than a copy of it.
 *
 * `resolveCaller` exists for that test seam. In production it is left
 * undefined and the real `currentUserMiddleware` resolves the session
 * cookie. A test supplies it to stand in for the database lookup, which
 * is the one part of the request path that needs a live Postgres.
 */
export interface AppOptions {
  /**
   * Replaces the session-cookie resolution for a request. Returns the
   * authenticated user, or null for an anonymous request. When omitted,
   * `currentUserMiddleware` resolves the `tc_uid` cookie.
   */
  resolveCaller?: (req: Request) => Promise<unknown | null>;
  /** Serve the built client from client/dist. Defaults to true when it exists. */
  serveClient?: boolean;
}

export function createApp(opts: AppOptions = {}): Express {
  const app = express();

  /**
   * F3-T12 — trust the reverse proxy's forwarded address, to the
   * extent the deployment says to.
   *
   * Without this, `req.ip` is the proxy's address for every caller
   * behind it, so the address-keyed rate-limit fallback would put all
   * of them in one bucket and one client's burst would refuse
   * everyone. With too much trust, a client can forge its own address
   * with a forged `X-Forwarded-For` and choose the bucket it is
   * counted against — so the depth is a deployment decision, not a
   * constant. `TRUST_PROXY` decides it; see `parseTrustProxy` in
   * `server/config.ts` for the rules.
   *
   * The default is one hop, which is what a deployment that
   * terminates TLS at a single reverse proxy needs.
   */
  app.set('trust proxy', config.server.trustProxy);

  /**
   * Response compression.
   *
   * The built client's entry chunk is 324KB of JavaScript, and it was
   * being served **uncompressed**. That file is the critical path of the
   * first paint: the route chunk cannot execute until the entry chunk has
   * arrived, and the application's data requests cannot start until the
   * entry chunk has been parsed.
   *
   * Measured on a throttled mobile connection, the entry chunk took 3.5s
   * to arrive and the largest contentful paint landed at 5.8s. Gzipped,
   * the same file is about 97KB — roughly a third of the transfer.
   *
   * The threshold is left at the package default (1KB), so small
   * responses are not compressed: a JSON payload that is already a few
   * hundred bytes gains nothing and pays the CPU.
   *
   * The long-lived streams are excluded. `compression` buffers a response
   * to compress it, and an event stream has no end — the buffer would
   * hold every announcement until the connection closed, so the stream
   * would deliver nothing in real time. The `filter` below passes those
   * paths through untouched.
   */
  app.use(
    compression({
      filter: (req, res) => {
        // The notification stream is a long-lived response.
        if (req.path.startsWith('/api/notifications/stream')) return false;
        // The chat stream is a long-lived response too.
        if (req.path.startsWith('/api/chat/stream')) return false;
        return compression.filter(req, res);
      },
    })
  );

  app.use(
    cors({
      /**
       * F2-T4 — the origin allowlist.
       *
       * The server used to grant a credentialed cross-origin response
       * to *any* origin, which let a page on any site read the
       * application's responses with the caller's cookie attached. The
       * grant is now limited to the configured list.
       *
       * A request with no origin — a same-origin request, or a
       * non-browser caller such as a script — is approved without a
       * cross-origin grant; there is no origin to grant to.
       */
      origin: (origin, cb) => {
        if (!origin) return cb(null, true);
        if (isAllowedOrigin(origin)) return cb(null, true);
        // An origin outside the list is not approved. The `cors`
        // package then omits the cross-origin headers, so the browser
        // refuses the response — the request still reaches the
        // server, but the page cannot read the answer.
        return cb(null, false);
      },
      credentials: true,
    })
  );

  // F2-T4 — the protective response headers. Every response carries
  // them, including the ones the routers never reach.
  app.use(securityHeaders());
  // F3-T6 — the request identifier and the access log.
  //
  // Mounted first, so every response carries the identifier — including
  // the ones the rate limiters and the origin guard refuse, which are
  // exactly the requests an operator most wants to find.
  app.use(requestContext());
  // F2-T3 — the request body cap.
  //
  // A body above the cap is refused at the parser, before it is
  // buffered, so an oversized request cannot occupy memory. The cap is
  // deliberately below the upload allowance: the upload path is
  // multipart and is governed by multer's own `fileSize` limit, so
  // raising this cap is not what raises the upload ceiling.
  //
  // **The pasted-text allowance is scoped to its own route.** A paste
  // of notes is not a control body, and refusing it at 2 MiB is
  // arbitrary — but *raising the global cap* to accommodate it would
  // hand every other endpoint the same allowance, so a 24 MB JSON
  // body posted to `/api/auth/login` would be buffered. So the large
  // limit is mounted on the one path that needs it, ahead of the
  // general parser, and the general parser keeps its own cap for
  // everything else.
  //
  // The two parsers must not both run on the same request: the first
  // one to parse the body wins, and the second would see it already
  // consumed. Express's `json()` skips a request whose body is
  // already parsed, so mounting them in this order is safe — the
  // route-scoped parser runs first for the path it covers, and the
  // general parser runs for everything else.
  const textLimitMb = Math.ceil(config.storage.maxTextBytes / (1024 * 1024));
  app.use(
    '/api/resources/text',
    // The parser's allowance is a little above the route's, because
    // the parser measures the *encoded* body and the route measures
    // the *content*. JSON quoting and escaping make the encoded body
    // larger than the content it carries, so a paste of exactly
    // `maxTextBytes` would be refused here with the generic
    // "request body too large" rather than by the route's own check,
    // which names the size and the limit. One extra megabyte covers
    // the encoding overhead.
    express.json({ limit: `${textLimitMb + 1}mb` })
  );
  const bodyLimit = `${config.bodyLimitMb}mb`;
  app.use(express.json({ limit: bodyLimit }));
  app.use(express.urlencoded({ extended: true, limit: bodyLimit }));
  // Session cookie support. Required before currentUserMiddleware so
  // resolveUser can read req.cookies.tc_uid.
  app.use(cookieParser());

  if (opts.resolveCaller) {
    app.use(async (req: Request, _res: Response, next: NextFunction) => {
      try {
        const user = await opts.resolveCaller!(req);
        if (user) (req as Request & { user?: unknown }).user = user;
        next();
      } catch (err) {
        next(err);
      }
    });
  } else {
    app.use(currentUserMiddleware);
  }

  // Ties the request to its user, so AI calls use that user's own key.
  app.use(userAiScope);

  // F3-T7 — the health and probe endpoints.
  //
  // Mounted before the rate limiters, because an orchestrator polls
  // these and a probe must never be the thing that exhausts an
  // allowance. Three separate questions are answered here:
  //
  //   GET /api/health/live   — is the process running? (no dependency)
  //   GET /api/health/ready  — can it serve traffic now? (database)
  //   GET /api/health        — what is the state of everything? (human)
  app.use('/api/health', healthRouter);

  // -------------------------------------------------------------------------
  // Rate limiters (F2-T2)
  //
  // Every limiter is registered before any router, because Express
  // runs middleware in registration order — a limiter mounted after a
  // router would never see the request that router handled.
  //
  // The limiters key on the resolved caller, so they must run after
  // `currentUserMiddleware`, which is registered above them.
  //
  // The tiered allowances come first so a request refused by a tight
  // tier never reaches the general allowance's counter.
  // -------------------------------------------------------------------------

  // Authentication. Each attempt costs a memory-hard scrypt derivation,
  // so this is the tier an attacker aims at. The limiter runs before
  // the route, so a refused attempt never reaches the password check.
  // These routes run before a user exists, so they key on the address.
  app.use(exactPaths(['/api/auth/login'], limiterFor('auth')));
  app.use(exactPaths(['/api/auth/sign-up'], limiterFor('auth')));
  // Guessing class codes is held to the same pace as guessing passwords.
  app.use(exactPaths(['/api/cohorts/join'], limiterFor('auth')));

  // Generation. A full model turn per request. The exact paths matter:
  // a prefix mount on `/api/chat` would also catch `/api/chats`, which
  // is a different router with a different cost.
  app.use(exactPaths(['/api/chat', '/api/chat/stream'], limiterFor('generation')));

  // Ingestion. An upload or a URL fetch, each doing parsing and
  // embedding work.
  app.use(
    exactPaths(
      [
        '/api/resources/upload',
        '/api/resources/upload-complete',
        '/api/resources/url',
        '/api/resources/youtube',
        // Checking a key makes several calls to Google.
        '/api/ai-key',
      ],
      limiterFor('ingestion')
    )
  );

  // The generous allowance over everything else.
  app.use(limiterFor('general'));

  // F2-T5 — cross-site request rejection.
  //
  // Mounted in front of every router. The check only touches the
  // state-changing methods, so the event stream and the report
  // downloads are unaffected.
  app.use(sameOriginGuard);

  app.use('/api/chats', chatsRouter);
  app.use('/api/chat', chatStreamRouter);
  app.use('/api/resources', resourcesRouter);
  app.use('/api/practice', practiceRouter);
  app.use('/api/analytics', analyticsRouter);
  app.use('/api/audio', audioRouter);
  app.use('/api/ai-key', aiKeyRouter);
  app.use('/api', userRouter);

  // Teacher + cohorts + assignments + announcements + notes + reports
  app.use('/api/auth', authRouter);
  app.use('/api/cohorts', cohortsRouter);
  app.use('/api/students', studentsRouter);
  app.use('/api/assignments', assignmentsRouter);
  app.use('/api/announcements', announcementsRouter);
  app.use('/api/teacher-notes', teacherNotesRouter);
  app.use('/api/reports', reportsRouter);

  // The cohort-router shares the URL prefix, so the leaderboard service
  // gets its own file and is mounted under the cohort prefix.
  app.use('/api/cohorts/:id/leaderboard', leaderboardRouter);

  // Admin-only system endpoints + SSE notification stream.
  app.use('/api/admin', adminRouter);
  app.use('/api/notifications', notificationsRouter);

  // In production serve the built client.
  const clientDist = path.join(config.projectRoot, 'client', 'dist');
  const shouldServeClient = opts.serveClient ?? fs.existsSync(clientDist);
  if (shouldServeClient && fs.existsSync(clientDist)) {
    const indexPath = path.join(clientDist, 'index.html');

    /*
     * The document carries two inline scripts: one that preloads the
     * current route's chunk, and one that switches the deferred
     * stylesheets back on. Both are inline, and the content security
     * policy permits inline scripts only when they carry the response's
     * nonce.
     *
     * The nonce is therefore stamped into the document here, where it is
     * known, and the same value goes into the policy header. `index.html`
     * is read per request rather than served as a static file, because the
     * nonce is different for every response — a cached document would
     * carry a stale one and its scripts would be blocked.
     */
    const sendIndex = (req: Request, res: Response, next: NextFunction): void => {
      const nonce = nonceFor(req, res);
      fs.readFile(indexPath, 'utf8', (err, html) => {
        if (err) {
          next(err);
          return;
        }
        let withNonce = nonce
          ? html.replace(/__CSP_NONCE__/g, nonce)
          : html;
        res.setHeader('Content-Type', 'text/html; charset=utf-8');
        res.setHeader('Cache-Control', 'no-cache');
        res.send(withNonce);
      });
    };

    app.use(
      express.static(clientDist, {
        /*
         * `index: false` stops the static middleware from answering `/` with
         * `index.html`. The document has to go through `sendIndex`, because
         * the per-response nonce is stamped into it there; served as a plain
         * file it would carry the build's `__CSP_NONCE__` placeholder and
         * the browser would block the inline scripts.
         */
        index: false,
        /*
         * The built assets are content-hashed: `index-<hash>.js`,
         * `index-<hash>.css`. The hash changes whenever the file's contents
         * change, so a given URL always serves the same bytes. That makes
         * them safe to cache for a year — a new build produces a new URL,
         * and the old one is simply never requested again.
         *
         * Without this header the browser treats them as ordinary
         * revalidate-on-every-use resources, and a repeat visit
         * re-downloads the entry chunk that the previous visit had
         * already paid for.
         *
         * `index.html` is excluded: it is the document that names the
         * current asset URLs, so it must always be revalidated.
         */
        setHeaders(res, filePath) {
          /*
           * `index.html` is served by `sendIndex` instead, because it needs
           * the per-response nonce stamped into it.
           */
          if (filePath.endsWith('.html')) {
            res.setHeader('Cache-Control', 'no-cache');
            return;
          }
          if (filePath.includes(`${path.sep}assets${path.sep}`)) {
            res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
          }
        },
      })
    );
    /*
     * `index.html` is excluded from the static handler so that it always
     * goes through `sendIndex`.
     */
    app.get('/index.html', sendIndex);
    app.get('*', (req, res, next) => {
      if (req.path.startsWith('/api/')) return next();
      sendIndex(req, res, next);
    });
  }

  // F3-T12 — an unmatched application path answers as not found.
  //
  // There was no not-found handler at all, so an unmatched `/api/…`
  // path fell through to Express's built-in one. That built-in
  // answers with an HTML page — `<!DOCTYPE html>… Cannot GET
  // /api/nope` — which is a **200-level shape the client cannot
  // parse**. The API's own responses are all `{ ok, … }` JSON, so a
  // client that calls a path the server does not have receives
  // something that fails to parse as JSON rather than an answer it
  // can act on: a fetch wrapper's `response.json()` throws a
  // `SyntaxError` instead of reading a 404.
  //
  // The handler is mounted **after** every router and after the
  // client document, so it only sees requests that genuinely matched
  // nothing.
  //
  // The shape matches the rest of the API: `{ ok: false, error }`,
  // with the status in the status code. The message names the path,
  // because "not found" with no path is an answer an operator cannot
  // act on.
  app.use((req: Request, res: Response, next: NextFunction) => {
    if (res.headersSent) return next();
    res.status(404).json({
      ok: false,
      error: `not found: ${req.path}`,
    });
  });

  // Error handler — HttpError instances map to their status code; everything
  // else is a 500. Keeps the response shape consistent with `fail()`.
  app.use(
    (
      err: Error & { status?: number; type?: string; code?: string; field?: string },
      _req: Request,
      res: Response,
      _next: NextFunction
    ) => {
      if (err instanceof HttpError) {
        if (!res.headersSent) {
          res.status(err.status).json({ ok: false, error: err.message, ...(err.extra ?? {}) });
        }
        return;
      }
      // F2-T3 — a body the parser refused. `body-parser` raises this
      // with a 413 status and a `entity.too.large` type; without this
      // branch it would fall through to the 500 below and tell the
      // caller the server broke, when in fact the request was too big.
      if (err.type === 'entity.too.large') {
        if (!res.headersSent) {
          res.status(413).json({ ok: false, error: 'request body too large' });
        }
        return;
      }
      // A malformed body is the client's mistake, not the server's.
      if (err.type === 'entity.parse.failed') {
        if (!res.headersSent) {
          res.status(400).json({ ok: false, error: 'malformed request body' });
        }
        return;
      }
      // A multipart upload multer refused. `LIMIT_FILE_SIZE` means
      // the file was larger than `storage.maxUploadMb` — that is a
      // 413, not a 500. It used to fall through to the generic branch
      // below, which told the caller the server broke, when the only
      // thing wrong was the size of their file.
      //
      // The other multer limits are the client's fault too: too many
      // files, or an unexpected field name. They are 400s.
      if (err.code === 'LIMIT_FILE_SIZE') {
        if (!res.headersSent) {
          res.status(413).json({
            ok: false,
            error: `file too large — the limit is ${config.storage.maxUploadMb} MB`,
          });
        }
        return;
      }
      if (
        err.code === 'LIMIT_FILE_COUNT' ||
        err.code === 'LIMIT_UNEXPECTED_FILE' ||
        err.code === 'LIMIT_PART_COUNT' ||
        err.code === 'LIMIT_FIELD_COUNT'
      ) {
        if (!res.headersSent) {
          res.status(400).json({ ok: false, error: 'invalid upload' });
        }
        return;
      }
      // F3-T4 — the internal detail reaches the log, and only the log.
      // The caller gets a generic message: the fault's own message can
      // carry a SQL statement, a path on the host, or an upstream
      // service's error body, and none of that belongs in a browser.
      logFault(err);
      if (!res.headersSent) {
        const described = describeForCaller(err);
        res.status(described.status).json({ ok: false, error: described.message });
      }
    }
  );

  return app;
}

export default createApp;
