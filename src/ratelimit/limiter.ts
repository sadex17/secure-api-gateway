import type { Logger } from '../utils/logger.js';
import { GatewayError } from '../middleware/error-handler.js';

export type RateLimitKeyBy = 'ip' | 'principal' | 'route';

export interface RateLimitPolicy {
  /** Window size in ms. */
  readonly windowMs: number;
  /** Max requests per window per key. */
  readonly max: number;
  /** Quota dimension. `principal` falls back to IP when anonymous. */
  readonly keyBy: RateLimitKeyBy;
}

export type RateLimitOnError = 'fail-open' | 'fail-closed';

/**
 * Minimal storage seam. The production backend is one Lua script on Redis
 * (see redis.ts); tests inject an in-memory fake. Window-rollover and
 * Redis-down behavior are verified deterministically through this seam —
 * no live Redis, no sleeping through real windows in unit tests.
 */
export interface CounterBackend {
  /**
   * Atomically increment `key`, applying `windowMs` as TTL when the key is
   * new. Returns the post-increment count and remaining TTL in ms.
   */
  incrWithTtl(key: string, windowMs: number): Promise<{ count: number; ttlMs: number }>;
}

export type RateLimitDecision =
  | { readonly allowed: true; readonly degraded: false; readonly limit: number; readonly remaining: number; readonly resetMs: number }
  | { readonly allowed: false; readonly degraded: false; readonly limit: number; readonly remaining: 0; readonly resetMs: number; readonly retryAfterSeconds: number }
  | { readonly allowed: true; readonly degraded: true };

/** Namespace + version so key formats can evolve without collisions. */
const KEY_PREFIX = 'rl:v1';

/** Dimensions become key segments — sanitize to keep keys unambiguous. */
export function sanitizeDimension(value: string): string {
  return value.replace(/[^A-Za-z0-9_.-]/g, '_').slice(0, 200) || 'unknown';
}

export interface LimiterOptions {
  readonly onError: RateLimitOnError;
  readonly now?: () => number;
  readonly logger?: Pick<Logger, 'error'>;
}

/**
 * Fixed-window counter. One window = `floor(now / windowMs)`; the count
 * resets when the window id rolls over. Accepted tradeoff: a client can
 * burst 2×max across a boundary (documented; sliding window is follow-up
 * work if abuse patterns demand it — see ADR 0006).
 */
export class FixedWindowLimiter {
  private readonly backend: CounterBackend;
  private readonly onError: RateLimitOnError;
  private readonly now: () => number;
  private readonly logger?: Pick<Logger, 'error'>;

  constructor(backend: CounterBackend, options: LimiterOptions) {
    this.backend = backend;
    this.onError = options.onError;
    this.now = options.now ?? Date.now;
    this.logger = options.logger;
  }

  buildKey(routePrefix: string, dimension: string, windowMs: number): string {
    const windowId = Math.floor(this.now() / windowMs);
    return `${KEY_PREFIX}:${routePrefix}:${dimension}:${String(windowId)}`;
  }

  async check(
    routePrefix: string,
    dimensionValue: string,
    policy: RateLimitPolicy,
  ): Promise<RateLimitDecision> {
    const dimension = `${policy.keyBy}:${sanitizeDimension(dimensionValue)}`;
    const key = this.buildKey(routePrefix, dimension, policy.windowMs);
    let count: number;
    let ttlMs: number;
    try {
      ({ count, ttlMs } = await this.backend.incrWithTtl(key, policy.windowMs));
    } catch (err) {
      // The limiter itself is broken — never confuse this with "the client
      // is over quota". Fail-open keeps serving (loudly logged); fail-closed
      // refuses with 503, NOT 429, so dashboards don't blame the client.
      this.logger?.error(
        { routePrefix, reason: err instanceof Error ? err.message : String(err) },
        'Rate-limit backend failed',
      );
      if (this.onError === 'fail-closed') {
        throw new GatewayError(503, 'LIMITER_UNAVAILABLE', 'Service Unavailable');
      }
      return { allowed: true, degraded: true };
    }
    if (count > policy.max) {
      return {
        allowed: false,
        degraded: false,
        limit: policy.max,
        remaining: 0,
        resetMs: Math.max(ttlMs, 0),
        retryAfterSeconds: Math.max(Math.ceil(ttlMs / 1000), 1),
      };
    }
    return {
      allowed: true,
      degraded: false,
      limit: policy.max,
      remaining: policy.max - count,
      resetMs: Math.max(ttlMs, 0),
    };
  }
}
