import type * as http from 'node:http';
import type * as net from 'node:net';
import type { NextFunction, Request, Response } from 'express';
import { createProxyMiddleware, fixRequestBody } from 'http-proxy-middleware';
import type { UpstreamRoute } from '../config/index.js';
import type { Logger } from '../utils/logger.js';

export interface ProxyErrorMapping {
  status: 502 | 504;
  code: 'BAD_GATEWAY' | 'GATEWAY_TIMEOUT';
}

/**
 * Map proxy failures to safe, consistent responses. Timeout signals
 * (explicit timeout codes or timeout wording) → 504; everything else from
 * the proxy layer (refused, DNS, reset, TLS) → 502. Never 500: a 500 claims
 * the *gateway* is broken, while 502/504 correctly blames the upstream hop.
 * Messages are generic — upstream internals stay in server logs.
 */
export function mapProxyError(err: { code?: unknown; message?: unknown }): ProxyErrorMapping {
  const code = typeof err.code === 'string' ? err.code : '';
  const message = typeof err.message === 'string' ? err.message : '';
  if (
    code === 'ETIMEDOUT' ||
    code === 'ESOCKETTIMEDOUT' ||
    /timed? ?out/i.test(code) ||
    /timed? ?out|timeout/i.test(message)
  ) {
    return { status: 504, code: 'GATEWAY_TIMEOUT' };
  }
  return { status: 502, code: 'BAD_GATEWAY' };
}

/**
 * Write the proxy failure response. Pure response-shaping (no I/O beyond
 * the given res), so every branch is unit-testable: fresh JSON error,
 * best-effort end on already-sent headers, destroy for non-HTTP sockets.
 * Messages stay generic — upstream internals live in server logs only.
 */
export function writeProxyErrorResponse(res: unknown, mapping: ProxyErrorMapping): void {
  const payload = JSON.stringify({
    error: {
      code: mapping.code,
      message: mapping.status === 504 ? 'Gateway Timeout' : 'Bad Gateway',
    },
  });
  if (typeof (res as Response).writeHead === 'function') {
    const serverRes = res as unknown as Response;
    if (!serverRes.headersSent) {
      serverRes.writeHead(mapping.status, { 'Content-Type': 'application/json' });
      serverRes.end(payload);
    } else {
      try {
        serverRes.end();
      } catch {
        // Best effort: the client already has a partial response.
      }
    }
  } else {
    // Non-HTTP (e.g. upgrade socket) failure: just tear it down.
    try {
      (res as net.Socket).destroy();
    } catch {
      // Best effort.
    }
  }
}

/**
 * Hop-by-hop headers govern a single transport leg and must never be
 * forwarded to the next hop. `upgrade` is stripped deliberately: WebSocket
 * proxying is future work, and half-upgraded sockets complicate shutdown.
 */
const HOP_BY_HOP_HEADERS = [
  'connection',
  'keep-alive',
  'proxy-authenticate',
  'proxy-authorization',
  'te',
  'trailer',
  'transfer-encoding',
  'upgrade',
];

export interface ProxyRequestState {
  timedOut: boolean;
  proxyReq?: http.ClientRequest;
}

/**
 * Builds the proxyReq handler: tracks the upstream request for the gateway
 * timeout, strips hop-by-hop headers, propagates the request id, then
 * re-serializes the parsed body LAST (write() flushes headers). Exported
 * for unit tests — the re-emit skip and header order are easy to regress.
 */
export function createProxyReqHandler(
  pending: WeakMap<object, ProxyRequestState>,
): (proxyReq: http.ClientRequest, req: http.IncomingMessage) => void {
  return (proxyReq, req) => {
    const state = pending.get(req);
    if (state !== undefined) {
      state.proxyReq = proxyReq;
    }
    // The proxy may re-emit proxyReq on late socket assignment, after
    // headers already went out — mutating then throws
    // ERR_HTTP_HEADERS_SENT. Headers are fixed at first send, so skip.
    if (proxyReq.headersSent) {
      return;
    }
    for (const header of HOP_BY_HOP_HEADERS) {
      proxyReq.removeHeader(header);
    }
    const requestId = (req as unknown as Request).id;
    if (typeof requestId === 'string' && requestId !== '') {
      proxyReq.setHeader('X-Request-Id', requestId);
    }
    // LAST: write() flushes headers, so no header mutation may follow.
    fixRequestBody(proxyReq, req);
  };
}

