import type { Request, Response } from 'express';
import { describe, expect, it, vi } from 'vitest';
import { GatewayError } from '../../src/middleware/error-handler.js';
import { requireRateLimit } from '../../src/middleware/rate-limit.js';
import type { FixedWindowLimiter, RateLimitPolicy } from '../../src/ratelimit/limiter.js';

const POLICY: RateLimitPolicy = { windowMs: 60_000, max: 5, keyBy: 'ip' };

function mockReq(overrides: { ip?: string; principal?: { sub: string; scopes: readonly string[]; issuer: string } } = {}) {
  return {
    ip: '9.9.9.9',
    principal: undefined,
    get: () => undefined,
    ...overrides,
  } as unknown as Request;
}

function mockRes() {
  const headers: Record<string, string> = {};
  return {
    headers,
    res: {
      setHeader: (name: string, value: string) => {
        headers[name] = value;
      },
    } as unknown as Response,
  };
}

function stubLimiter(decision: never) {
  return { check: vi.fn(async () => decision) } as unknown as FixedWindowLimiter;
}

describe('requireRateLimit dimensions', () => {
  it('keys by IP by default', async () => {
    const limiter = stubLimiter({ allowed: true, degraded: false, limit: 5, remaining: 4, resetMs: 900 } as never);
    const next = vi.fn();
    await requireRateLimit(POLICY, limiter, '/api')(mockReq({ ip: '1.2.3.4' }), mockRes().res, next);
    expect(limiter.check).toHaveBeenCalledWith('/api', '1.2.3.4', POLICY);
    expect(next).toHaveBeenCalledWith();
  });

  it('keys by verified principal id, falling back to IP when anonymous', async () => {
    const limiter = stubLimiter({ allowed: true, degraded: false, limit: 5, remaining: 4, resetMs: 900 } as never);
    const byPrincipal: RateLimitPolicy = { windowMs: 60_000, max: 5, keyBy: 'principal' };
    await requireRateLimit(byPrincipal, limiter, '/api')(
      mockReq({ principal: { sub: 'apikey:svc', scopes: [], issuer: 'api-key' } }),
      mockRes().res,
      vi.fn(),
    );
    expect(limiter.check).toHaveBeenCalledWith('/api', 'apikey:svc', byPrincipal);

    const anon = stubLimiter({ allowed: true, degraded: false, limit: 5, remaining: 4, resetMs: 900 } as never);
    await requireRateLimit(byPrincipal, anon, '/api')(mockReq({ ip: '5.6.7.8' }), mockRes().res, vi.fn());
    expect(anon.check).toHaveBeenCalledWith('/api', '5.6.7.8', byPrincipal);
  });

  it('uses a single route bucket for keyBy route', async () => {
    const limiter = stubLimiter({ allowed: true, degraded: false, limit: 5, remaining: 4, resetMs: 900 } as never);
    await requireRateLimit({ windowMs: 60_000, max: 5, keyBy: 'route' }, limiter, '/api')(
      mockReq({ ip: '1.1.1.1' }),
      mockRes().res,
      vi.fn(),
    );
    expect(limiter.check).toHaveBeenCalledWith('/api', 'route', expect.anything());
  });

  it('falls back to "unknown" when no IP is available (never crashes)', async () => {
    const limiter = stubLimiter({ allowed: true, degraded: false, limit: 5, remaining: 4, resetMs: 900 } as never);
    const { res } = mockRes();
    await requireRateLimit(POLICY, limiter, '/api')(mockReq({ ip: undefined }), res, vi.fn());
    expect(limiter.check).toHaveBeenCalledWith('/api', 'unknown', POLICY);
  });

  it('sets quota headers and forwards denials as 429 GatewayError', async () => {
    const limiter = stubLimiter({ allowed: false, degraded: false, limit: 2, remaining: 0, resetMs: 45000, retryAfterSeconds: 45 } as never);
    const { res, headers } = mockRes();
    const next = vi.fn();
    await requireRateLimit(POLICY, limiter, '/api')(mockReq(), res, next);
    expect(headers['RateLimit-Limit']).toBe('2');
    expect(headers['RateLimit-Remaining']).toBe('0');
    expect(headers['RateLimit-Reset']).toBe('45');
    expect(headers['Retry-After']).toBe('45');
    expect(next).toHaveBeenCalledTimes(1);
    const err = next.mock.calls[0]?.[0];
    expect(err).toBeInstanceOf(GatewayError);
    expect((err as GatewayError).status).toBe(429);
  });

  it('fail-open serves without quota headers (no dishonest values)', async () => {
    const limiter = stubLimiter({ allowed: true, degraded: true } as never);
    const { res, headers } = mockRes();
    const next = vi.fn();
    await requireRateLimit(POLICY, limiter, '/api')(mockReq(), res, next);
    expect(next).toHaveBeenCalledWith();
    expect(headers).toEqual({});
  });

  it('passes through when the route has no policy', async () => {
    const next = vi.fn();
    await requireRateLimit(null, null, '/api')(mockReq(), mockRes().res, next);
    expect(next).toHaveBeenCalledWith();
  });

  it('throws at wiring when a limited route has no limiter', () => {
    expect(() => requireRateLimit(POLICY, null, '/api')).toThrow(/no rate-limit backend/);
  });
});
