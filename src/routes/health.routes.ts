import { Router } from 'express';
import type { Request, Response } from 'express';
import packageJson from '../../package.json';

export interface HealthInfo {
  status: 'ok';
  service: string;
  version: string;
  uptimeSeconds: number;
  timestamp: string;
}

export interface ReadinessInfo {
  status: 'ready';
  checks: Record<string, 'pass' | 'fail'>;
  timestamp: string;
}

/**
 * Liveness vs readiness, and why both exist:
 * - /health (liveness): "is the process alive?" Answered from memory only —
 *   no dependency checks. If this fails, orchestrators restart the process.
 * - /ready (readiness): "may this instance receive traffic?" Once the
 *   gateway gains dependencies (upstreams in Phase 2, Redis in Phase 5),
 *   each gets a real check here and ANY failure flips the answer to 503.
 *   Phase 1 has no dependencies, so `checks` is honestly empty and the
 *   answer is "ready". A fake "all healthy" with untested deps would be
 *   worse than no checks — hence the explicit empty map.
 */
export function createHealthRouter(): Router {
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
    const checks: Record<string, 'pass' | 'fail'> = {};
    // Phase 2+: add upstream reachability. Phase 5+: add Redis ping.
    const failed = Object.values(checks).some((result) => result !== 'pass');
    const info: ReadinessInfo = {
      status: 'ready',
      checks,
      timestamp: new Date().toISOString(),
    };
    res.status(failed ? 503 : 200).json(info);
  });

  return router;
}
