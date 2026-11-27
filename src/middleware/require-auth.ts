import type { NextFunction, Request, RequestHandler, Response } from 'express';
import type { JwtVerifier } from '../auth/jwt.js';
import { GatewayError } from './error-handler.js';

/** Per-route policy. `none` (default) keeps the route public; `jwt` requires
 * a verified token, optionally with ALL listed scopes (→ 403 otherwise). */
export type RouteAuth =
  | { readonly scheme: 'none' }
  | { readonly scheme: 'jwt'; readonly scopes: readonly string[] };

/**
 * Build the auth middleware for one route. Runs BEFORE the proxy, so denied
 * requests never touch an upstream (verified by tests with a hit counter).
 * Throws at WIRING time if a jwt route has no verifier — a protected route
 * must never silently degrade to public.
 */
export function requireAuth(
  auth: RouteAuth,
  verifier: JwtVerifier | null,
  routePrefix: string,
): RequestHandler {
  if (auth.scheme === 'none') {
    return (_req: Request, _res: Response, next: NextFunction): void => next();
  }
  if (verifier === null) {
    throw new Error(
      `Route ${routePrefix} requires JWT authentication but no JWT key source is configured ` +
        `(set JWT_JWKS_URI or JWT_PUBLIC_KEY)`,
    );
  }
  return async (req: Request, _res: Response, next: NextFunction): Promise<void> => {
    try {
      const header = req.get('Authorization');
      const match = header !== undefined ? /^Bearer (.+)$/i.exec(header.trim()) : null;
      if (match?.[1] === undefined || match[1].trim() === '') {
        throw new GatewayError(401, 'MISSING_CREDENTIALS', 'Unauthenticated');
      }
      const principal = await verifier.verify(match[1].trim());
      const missing = auth.scopes.filter((scope) => !principal.scopes.includes(scope));
      if (missing.length > 0) {
        throw new GatewayError(403, 'FORBIDDEN', 'Forbidden');
      }
      req.principal = principal;
      next();
    } catch (err) {
      next(err);
    }
  };
}
