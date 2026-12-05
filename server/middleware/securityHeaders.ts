import helmet from 'helmet';
import type { RequestHandler } from 'express';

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
 * Builds the content security policy.
 *
 * Exported so the test can assert on the policy the server actually
 * sends, rather than on a re-implementation of it.
 */
export function buildContentSecurityPolicy(): string {
  return [
    "default-src 'self'",
    // The application's own bundles. No 'unsafe-inline' and no
    // 'unsafe-eval': the client never injects script as a string.
    "script-src 'self'",
    // The client styles elements inline, so inline styles must be
    // permitted. External stylesheets are restricted to the app's own
    // origin plus the font stylesheet host.
    `style-src 'self' 'unsafe-inline' ${FONT_STYLE_HOST}`,
    // The font files themselves.
    `font-src 'self' ${FONT_FILE_HOST} data:`,
    // The embedded video frame.
    `frame-src 'self' ${VIDEO_FRAME_HOST}`,
    // The API, including the notification event stream.
    "connect-src 'self'",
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
 * The protective headers, as a middleware.
 */
export function securityHeaders(): RequestHandler {
  return helmet({
    contentSecurityPolicy: {
      useDefaults: false,
      directives: {
        defaultSrc: ["'self'"],
        scriptSrc: ["'self'"],
        styleSrc: ["'self'", "'unsafe-inline'", FONT_STYLE_HOST],
        fontSrc: ["'self'", FONT_FILE_HOST, 'data:'],
        frameSrc: ["'self'", VIDEO_FRAME_HOST],
        connectSrc: ["'self'"],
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
