import dns from 'dns';
import net from 'net';
import http from 'http';
import https from 'https';
import type { IncomingHttpHeaders, IncomingMessage } from 'http';

/**
 * F2-T6 — the URL safety guard.
 *
 * The server fetches whatever URL a user hands it. Without a check, a
 * user can name `http://127.0.0.1:5432/` and the server will make the
 * request from inside the network — reaching the database, a metadata
 * service, or an internal admin page that trusts the request because
 * it came from inside.
 *
 * The guard works on the **resolved address**, not on the hostname.
 * A hostname that looks public can resolve to a private address, and
 * a public hostname can be pointed at a private address between the
 * check and the fetch. So the host is resolved, every returned
 * address is checked, and the connection is then **pinned** to an
 * address that was checked — the socket goes to the address the guard
 * vouched for, so the gap between the check and the connection cannot
 * be used to slip past it.
 *
 * **Redirects are followed manually.** A permitted first hop can
 * redirect to a refused one, and the fetch library would follow it
 * without ever asking. Each hop is therefore checked the same way.
 *
 * **The body is capped while it streams.** The ingestion path reads a
 * fetched document into memory as a string; without a cap, one large
 * response occupies the process.
 */

/**
 * The address ranges that are refused.
 *
 *   - loopback      — 127.0.0.0/8 and ::1
 *   - link-local    — 169.254.0.0/16 and fe80::/10
 *   - private       — 10.0.0.0/8, 172.16.0.0/12, 192.168.0.0/16 and fc00::/7
 *   - unique-local  — the same IPv6 range, named separately for clarity
 *   - the metadata address — 169.254.169.254, which is inside the
 *     link-local range and is called out because it is the one an
 *     attacker actually wants
 */

/** The cloud instance metadata address. */
export const METADATA_ADDRESS = '169.254.169.254';

/**
 * Whether an IPv4 address is in a refused range.
 */
export function isRefusedIPv4(address: string): boolean {
  const parts = address.split('.');
  if (parts.length !== 4) return false;
  const octets = parts.map((p) => Number(p));
  if (octets.some((o) => !Number.isInteger(o) || o < 0 || o > 255)) return false;
  const [a, b] = octets;

  // 0.0.0.0/8 — "this network"
  if (a === 0) return true;
  // 127.0.0.0/8 — loopback
  if (a === 127) return true;
  // 10.0.0.0/8 — private
  if (a === 10) return true;
  // 172.16.0.0/12 — private
  if (a === 172 && b >= 16 && b <= 31) return true;
  // 192.168.0.0/16 — private
  if (a === 192 && b === 168) return true;
  // 169.254.0.0/16 — link-local. The cloud metadata address
  // (169.254.169.254) lives here, and it is the one address an
  // attacker actually wants: it hands out the instance's credentials.
  if (a === 169 && b === 254) return true;
  // 192.0.0.0/24, 192.0.2.0/24 — protocol assignments and the
  // documentation range
  if (a === 192 && b === 0 && (octets[2] === 0 || octets[2] === 2)) return true;
  // 198.18.0.0/15 — benchmarking
  if (a === 198 && (b === 18 || b === 19)) return true;
  // 198.51.100.0/24, 203.0.113.0/24 — documentation
  if (a === 198 && b === 51 && octets[2] === 100) return true;
  if (a === 203 && b === 0 && octets[2] === 113) return true;
  // 224.0.0.0/4 — multicast
  if (a >= 224 && a <= 239) return true;
  // 240.0.0.0/4 — reserved
  if (a >= 240) return true;
  return false;
}

/**
 * Whether an IPv6 address is in a refused range.
 */
export function isRefusedIPv6(address: string): boolean {
  const addr = address.toLowerCase().split('%')[0];
  if (addr === '::1' || addr === '::') return true;
  // fe80::/10 — link-local
  if (/^fe[89ab]/.test(addr)) return true;
  // fc00::/7 — unique-local
  if (/^f[cd]/.test(addr)) return true;
  // ff00::/8 — multicast
  if (addr.startsWith('ff')) return true;
  // ::ffff:0:0/96 — the IPv4-mapped form; check the embedded address.
  const mapped = addr.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);
  if (mapped) return isRefusedIPv4(mapped[1]);
  return false;
}

/**
 * Whether an address is in a refused range.
 *
 * An address that is neither IPv4 nor IPv6 in a recognised shape is
 * refused too — an address the guard cannot classify is an address it
 * cannot vouch for.
 */
export function isRefusedAddress(address: string): boolean {
  if (!address) return true;
  const family = net.isIP(address);
  if (family === 4) return isRefusedIPv4(address);
  if (family === 6) return isRefusedIPv6(address);
  return true;
}

/**
 * The reason an address is refused, for the error message.
 */
