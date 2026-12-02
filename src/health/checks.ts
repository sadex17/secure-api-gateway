import { connect } from 'node:net';
import type { Logger } from '../utils/logger.js';

/**
 * Readiness building blocks. Each check is a small async function that
 * resolves on success and rejects on failure — `/ready` maps outcomes to
 * `{name: 'pass'|'fail'}` and never exposes addresses, latencies, or errors
 * to callers (orchestrators don't need them; attackers must not get them).
 * Details go to server logs.
 */

/** How long any single dependency may take before it counts as down. */
export const CHECK_TIMEOUT_MS = 2000;

export interface DependencyCheck {
  readonly name: string;
  check(): Promise<void>;
}

export interface CheckResults {
  readonly results: Record<string, 'pass' | 'fail'>;
  readonly allPass: boolean;
}

function withTimeout(promise: Promise<unknown>, ms: number, what: string): Promise<unknown> {
  // The clear handle is captured unconditionally — no "timer may be
  // undefined" branch to cover. The timeout always fires or is cleared.
  let clear: () => void = () => undefined;
  const timeout = new Promise<never>((_resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`${what} timed out after ${ms}ms`)), ms);
    clear = () => clearTimeout(timer);
  });
  return Promise.race([promise, timeout]).finally(() => clear());
}

/**
 * Run all checks concurrently with per-check timeouts. Slow or throwing
 * checks become `fail` — a hung dependency must never hang `/ready`
 * (a hung readiness probe looks identical to a dead pod to orchestrators).
 */
export async function runChecks(
  checks: readonly DependencyCheck[],
  logger?: Pick<Logger, 'warn'>,
): Promise<CheckResults> {
  const results: Record<string, 'pass' | 'fail'> = {};
  await Promise.all(
    checks.map(async (check) => {
      try {
        await withTimeout(check.check(), CHECK_TIMEOUT_MS, `health check ${check.name}`);
        results[check.name] = 'pass';
      } catch (err) {
        logger?.warn(
          { check: check.name, reason: err instanceof Error ? err.message : String(err) },
          'Readiness check failed',
        );
        results[check.name] = 'fail';
      }
    }),
  );
  return { results, allPass: Object.values(results).every((r) => r === 'pass') };
}

/** Minimal Redis surface the readiness probe needs (real client or fake). */
export interface RedisPinger {
  ping(): Promise<unknown>;
}

/** Redis liveness: a PING through the shared client (honors its timeouts). */
export function createRedisCheck(client: RedisPinger): DependencyCheck {
  return {
    name: 'redis',
    async check(): Promise<void> {
      const pong = await client.ping();
      if (pong !== 'PONG') {
        throw new Error('unexpected PING response');
      }
    },
  };
}

/**
 * Port resolution for upstream targets: explicit port wins, otherwise the
 * scheme default. Pure function — unit-tested without touching the network.
 */
export function resolveUpstreamPort(target: string): number {
  const url = new URL(target);
  if (url.port !== '') {
    return Number(url.port);
  }
  return url.protocol === 'https:' ? 443 : 80;
}

/**
 * Upstream reachability: one TCP connect per configured target (concurrent).
 * TCP — not HTTP — deliberately: it proves network reachability without
 * depending on upstream HTTP semantics, and it costs one handshake per
 * scrape. Throws naming how many targets failed (never which — that stays
 * in server logs).
 */
export function createUpstreamCheck(targets: readonly string[]): DependencyCheck {
  return {
    name: 'upstreams',
    async check(): Promise<void> {
      const dials = targets.map(
        (target) =>
          new Promise<void>((resolve, reject) => {
            const url = new URL(target);
            const socket = connect({ host: url.hostname, port: resolveUpstreamPort(target) });
            const done = (err?: Error): void => {
              socket.destroy();
              if (err !== undefined) {
                reject(err);
              } else {
                resolve();
              }
            };
            socket.once('connect', () => done());
            socket.once('error', (err) => done(err));
            socket.setTimeout(CHECK_TIMEOUT_MS, () => done(new Error(`connect timed out: ${url.host}`)));
          }),
      );
      const settled = await Promise.allSettled(dials);
      const failed = settled.filter((r) => r.status === 'rejected');
      if (failed.length > 0) {
        throw new Error(`${failed.length}/${settled.length} upstream targets unreachable`);
      }
    },
  };
}
