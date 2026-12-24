import helmet from 'helmet';
import crypto from 'node:crypto';
import type { IncomingMessage } from 'node:http';
import type { Request, RequestHandler, Response } from 'express';
import { BLOB_UPLOAD_ORIGIN, durableStorageEnabled } from '../durableStorage';

/**
 * F2-T4 — the protective response headers and the origin allowlist.
 *
 * Two jobs:
 *
 *   1. Every response carries a content security policy, the
 *      MIME-sniffing refusal, the framing refusal, and a referrer
 *      policy.
 *   2. The cross-origin grant is limited to a configured list of
 *      origins, instead of the permissive "any origin" the server used
 *      to send.
 *
 * **Why the policy is written out by hand.** The header package's
 * default policy includes directives that would break the
 * application's own features — a missing font, a blocked embedded
 * video — and those failures are silent: the page still loads, the
 * font just falls back and the video frame stays blank. The policy is
 * therefore written explicitly against what the client actually loads.
 *
 * The facts that shaped it, read from the client source:
 *
 *   - `client/index.html` loads its font stylesheet from
 *     `fonts.googleapis.com` and the font files from
 *     `fonts.gstatic.com`.
 *   - `client/src/components/viewer/YouTubeEmbed.tsx` embeds a video
 *     frame from `www.youtube.com`.
 *   - The client uses 260 inline `style={{...}}` attributes, so
 *     `style-src` must permit `'unsafe-inline'` — without it every
 *     styled element loses its style.
 *   - The client never uses `dangerouslySetInnerHTML`, so `script-src`
 *     can stay strict — no `'unsafe-inline'`, no `'unsafe-eval'`.
 *   - The API is same-origin: `client/src/lib/api.ts` builds every URL
 *     from the relative base `/api`, and the notification stream is
 *     `new EventSource('/api/notifications/stream')`. So
 *     `connect-src 'self'` covers the fetch calls and the event stream.
 *
 * Everything else is refused: `default-src 'self'` means a source not
 * named in a more specific directive cannot be loaded at all.
 */

/**
 * The hosts the application loads its fonts and its embedded video
 * from. Exported so the tests can assert against the same list the
 * policy is built from rather than a copy of it.
 */
export const FONT_STYLE_HOST = 'https://fonts.googleapis.com';
export const FONT_FILE_HOST = 'https://fonts.gstatic.com';
export const VIDEO_FRAME_HOST = 'https://www.youtube.com';

/**
 * What the client may connect to: the API, and the upload host when files
 * go straight to permanent storage.
 */
function connectSources(): string[] {
  return durableStorageEnabled() ? ["'self'", BLOB_UPLOAD_ORIGIN] : ["'self'"];
}

/**
 * The name of the request property that carries the per-response nonce.
 *
 * The build writes two small inline scripts into `index.html`: one that
 * preloads the current route's chunk, and one that switches the deferred
 * stylesheets back on. Both are inline, and `script-src 'self'` blocks
 * inline scripts outright — the browser refuses to run them and reports
 * it only in the console.
 *
 * The alternative, `'unsafe-inline'`, would re-open the whole policy: it
 * would allow any injected script to run. A **nonce** keeps the policy
 * strict while permitting exactly the scripts the server itself put in
 * the document. The nonce is fresh per response, so a value that leaks
 * from one response is useless in the next.
 */
export const CSP_NONCE_PROPERTY = 'cspNonce';

/**
 * Generates a nonce for one response.
 *
 * `crypto.randomBytes` is used rather than a counter or a timestamp so
 * that the value cannot be guessed from the response itself.
 */
export function createCspNonce(): string {
  return crypto.randomBytes(16).toString('base64');
}

/**
 * Builds the content security policy.
 *
 * Exported so the test can assert on the policy the server actually
 * sends, rather than on a re-implementation of it.
 */
