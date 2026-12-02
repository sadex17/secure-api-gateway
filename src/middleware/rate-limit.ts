import type { NextFunction, Request, RequestHandler, Response } from 'express';
import { GatewayError } from './error-handler.js';
import { FixedWindowLimiter, type RateLimitPolicy } from '../ratelimit/limiter.js';

/**
 * Build the rate-limit middleware for one route. Runs AFTER auth (rejected
 * callers never consume quota) and BEFORE the proxy. Throws at WIRING time
 * when a limited route has no limiter — a limited route must never silently
 * run unlimited.
 *
 * Quota dimension: `principal` uses the verified caller id (`apikey:<id>` /
 * JWT `sub`) and falls back to IP for anonymous routes; `ip` uses the
 * Express `req.ip` (which honors the gateway's `trust proxy` setting —
 * misconfigured TRUST_PROXY weakens per-IP limits, same as IP allow-lists).
 */
export function requireRateLimit(
  policy: RateLimitPolicy | null,
  limiter: FixedWindowLimiter | null,
  routePrefix: string,
): RequestHandler {
  if (policy === null) {
    return (_req: Request, _res: Response, next: NextFunction): void => next();
  }
  if (limiter === null) {
    throw new Error(
      `Route ${routePrefix} requires rate limiting but no rate-limit backend is configured (set REDIS_URL)`,
    );
  }
  return async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const dimension =
        policy.keyBy === 'route'
          ? 'route'
          : policy.keyBy === 'principal' && req.principal !== undefined
            ? req.principal.sub
            : req.ip;
      const decision = await limiter.check(routePrefix, dimension ?? 'unknown', policy);
      if (decision.degraded) {
        // Fail-open: serve without quota headers (we have no honest values).
        next();
        return;
      }
      res.setHeader('RateLimit-Limit', String(decision.limit));
      res.setHeader('RateLimit-Remaining', String(decision.remaining));
      res.setHeader('RateLimit-Reset', String(Math.max(Math.ceil(decision.resetMs / 1000), 0)));
      if (!decision.allowed) {
        res.setHeader('Retry-After', String(decision.retryAfterSeconds));
        throw new GatewayError(429, 'RATE_LIMITED', 'Too Many Requests');
      }
      next();
    } catch (err) {
      next(err);
    }
  };
}
