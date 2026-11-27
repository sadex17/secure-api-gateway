import type { NextFunction, Request, RequestHandler, Response } from 'express';
import type { ApiKeyStore } from '../auth/apikey.js';
import type { JwtVerifier } from '../auth/jwt.js';
import { GatewayError } from './error-handler.js';

/**
 * Per-route policy. `none` (default) keeps the route public; `jwt` and
 * `apikey` require that scheme, optionally with ALL listed scopes
 * (→ 403 otherwise). One scheme per route — deliberate: each route declares
 * exactly how it is protected, so there is no ambiguity about which
 * credential type was accepted. (Multi-scheme routes are future work.)
 */
export type RouteAuth =
  | { readonly scheme: 'none' }
  | { readonly scheme: 'jwt'; readonly scopes: readonly string[] }
  | { readonly scheme: 'apikey'; readonly scopes: readonly string[] };

export interface AuthDeps {
  readonly jwtVerifier: JwtVerifier | null;
  readonly apiKeyStore: ApiKeyStore | null;
}

/**
 * Build the auth middleware for one route. Runs BEFORE the proxy, so denied
 * requests never touch an upstream (verified by tests with a hit counter).
 * Throws at WIRING time when a protected route has no matching credential
 * source — a protected route must never silently degrade to public.
 */
export function requireAuth(
  auth: RouteAuth,
  deps: AuthDeps,
  routePrefix: string,
): RequestHandler {
  if (auth.scheme === 'none') {
    return (_req: Request, _res: Response, next: NextFunction): void => next();
  }
  if (auth.scheme === 'jwt' && deps.jwtVerifier === null) {
    throw new Error(
      `Route ${routePrefix} requires JWT authentication but no JWT key source is configured ` +
        `(set JWT_JWKS_URI or JWT_PUBLIC_KEY)`,
    );
  }
  if (auth.scheme === 'apikey' && deps.apiKeyStore === null) {
    throw new Error(
      `Route ${routePrefix} requires API-key authentication but no API keys are configured ` +
        `(set API_KEYS)`,
    );
  }
  return async (req: Request, _res: Response, next: NextFunction): Promise<void> => {
    try {
      if (auth.scheme === 'jwt') {
        await authenticateJwt(req, deps.jwtVerifier as JwtVerifier, auth.scopes);
      } else {
        authenticateApiKey(req, deps.apiKeyStore as ApiKeyStore, auth.scopes);
      }
      next();
    } catch (err) {
      next(err);
    }
  };
}

async function authenticateJwt(
  req: Request,
  verifier: JwtVerifier,
  requiredScopes: readonly string[],
): Promise<void> {
  const header = req.get('Authorization');
  const match = header !== undefined ? /^Bearer (.+)$/i.exec(header.trim()) : null;
  if (match?.[1] === undefined || match[1].trim() === '') {
    throw new GatewayError(401, 'MISSING_CREDENTIALS', 'Unauthenticated');
  }
  const principal = await verifier.verify(match[1].trim());
  denyMissingScopes(requiredScopes, principal.scopes);
  req.principal = principal;
}

/**
 * API keys arrive in `X-Api-Key` — a dedicated header, never `Authorization`,
 * so a key can never be mistaken for (or logged as) a bearer token and
 * vice versa. The raw key lives only in this function scope: it is hashed
 * for lookup, never stored, never logged.
 */
function authenticateApiKey(
  req: Request,
  store: ApiKeyStore,
  requiredScopes: readonly string[],
): void {
  const presented = req.get('X-Api-Key');
  if (presented === undefined || presented.trim() === '') {
    throw new GatewayError(401, 'MISSING_CREDENTIALS', 'Unauthenticated');
  }
  const result = store.verify(presented.trim());
  if (result.status === 'unknown') {
    throw new GatewayError(401, 'INVALID_KEY', 'Unauthenticated');
  }
  if (result.status === 'revoked') {
    // Same HTTP semantics as an invalid key (no oracle for attackers);
    // distinct code lets operators tell revocation from guessing.
    throw new GatewayError(401, 'KEY_REVOKED', 'Unauthenticated');
  }
  denyMissingScopes(requiredScopes, result.scopes);
  // Uniform principal shape: downstream code (logging, future rate limits)
  // treats JWT and API-key callers identically. `sub` carries the key id
  // with an explicit scheme prefix — never the key itself.
  req.principal = { sub: `apikey:${result.id}`, scopes: [...result.scopes], issuer: 'api-key' };
}

function denyMissingScopes(required: readonly string[], granted: readonly string[]): void {
  if (required.some((scope) => !granted.includes(scope))) {
    throw new GatewayError(403, 'FORBIDDEN', 'Forbidden');
  }
}
