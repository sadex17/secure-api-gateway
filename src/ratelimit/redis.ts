import { Redis } from 'ioredis';
import type { CounterBackend } from './limiter.js';
import type { Logger } from '../utils/logger.js';

/**
 * Fixed-window counter as ONE Lua script: INCR + PTTL + conditional PEXPIRE
 * execute atomically, so concurrent gateway replicas share exact counts —
 * no separate-EXPIRE race, no extra round trip. Anchored at first request
 * in the window (not wall-clock aligned); rollover verified through the
 * CounterBackend seam in tests.
 */
const FIXED_WINDOW_SCRIPT = `
local count = redis.call('INCR', KEYS[1])
local ttl = redis.call('PTTL', KEYS[1])
if ttl == -1 then
  redis.call('PEXPIRE', KEYS[1], ARGV[1])
  ttl = tonumber(ARGV[1])
end
return {count, ttl}
`;

/**
 * Client factory. Fail-fast command behavior is the whole point of these
 * options: `enableOfflineQueue: false` rejects immediately when disconnected
 * (no unbounded buffering), `commandTimeout` bounds slow Redis, and
 * `maxRetriesPerRequest: 1` avoids retry storms. Background reconnects keep
 * happening (default retryStrategy) — commands just never wait for them.
 */
export function createRedisClient(url: string): Redis {
  return new Redis(url, {
    lazyConnect: true,
    enableOfflineQueue: false,
    commandTimeout: 1000,
    maxRetriesPerRequest: 1,
    connectTimeout: 3000,
  });
}

/**
 * Best-effort startup probe. Returns true when Redis answers, false
 * otherwise — NEVER throws. Both failure policies boot (the policy governs
 * per-request behavior, not deployability); a false here just means the
 * first requests will exercise the degraded path, loudly logged.
 */
export async function connectRedis(
  client: Redis,
  logger: Pick<Logger, 'warn' | 'info'>,
  timeoutMs = 5000,
): Promise<boolean> {
  const outcome = await Promise.race([
    client
      .connect()
      .then(() => client.ping())
      .then(() => true as const)
      .catch(() => false as const),
    new Promise<false>((resolve) => {
      setTimeout(() => resolve(false), timeoutMs);
    }),
  ]);
  if (outcome) {
    logger.info('Redis connected: rate limiting fully enforced');
  } else {
    logger.warn('Redis unreachable at startup: rate limiting will follow RATELIMIT_ON_ERROR');
  }
  return outcome;
}

/** Thin adapter: ioredis command surface → CounterBackend seam. */
export function createRedisBackend(client: Redis): CounterBackend {
  return {
    async incrWithTtl(key: string, windowMs: number): Promise<{ count: number; ttlMs: number }> {
      const result = (await client.eval(FIXED_WINDOW_SCRIPT, 1, key, String(windowMs))) as
        | [number, number]
        | null;
      if (result === null || result.length !== 2) {
        throw new Error('Unexpected Redis response for rate-limit script');
      }
      const [count, ttlMs] = result;
      if (typeof count !== 'number' || typeof ttlMs !== 'number') {
        throw new Error('Unexpected Redis response types for rate-limit script');
      }
      return { count, ttlMs };
    },
  };
}

/** Best-effort close for graceful shutdown: quit, bounded, never throws. */
export async function closeRedis(client: Redis, timeoutMs = 2000): Promise<void> {
  try {
    await Promise.race([
      client.quit().catch(() => undefined),
      new Promise((resolve) => {
        setTimeout(resolve, timeoutMs);
      }),
    ]);
  } catch {
    // Best effort: shutdown must not hang on a dead Redis.
  }
}