export function refusalReason(address: string): string {
  if (address === METADATA_ADDRESS) return 'cloud metadata address';
  const family = net.isIP(address);
  if (family === 4) {
    const a = Number(address.split('.')[0]);
    if (a === 127) return 'loopback address';
    if (a === 10 || (a === 172 && Number(address.split('.')[1]) >= 16)) {
      return 'private network address';
    }
    if (a === 192 && address.startsWith('192.168.')) {
      return 'private network address';
    }
    if (a === 169 && address.startsWith('169.254.')) {
      return 'link-local address';
    }
  }
  return 'non-public address';
}

/**
 * The error thrown when a URL names a refused address.
 *
 * It carries the address so the caller can log it, but the route
 * answers the client with a message that does not disclose whether the
 * host resolved at all.
 */
export class UnsafeUrlError extends Error {
  readonly address: string;
  readonly reason: string;

  constructor(url: string, address: string, reason: string) {
    super(`refusing to fetch ${url}: it resolves to a ${reason} (${address})`);
    this.name = 'UnsafeUrlError';
    this.address = address;
    this.reason = reason;
  }
}

/**
 * Resolves a hostname to its addresses.
 *
 * Every returned address is checked — a host with one public address
 * and one private address is refused, because the resolver may pick
 * either.
 */
export async function resolveAndAssertPublic(url: string): Promise<string[]> {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new UnsafeUrlError(url, 'unparseable', 'unparseable URL');
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new UnsafeUrlError(url, 'non-http', 'unsupported protocol');
  }

  const host = parsed.hostname;
  if (!host) {
    throw new UnsafeUrlError(url, 'empty', 'no host');
  }

  // A host that is already an address is checked directly — no
  // resolution needed.
  if (net.isIP(host)) {
    if (isRefusedAddress(host)) {
      throw new UnsafeUrlError(url, host, refusalReason(host));
    }
    return [host];
  }

  let addresses: string[];
  try {
    const resolved = await dns.promises.lookup(host, { all: true });
    addresses = resolved.map((r) => r.address);
  } catch (err) {
    throw new UnsafeUrlError(
      url,
      'unresolved',
      `host could not be resolved: ${err instanceof Error ? err.message : String(err)}`
    );
  }

  if (addresses.length === 0) {
    throw new UnsafeUrlError(url, 'unresolved', 'host could not be resolved');
  }

  for (const address of addresses) {
    if (isRefusedAddress(address)) {
      throw new UnsafeUrlError(url, address, refusalReason(address));
    }
  }
  return addresses;
}

/**
 * The limits applied to a fetch.
 */
export interface FetchLimits {
  /** How many redirects to follow before giving up. */
  maxRedirects: number;
  /** The largest body to accept, in bytes. */
  maxBytes: number;
  /** The per-request timeout, in milliseconds. */
  timeoutMs: number;
}

export const DEFAULT_LIMITS: FetchLimits = {
  maxRedirects: 5,
  maxBytes: 10 * 1024 * 1024,
  timeoutMs: 15_000,
};

/**
 * The result of a guarded fetch.
 */
export interface GuardedResponse {
  /** The final URL, after any redirects. */
  url: string;
  /** The status code. */
  status: number;
  /** The body, read up to the cap. */
  body: string;
  /** The content type the server declared. */
  contentType: string;
}

/**
 * The error thrown when a body exceeds the cap.
 */
export class BodyTooLargeError extends Error {
  constructor(url: string, limit: number) {
    super(`the response from ${url} exceeds the ${limit} byte limit`);
    this.name = 'BodyTooLargeError';
  }
}

/**
 * The outcome of one HTTP exchange with a pinned address.
 */
interface PinnedResponse {
  status: number;
  headers: IncomingHttpHeaders;
  /** The response stream. The caller must consume or destroy it. */
  stream: IncomingMessage;
}

/**
 * The socket destination for a pinned address.
 *
 * In production this is the identity: the socket goes to the address
 * the guard checked, and nothing else. It is a function rather than a
 * constant so that the test suite can point a public address at a
 * local server — a public address that is genuinely reachable cannot be
 * arranged portably, and the suite must not depend on the network.
 *
 * The seam is deliberately narrow: it maps an address to an address.
 * It cannot make a refused address acceptable, because the refusal
 * happens before the address is ever handed here.
 */
export type AddressConnector = (address: string) => string;

/** The production connector: the socket goes exactly where the guard said. */
const identityConnector: AddressConnector = (address) => address;

/** The active connector. Swapped by the test suite; the identity otherwise. */
let connector: AddressConnector = identityConnector;

/**
 * Replaces the address connector, returning a function that restores it.
 *
 * Used by the test suite. The guard's decisions — which addresses are
 * refused — are unaffected by this seam; only where the socket is
 * opened is affected.
 */
export function setAddressConnector(next: AddressConnector | null): () => void {
  const previous = connector;
  connector = next ?? identityConnector;
  return () => {
    connector = previous;
  };
}

/**
 * Performs one HTTP request to a URL, connecting to `address` and
 * presenting `hostname` as the name.
 *
 * The separation matters. The socket goes to the address the guard
 * checked; the `Host` header and the TLS server name carry the
 * original hostname, so the certificate is validated against the name
 * the user asked for and virtual hosting still works. A name that
 * resolves to a private address cannot be swapped for one after the
 * check, because the resolver is never consulted again — the address
 * is used directly.
 */