/**
 * Build the proxy middleware for one configured route. Target comes ONLY
 * from validated server config — nothing client-controlled influences it.
 *
 * Ordering note: mount with `app.use(route.prefix, middleware)`. Express
 * strips the mount prefix from `req.url` first, so `stripPrefix: true`
 * (default) needs no rewrite; `stripPrefix: false` re-prepends it.
 *
 * Body note: `express.json()` already consumed the request stream, so
 * `fixRequestBody` re-serializes the parsed body for the upstream —
 * without it, proxied POSTs would arrive empty.
 */
export function createUpstreamProxy(route: UpstreamRoute, logger: Logger) {
  /**
   * Per-request timeout state. The proxy surfaces OUR timeout and a genuine
   * upstream reset identically (ECONNRESET "socket hang up"), so the
   * gateway arms its own timer and flags the request: on fire it destroys
   * the upstream socket (surfacing as 'error'), and the error handler maps
   * flagged requests to 504. Keyed by req in a WeakMap so missed cleanups
   * can never leak. No proxyTimeout option is set — it would race this
   * timer and produce an indistinguishable error.
   */
  const pending = new WeakMap<object, ProxyRequestState>();

  const proxy = createProxyMiddleware({
    target: route.target,
    changeOrigin: true, // Host header = upstream host (correct gateway behavior)
    xfwd: true, // assert our own X-Forwarded-* toward OUR upstream
    secure: true, // verify upstream TLS certificates (secure default)
    // NOTE: no `timeout`/`proxyTimeout` options — see the per-request timer
    // in the wrapper below. (`timeout` would arm the *client-facing* socket
    // and destroy the client connection: no 504 possible. `proxyTimeout`
    // would race our timer with an indistinguishable error.)
    pathRewrite: route.stripPrefix
      ? undefined
      : (path: string): string => (path === '/' ? route.prefix : `${route.prefix}${path}`),
    // Quiet the library's own logger; proxy outcomes are logged below.
    logger: {
      info: (...args: unknown[]): void => logger.debug({ args }, 'proxy info'),
      warn: (...args: unknown[]): void => logger.warn({ args }, 'proxy warning'),
      error: (...args: unknown[]): void => logger.error({ args }, 'proxy error'),
    },
    on: {
      proxyReq: createProxyReqHandler(pending),
      error: (err, req, res) => {
        const state = pending.get(req);
        pending.delete(req);
        // Our own timer fired first: this error IS the timeout, whatever
        // its code. Otherwise fall back to code-based mapping.
        const mapping =
          state?.timedOut === true
            ? ({ status: 504, code: 'GATEWAY_TIMEOUT' } as const)
            : mapProxyError(err as { code?: unknown; message?: unknown });
        // Server-side detail for operators; the client gets the generic code.
        logger.error(
          {
            upstream: route.target,
            path: req.url,
            proxyCode: (err as { code?: unknown }).code,
            proxyMessage: (err as { message?: unknown }).message,
          },
          'Upstream request failed',
        );
        writeProxyErrorResponse(res, mapping);
      },
    },
  });

  // Wrapped so the gateway owns the middleware signature — and so each
  // request gets its own upstream timeout budget. Firing destroys only the
  // upstream socket; the resulting 'error' is mapped to 504 via the flag.
  // The timer is unref'd (never keeps the process alive) and cleared on
  // response finish/close.
  return (req: Request, res: Response, next: NextFunction): Promise<void> => {
    const state: ProxyRequestState = { timedOut: false, proxyReq: undefined };
    pending.set(req, state);
    const timer = setTimeout(() => {
      state.timedOut = true;
      state.proxyReq?.destroy();
    }, route.timeoutMs);
    if (typeof timer.unref === 'function') {
      timer.unref();
    }
    const clear = (): void => {
      clearTimeout(timer);
      pending.delete(req);
    };
    res.on('finish', clear);
    res.on('close', clear);
    return proxy(req, res, next);
  };
}
