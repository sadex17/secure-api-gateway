import { Router } from 'express';
import type { Request, Response } from 'express';
import packageJson from '../../package.json';
import { runChecks, type DependencyCheck } from '../health/checks.js';
import type { Logger } from '../utils/logger.js';

export interface HealthInfo {
  status: 'ok';
  service: string;
  version: string;
  uptimeSeconds: number;
  timestamp: string;
}

export interface ReadinessInfo {
  status: 'ready' | 'not-ready';
  checks: Record<string, 'pass' | 'fail'>;
  timestamp: string;
}

export interface HealthRouterDeps {
  /** Dependency checks to run on every /ready scrape. Empty = no deps. */
  readonly checks: readonly DependencyCheck[];
  /**
   * Policy-aware readiness (see ADR 0008): when false, a failed `redis`
   * check does NOT flip overall readiness — the gateway serves degraded
   * (fail-open) and stays in rotation. When true (fail-closed), ANY failure
   * means not-ready. Upstream failures ALWAYS mean not-ready: without
   * upstreams the gateway cannot serve at all.
   */
  readonly failClosedOnRedisDown: boolean;
  readonly logger?: Logger;
}

/**
 * Liveness vs readiness, and why both exist:
 * - /health (liveness): "is the process alive?" Answered from memory only —
 *   no dependency checks, ever. If this fails, orchestrators restart the
 *   process. Never add a check here.
 * - /ready (readiness): "may this instance receive traffic?" Runs the real
 *   dependency checks (upstream TCP reachability, Redis ping). No configured
 *   deps → `checks` is honestly empty → 200. Responses name check outcomes
 *   only — never addresses, latencies, or error text.
 */
export function createHealthRouter(deps: HealthRouterDeps = { checks: [], failClosedOnRedisDown: true }): Router {
  const router = Router();

  router.get('/health', (_req: Request, res: Response) => {
    const info: HealthInfo = {
      status: 'ok',
      service: 'secure-api-gateway',
      version: packageJson.version,
      uptimeSeconds: Math.floor(process.uptime()),
      timestamp: new Date().toISOString(),
    };
    res.status(200).json(info);
  });

  router.get('/ready', (_req: Request, res: Response) => {
    void (async () => {
      const { results } = await runChecks(deps.checks, deps.logger);
      const redisFailed = results['redis'] === 'fail';
      const othersFailed = Object.entries(results).some(
        ([name, result]) => name !== 'redis' && result === 'fail',
      );
      // Policy-aware: fail-open tolerates a dead Redis (degraded but
      // serving); everything else must pass for the pod to take traffic.
      const notReady = othersFailed || (redisFailed && deps.failClosedOnRedisDown);
      const info: ReadinessInfo = {
        status: notReady ? 'not-ready' : 'ready',
        checks: results,
        timestamp: new Date().toISOString(),
      };
      res.status(notReady ? 503 : 200).json(info);
    })();
  });

  return router;
}