function requestPinned(
  url: URL,
  address: string,
  timeoutMs: number
): Promise<PinnedResponse> {
  const isHttps = url.protocol === 'https:';
  const client = isHttps ? https : http;
  const port = url.port
    ? Number(url.port)
    : isHttps
      ? 443
      : 80;
  const destination = connector(address);

  return new Promise<PinnedResponse>((resolve, reject) => {
    const req = client.request(
      {
        protocol: url.protocol,
        hostname: url.hostname,
        port,
        path: `${url.pathname}${url.search}`,
        method: 'GET',
        headers: {
          'User-Agent': 'Mozilla/5.0 (compatible; TrustCal/1.0)',
          Accept: '*/*',
          // The address the guard vouched for. The socket goes here.
          Host: url.host,
        },
        // Pin the connection: the socket is opened to the address that
        // was checked, and the resolver is never consulted.
        //
        // Node asks for every address of the host at once
        // (`options.all`), and expects an array back; it also accepts
        // the single-address form. Both are answered with the one
        // address the guard vouched for.
        lookup: (
          _hostname: string,
          options: unknown,
          callback: (
            err: NodeJS.ErrnoException | null,
            address: string | Array<{ address: string; family: number }>,
            family?: number
          ) => void
        ) => {
          const family = net.isIP(destination);
          if (options && typeof options === 'object' && (options as { all?: boolean }).all) {
            callback(null, [{ address: destination, family }]);
            return;
          }
          callback(null, destination, family);
        },
        // Certificate validation against the original hostname.
        servername: isHttps ? url.hostname : undefined,
      },
      (res) => {
        resolve({
          status: res.statusCode ?? 0,
          headers: res.headers,
          stream: res,
        });
      }
    );

    req.setTimeout(timeoutMs, () => {
      req.destroy(new Error(`the request to ${url.host} timed out`));
    });
    req.on('error', reject);
    req.end();
  });
}

/**
 * Reads a response stream, stopping as soon as it passes the cap.
 *
 * The body is read from the stream rather than buffered, so a large
 * response is abandoned rather than held in memory.
 */
export async function readCapped(
  stream: IncomingMessage,
  url: string,
  maxBytes: number
): Promise<string> {
  const chunks: Buffer[] = [];
  let total = 0;

  return await new Promise<string>((resolve, reject) => {
    const onData = (chunk: Buffer | string) => {
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      total += buf.byteLength;
      if (total > maxBytes) {
        // Stop reading. The rest of the response is abandoned; it is
        // never held in memory.
        cleanup();
        stream.destroy();
        reject(new BodyTooLargeError(url, maxBytes));
        return;
      }
      chunks.push(buf);
    };
    const onEnd = () => {
      cleanup();
      resolve(Buffer.concat(chunks).toString('utf8'));
    };
    const onError = (err: Error) => {
      cleanup();
      reject(err);
    };
    const cleanup = () => {
      stream.removeListener('data', onData);
      stream.removeListener('end', onEnd);
      stream.removeListener('error', onError);
    };

    stream.on('data', onData);
    stream.on('end', onEnd);
    stream.on('error', onError);
  });
}

/**
 * Fetches a URL, refusing any address in a refused range and capping
 * the body.
 *
 * Redirects are followed manually so that every hop is checked. The
 * body is read from the stream in chunks and the read stops as soon as
 * the cap is passed — the whole body is never buffered.
 */
export async function fetchPublic(
  url: string,
  limits: FetchLimits = DEFAULT_LIMITS
): Promise<GuardedResponse> {
  let current = url;

  for (let hop = 0; hop <= limits.maxRedirects; hop++) {
    // Check every hop. A permitted first hop can redirect to a
    // refused one.
    const addresses = await resolveAndAssertPublic(current);
    const target = new URL(current);

    // The connection is pinned to an address that was checked. Every
    // address was checked, so any of them is safe to use.
    const res = await requestPinned(target, addresses[0], limits.timeoutMs);

    // A redirect: read the location, resolve it against the current
    // URL, and check the next hop.
    if (res.status >= 300 && res.status < 400) {
      const location = res.headers.location;
      res.stream.destroy();
      if (!location) {
        throw new UnsafeUrlError(current, 'redirect', 'redirect with no location');
      }
      current = new URL(
        Array.isArray(location) ? location[0] : location,
        current
      ).toString();
      continue;
    }

    if (res.status < 200 || res.status >= 300) {
      res.stream.destroy();
      throw new Error(`the server answered ${res.status}`);
    }

    const body = await readCapped(res.stream, current, limits.maxBytes);
    return {
      url: current,
      status: res.status,
      body,
      contentType: String(res.headers['content-type'] ?? ''),
    };
  }

  throw new UnsafeUrlError(url, 'redirect', 'too many redirects');
}
