import { describe, expect, it } from 'vitest';
import {
  FixedWindowLimiter,
  sanitizeDimension,
  type CounterBackend,
  type RateLimitPolicy,
} from '../../src/ratelimit/limiter.js';
import { GatewayError } from '../../src/middleware/error-handler.js';

/** Deterministic fake: same contract as the Lua script, controllable clock. */
class FakeBackend implements CounterBackend {
  readonly counts = new Map<string, number>();
  calls = 0;
  /** Set to true for a generic failure, or any value to reject with it verbatim. */
  fail: unknown = false;

  constructor(private readonly now: () => number) {}

  async incrWithTtl(key: string, windowMs: number): Promise<{ count: number; ttlMs: number }> {
    this.calls += 1;
    if (this.fail !== false) {
      throw this.fail === true ? new Error('redis down') : this.fail;
    }
    const count = (this.counts.get(key) ?? 0) + 1;
    this.counts.set(key, count);
    const windowId = Math.floor(this.now() / windowMs);
    return { count, ttlMs: (windowId + 1) * windowMs - this.now() };
  }
}

const POLICY: RateLimitPolicy = { windowMs: 60_000, max: 3, keyBy: 'ip' };

function setup(onError: 'fail-open' | 'fail-closed' = 'fail-open') {
  let now = 1_000_000;
  const logged: unknown[] = [];
  const backend = new FakeBackend(() => now);
  const limiter = new FixedWindowLimiter(backend, {
    onError,
    now: () => now,
    logger: { error: (obj: Record<string, unknown>) => logged.push(obj) },
  });
  return { backend, limiter, logged, advance: (ms: number) => (now += ms) };
}

describe('FixedWindowLimiter', () => {
  it('allows requests under quota with decreasing remaining', async () => {
    const { limiter } = setup();
    const first = await limiter.check('/api', '1.2.3.4', POLICY);
    const second = await limiter.check('/api', '1.2.3.4', POLICY);
    expect(first).toMatchObject({ allowed: true, degraded: false, limit: 3, remaining: 2 });
    expect(second).toMatchObject({ allowed: true, remaining: 1 });
    expect(first.allowed && !first.degraded ? first.resetMs : -1).toBeGreaterThan(0);
  });

  it('blocks the request over quota with retry guidance', async () => {
    const { limiter } = setup();
    for (let i = 0; i < 3; i++) {
      expect((await limiter.check('/api', '1.2.3.4', POLICY)).allowed).toBe(true);
    }
    const blocked = await limiter.check('/api', '1.2.3.4', POLICY);
    expect(blocked).toMatchObject({ allowed: false, limit: 3, remaining: 0 });
    if (!blocked.allowed) {
      expect(blocked.retryAfterSeconds).toBeGreaterThanOrEqual(1);
      expect(blocked.resetMs).toBeGreaterThan(0);
    }
  });

  it('rolls the window over: quota resets in the next window', async () => {
    const { limiter, advance } = setup();
    for (let i = 0; i < 3; i++) {
      await limiter.check('/api', '1.2.3.4', POLICY);
    }
    expect((await limiter.check('/api', '1.2.3.4', POLICY)).allowed).toBe(false);
    advance(60_001);
    const fresh = await limiter.check('/api', '1.2.3.4', POLICY);
    expect(fresh).toMatchObject({ allowed: true, remaining: 2 });
  });

  it('isolates quotas by route and dimension', async () => {
    const { limiter } = setup();
    const tiny: RateLimitPolicy = { windowMs: 60_000, max: 1, keyBy: 'ip' };
    expect((await limiter.check('/a', '1.1.1.1', tiny)).allowed).toBe(true);
    expect((await limiter.check('/a', '1.1.1.1', tiny)).allowed).toBe(false);
    expect((await limiter.check('/a', '2.2.2.2', tiny)).allowed).toBe(true); // other client
    expect((await limiter.check('/b', '1.1.1.1', tiny)).allowed).toBe(true); // other route
  });

  it('sanitizes dimensions so keys stay unambiguous', () => {
    expect(sanitizeDimension('::1')).toBe('__1');
    expect(sanitizeDimension('apikey:svc-a')).toBe('apikey_svc-a');
    expect(sanitizeDimension('')).toBe('unknown');
    const { limiter } = setup();
    expect(limiter.buildKey('/api', 'ip', 60_000)).toContain('/api:ip:');
  });

  it('fail-open without a logger never crashes (degraded, silent)', async () => {
    const backend = new FakeBackend(() => 1_000_000);
    backend.fail = true;
    const limiter = new FixedWindowLimiter(backend, { onError: 'fail-open' });
    expect(await limiter.check('/api', '1.2.3.4', POLICY)).toEqual({ allowed: true, degraded: true });
  });

  it('handles non-Error backend failures without leaking internals', async () => {
    const backend = new FakeBackend(() => 1_000_000);
    backend.fail = 'string chaos';
    const logged: unknown[] = [];
    const limiter = new FixedWindowLimiter(backend, {
      onError: 'fail-open',
      logger: { error: (obj: Record<string, unknown>) => logged.push(obj) },
    });
    expect(await limiter.check('/api', '1.2.3.4', POLICY)).toEqual({ allowed: true, degraded: true });
    expect(String(JSON.stringify(logged[0]))).toContain('string chaos');
  });

  it('fail-open: serves degraded (no quota) and logs loudly when Redis fails', async () => {
    const { backend, limiter, logged } = setup('fail-open');
    backend.fail = true;
    const decision = await limiter.check('/api', '1.2.3.4', POLICY);
    expect(decision).toEqual({ allowed: true, degraded: true });
    expect(logged).toHaveLength(1);
  });

  it('fail-closed: refuses with 503 (not 429) when Redis fails', async () => {
    const { backend, limiter } = setup('fail-closed');
    backend.fail = true;
    try {
      await limiter.check('/api', '1.2.3.4', POLICY);
      expect.unreachable('should have thrown');
    } catch (err) {
      expect(err).toBeInstanceOf(GatewayError);
      const gateway = err as GatewayError;
      expect(gateway.status).toBe(503);
      expect(gateway.code).toBe('LIMITER_UNAVAILABLE');
    }
  });
});