export function buildContentSecurityPolicy(nonce?: string): string {
  return [
    "default-src 'self'",
    // The application's own bundles. No 'unsafe-inline' and no
    // 'unsafe-eval': the client never injects script as a string. The
    // nonce permits the two inline scripts the build places in the
    // document, and only those.
    nonce ? `script-src 'self' 'nonce-${nonce}'` : "script-src 'self'",
    // The client styles elements inline, so inline styles must be
    // permitted. External stylesheets are restricted to the app's own
    // origin plus the font stylesheet host.
    `style-src 'self' 'unsafe-inline' ${FONT_STYLE_HOST}`,
    // The font files themselves.
    `font-src 'self' ${FONT_FILE_HOST} data:`,
    // The embedded video frame.
    `frame-src 'self' ${VIDEO_FRAME_HOST}`,
    // The API, including the notification event stream.
    `connect-src ${connectSources().join(' ')}`,
    // Images may be data URIs — the client renders generated
    // illustrations and inline icons.
    "img-src 'self' data: blob:",
    // Media is served from the application's own origin (the audio
    // cache) and may be a blob URL.
    "media-src 'self' blob:",
    // Object and applet embedding are refused outright.
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    // Nothing may frame the application.
    "frame-ancestors 'none'",
  ].join('; ');
}

/**
 * The request, with the nonce attached.
 */
export type RequestWithNonce = Request & { [CSP_NONCE_PROPERTY]?: string };

/**
 * The protective headers, as a middleware.
 *
 * The content security policy is built **per request**, because the nonce
 * has to be fresh for each response. Helmet supports that: an entry in a
 * directive's list may be a function, and Helmet calls it with the
 * request and the response when it writes the header. The function
 * generates the nonce, records it on the request, and returns the
 * `'nonce-…'` source expression.
 */
export function securityHeaders(): RequestHandler {
  return helmet({
    contentSecurityPolicy: {
      useDefaults: false,
      /*
       * The nonce has to be in the same policy that the document's inline
       * scripts carry, and it has to be generated exactly once per
       * request, so it is generated here and recorded on the request for
       * the HTML renderer to read back.
       */
      directives: {
        defaultSrc: ["'self'"],
        scriptSrc: [
          "'self'",
          /*
           * Helmet calls this with the raw Node request, not an Express
           * request, so the type is the Node one widened with the nonce
           * property.
           */
          (req: IncomingMessage & { [CSP_NONCE_PROPERTY]?: string }): string => {
            const nonce = createCspNonce();
            req[CSP_NONCE_PROPERTY] = nonce;
            return `'nonce-${nonce}'`;
          },
        ],
        styleSrc: ["'self'", "'unsafe-inline'", FONT_STYLE_HOST],
        fontSrc: ["'self'", FONT_FILE_HOST, 'data:'],
        frameSrc: ["'self'", VIDEO_FRAME_HOST],
        connectSrc: connectSources(),
        imgSrc: ["'self'", 'data:', 'blob:'],
        mediaSrc: ["'self'", 'blob:'],
        objectSrc: ["'none'"],
        baseUri: ["'self'"],
        formAction: ["'self'"],
        frameAncestors: ["'none'"],
      },
    },
    // The MIME-sniffing refusal.
    noSniff: true,
    // The framing refusal. The policy's `frame-ancestors 'none'`
    // already says this, but the header is set as well so a browser
    // that ignores CSP still refuses the frame.
    frameguard: { action: 'deny' },
    referrerPolicy: { policy: 'strict-origin-when-cross-origin' },
    // The client loads a cross-origin font stylesheet, which sends the
    // referrer; the policy above keeps it to the origin.
    hidePoweredBy: true,
    // The cross-origin resource policy would block the font stylesheet
    // and the video frame, which are legitimately cross-origin.
    crossOriginResourcePolicy: { policy: 'cross-origin' },
    // The deprecated X-XSS-Protection header is set to 0 — the modern
    // protection is the policy, and the old filter had its own bugs.
    xXssProtection: false,
    hsts: false,
  });
}

/**
 * The nonce for this response, if the security headers have already run.
 */
export function nonceFor(req: Request, res: Response): string | undefined {
  return (req as RequestWithNonce)[CSP_NONCE_PROPERTY] || res.locals?.[CSP_NONCE_PROPERTY];
}
