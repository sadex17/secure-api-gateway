import { describe, expect, it, vi } from 'vitest';
import { closeRedis, connectRedis, createRedisBackend } from '../../src/ratelimit/redis.js';

/** Minimal stand-in: only the surface the adapter touches. */
function fakeClient(overrides: Record<string, unknown> = {}) {
  return {
    eval: vi.fn(async () => [1, 1000]),
    connect: vi.fn(async () => undefined),
    ping: vi.fn(async () => 'PONG'),
    quit: vi.fn(async () => 'OK'),
    disconnect: vi.fn(() => undefined),
    ...overrides,
  };
}

describe('createRedisBackend (ioredis adapter)', () => {
  it('translates eval results to count/ttl', async () => {
    const client = fakeClient({ eval: vi.fn(async () => [3, 1200]) });
    const backend = createRedisBackend(client as never);
    await expect(backend.incrWithTtl('rl:v1:k:1', 60_000)).resolves.toEqual({ count: 3, ttlMs: 1200 });
    expect(client.eval).toHaveBeenCalledWith(
      expect.stringContaining('INCR'),
      1,
      'rl:v1:k:1',
      '60000',
    );
  });

  it.each([
    ['null', null],
    ['wrong length', [1]],
    ['wrong types', ['a', 'b']],
  ])('rejects unexpected Redis replies (%s) instead of misreading quota', async (_label, reply) => {
    const client = fakeClient({ eval: vi.fn(async () => reply) });
    const backend = createRedisBackend(client as never);
    await expect(backend.incrWithTtl('k', 1000)).rejects.toThrow(/Unexpected Redis response/);
  });

  it('lets backend errors propagate to the limiter policy (never swallows)', async () => {
    const client = fakeClient({ eval: vi.fn(async () => { throw new Error('boom'); }) });
    const backend = createRedisBackend(client as never);
    await expect(backend.incrWithTtl('k', 1000)).rejects.toThrow('boom');
  });
});

describe('connectRedis (startup probe)', () => {
  const logger = { info: vi.fn(), warn: vi.fn() };

  it('returns true on PONG', async () => {
    await expect(connectRedis(fakeClient() as never, logger, 500)).resolves.toBe(true);
  });

  it('returns false (never throws) when connect fails', async () => {
    const client = fakeClient({ connect: vi.fn(async () => { throw new Error('refused'); }) });
    await expect(connectRedis(client as never, logger, 500)).resolves.toBe(false);
    expect(logger.warn).toHaveBeenCalled();
  });

  it('returns false when the probe exceeds its own timeout', async () => {
    const hanging = {
      connect: () => new Promise<void>(() => {}),
      ping: () => new Promise<string>(() => {}),
    };
    await expect(connectRedis(hanging as never, logger, 50)).resolves.toBe(false);
  });
});

describe('closeRedis (shutdown)', () => {
  it('quits cleanly', async () => {
    const client = fakeClient();
    await closeRedis(client as never, 500);
    expect(client.quit).toHaveBeenCalledTimes(1);
  });

  it('never hangs shutdown: rejecting quit is absorbed', async () => {
    const client = fakeClient({ quit: vi.fn(async () => { throw new Error('gone'); }) });
    await closeRedis(client as never, 500);
  });

  it('never hangs shutdown: hanging quit is bounded by timeout', async () => {
    const client = fakeClient({ quit: () => new Promise<string>(() => {}) });
    const started = Date.now();
    await closeRedis(client as never, 50);
    expect(Date.now() - started).toBeLessThan(5000);
  });
});
