import { createPublicKey } from 'node:crypto';
import { JwksClient } from 'jwks-rsa';
import jwt from 'jsonwebtoken';
import { GatewayError } from '../middleware/error-handler.js';
import type { Logger } from '../utils/logger.js';

/** Asymmetric algorithms only. Symmetric (HS*) is rejected by design: a
 * gateway holding a shared HMAC secret could mint tokens, not just verify
 * them. See ADR 0004. */
export const ALLOWED_JWT_ALGORITHMS = ['RS256', 'RS384', 'RS512', 'ES256', 'ES384', 'ES512'] as const;
export type JwtAlgorithm = (typeof ALLOWED_JWT_ALGORITHMS)[number];

/** Key sources: exactly how the gateway trusts signatures. JWKS (rotation
 * friendly) wins when configured; otherwise a single static public key. */
export interface JwtConfig {
  readonly issuer: string;
  readonly audience: string;
  readonly algorithms: readonly JwtAlgorithm[];
  /** Seconds of leeway for exp/nbf. Explicit and small — default 5. */
  readonly clockSkewSeconds: number;
  readonly jwksUri?: string;
  /** PEM public key. Env-provided newlines arrive escaped — unescaped at parse. */
  readonly publicKeyPem?: string;
}

/** Authenticated caller handed to downstream middleware (never the raw token). */
export interface Principal {
  readonly sub: string;
  readonly scopes: readonly string[];
  readonly issuer: string;
}

// Request-scoped principal, set by require-auth. Optional: public routes
// have no principal.
declare module 'express-serve-static-core' {
  interface Request {
    principal?: Principal;
  }
}

export interface JwtVerifier {
  verify(token: string): Promise<Principal>;
}

interface VerifyLogger {
  warn: (obj: Record<string, unknown>, msg: string) => void;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

/** OAuth `scope` string ("read write") + `scp` array — merged, deduped. */
function extractScopes(payload: Record<string, unknown>): string[] {
  const scopes = new Set<string>();
  if (typeof payload['scope'] === 'string') {
    for (const scope of payload['scope'].split(' ')) {
      if (scope !== '') {
        scopes.add(scope);
      }
    }
  }
  if (Array.isArray(payload['scp'])) {
    for (const scope of payload['scp']) {
      if (typeof scope === 'string' && scope !== '') {
        scopes.add(scope);
      }
    }
  }
  return [...scopes];
}

/** Fail fast on garbage PEM at config time, not on the first request. */
export function assertValidPublicKeyPem(pem: string): void {
  try {
    createPublicKey(pem);
  } catch {
    throw new Error('Invalid JWT_PUBLIC_KEY: not a parseable PEM public key');
  }
}

/**
 * Build a verifier from validated config. Call once at startup — the JWKS
 * client keeps its own cache/rate limiter. Verification is deny-by-default:
 * any failure (bad signature, wrong iss/aud, expired, nbf, unknown kid,
 * unlisted alg) becomes a 401 GatewayError with a GENERIC message. Details
 * (kid, reason — never the token) go to server logs.
 */
export function createJwtVerifier(config: JwtConfig, logger: VerifyLogger | Logger): JwtVerifier {
  const jwksClient =
    config.jwksUri !== undefined
      ? new JwksClient({
          jwksUri: config.jwksUri,
          cache: true, // never fetch per-request: latency + self-DoS
          cacheMaxEntries: 5,
          cacheMaxAge: 10 * 60 * 1000,
          rateLimit: true, // never hammer the IdP on kid misses
          jwksRequestsPerMinute: 10,
          timeout: 5000, // JWKS fetch budget; unrelated to upstream timeouts
        })
      : null;

  return {
    async verify(token: string): Promise<Principal> {
      // Header first: reject `alg: none` and unlisted algorithms BEFORE any
      // key lookup or crypto — cheap, and immune to algorithm confusion.
      let headerAlg: string;
      try {
        const decoded = jwt.decode(token, { complete: true });
        const alg = isRecord(decoded) && isRecord(decoded['header']) ? decoded['header']['alg'] : undefined;
        if (typeof alg !== 'string') {
          throw new Error('missing alg');
        }
        headerAlg = alg;
      } catch {
        logger.warn({}, 'JWT rejected: malformed token');
        throw new GatewayError(401, 'INVALID_TOKEN', 'Unauthenticated');
      }
      if (!config.algorithms.includes(headerAlg as JwtAlgorithm)) {
        logger.warn({ alg: headerAlg }, 'JWT rejected: algorithm not allow-listed');
        throw new GatewayError(401, 'INVALID_TOKEN', 'Unauthenticated');
      }

      // Resolve the verification key: JWKS by kid (kid REQUIRED — silent
      // fallback to a wrong key would be a vulnerability), else static key.
      let key: string;
      try {
        if (jwksClient !== null) {
          const decoded = jwt.decode(token, { complete: true });
          const header = isRecord(decoded) ? decoded['header'] : undefined;
          const kid = isRecord(header) ? header['kid'] : undefined;
          if (typeof kid !== 'string' || kid === '') {
            throw new Error('missing kid for JWKS verification');
          }
          key = (await jwksClient.getSigningKey(kid)).getPublicKey();
        } else if (config.publicKeyPem !== undefined) {
          key = config.publicKeyPem;
        } else {
          throw new Error('no key source configured');
        }
      } catch (err) {
        // Key resolution only throws plain Errors (bad kid, DNS, JWKS) —
        // verification errors are handled in the verify() try below.
        logger.warn({ reason: err instanceof Error ? err.message : String(err) }, 'JWT rejected: key resolution failed');
        throw new GatewayError(401, 'INVALID_TOKEN', 'Unauthenticated');
      }

      try {
        const payload = jwt.verify(token, key, {
          algorithms: [...config.algorithms],
          issuer: config.issuer,
          audience: config.audience,
          clockTolerance: config.clockSkewSeconds,
        });
        if (!isRecord(payload) || typeof payload['sub'] !== 'string' || payload['sub'] === '') {
          throw new Error('missing sub');
        }
        return {
          sub: payload['sub'],
          scopes: extractScopes(payload),
          issuer: config.issuer,
        };
      } catch (err) {
        if (err instanceof jwt.TokenExpiredError) {
          logger.warn({}, 'JWT rejected: token expired');
          throw new GatewayError(401, 'TOKEN_EXPIRED', 'Unauthenticated');
        }
        logger.warn(
          { reason: err instanceof Error ? err.name : String(err) },
          'JWT rejected: verification failed',
        );
        throw new GatewayError(401, 'INVALID_TOKEN', 'Unauthenticated');
      }
    },
  };
}
