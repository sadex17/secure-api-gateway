import type { NextFunction, Request, RequestHandler, Response } from 'express';

/**
 * Origin allow-list CORS. Rules:
 * - No `Origin` header → not a browser CORS request → passthrough, no headers.
 * - Origin not in the allow-list → passthrough with NO CORS headers. The
 *   browser then blocks the response; non-browser clients are unaffected.
 *   Never reflect arbitrary origins, never emit `*`.
 * - Listed origin → `Access-Control-Allow-Origin: <origin>` + `Vary: Origin`.
 * - Preflight (`OPTIONS` + listed origin) is answered HERE with 204 and
 *   never reaches auth/rate-limit/proxy: browsers deliberately omit
 *   credentials on preflights, so falling through would 401 every
 *   cross-origin call. Upstream hit counters in tests prove the short-circuit.
 * Credentials are not supported in this phase (no `Allow-Credentials`) —
 * token auth rides on headers the browser sends explicitly per request.
 */
export function cors(allowedOrigins: readonly string[]): RequestHandler {
  const allowed = new Set(allowedOrigins);
  return (req: Request, res: Response, next: NextFunction): void => {
    const origin = req.get('Origin');
    if (origin === undefined || !allowed.has(origin)) {
      next();
      return;
    }
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.append('Vary', 'Origin');
    if (req.method === 'OPTIONS') {
      res.setHeader('Access-Control-Allow-Methods', 'GET, HEAD, POST, PUT, PATCH, DELETE, OPTIONS');
      const requestedHeaders = req.get('Access-Control-Request-Headers');
      if (requestedHeaders !== undefined && requestedHeaders.trim() !== '') {
        // Reflected, not validated: the real request still passes full
        // auth/validation, so a permissive preflight grants nothing by itself.
        res.setHeader('Access-Control-Allow-Headers', requestedHeaders);
      }
      res.setHeader('Access-Control-Max-Age', '600');
      res.status(204).end();
      return;
    }
    next();
  };
}
