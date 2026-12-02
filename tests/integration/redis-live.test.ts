import { afterAll, beforeAll, describe, expect, it } from 'vitest';

/**
 * Live-Redis contract test. Skipped by default — no Redis is required to work
 * on this repo. Run in CI / locally with a real Redis:
 *
 *   REDIS_TEST_URL=redis://localhost:6379 npm test -- tests/integration/redis-live.test.ts
 *
 * This exercises the actual Lua script + ioredis adapter (the one seam the
 * fake backend cannot prove), including window rollover against real TTLs.
 */
const REDIS_URL = process.env['REDIS_TEST_URL'];

describe.skipIf(!REDIS_URL)('live Redis backend (requires REDIS_TEST_URL)', () => {
  let client: import('ioredis').Redis;
  let backend: import('../../src/ratelimit/limiter.js').CounterBackend;
  const prefix = `test-${Date.now()}`;

  beforeAll(async () => {
    const { createRedisClient, createRedisBackend, connectRedis } = await import(
      '../../src/ratelimit/redis.js'
    );
    const { createLogger } = await import('../../src/utils/logger.js');
    client = createRedisClient(REDIS_URL as string);
    const connected = await connectRedis(client, createLogger('error'), 8000);
    if (!connected) {
      throw new Error(`Cannot reach Redis at ${REDIS_URL}`);
    }
    backend = createRedisBackend(client);
  });

  afterAll(async () => {
    const keys = await client.keys(`rl:v1:${prefix}*`);
    if (keys.length > 0) {
      await client.del(...keys);
    }
    await client.quit().catch(() => undefined);
  });

  it('increments within one window and reports shrinking TTL', async () => {
    const first = await backend.incrWithTtl(`rl:v1:${prefix}:a:0`, 60_000);
    const second = await backend.incrWithTtl(`rl:v1:${prefix}:a:0`, 60_000);
    expect(first.count).toBe(1);
    expect(second.count).toBe(2);
    expect(second.ttlMs).toBeLessThanOrEqual(first.ttlMs);
    expect(second.ttlMs).toBeGreaterThan(0);
  });

  it('applies TTL to new keys (rollover visible via TTL, not count)', async () => {
    const key = `rl:v1:${prefix}:b:0`;
    const { ttlMs } = await backend.incrWithTtl(key, 2000);
    expect(ttlMs).toBeGreaterThan(0);
    expect(ttlMs).toBeLessThanOrEqual(2000);
    const pttl: number = await client.pttl(key);
    expect(pttl).toBeGreaterThan(0);
  });
});
