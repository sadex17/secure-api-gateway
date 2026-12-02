import express from 'express';
import type { Express, Request, Response } from 'express';
import helmet from 'helmet';
import { parseTrustProxy, type GatewayConfig } from './config/index.js';
import { createJwtVerifier, type JwtVerifier } from './auth/jwt.js';
import { createApiKeyStore, type ApiKeyStore } from './auth/apikey.js';
import { requireRateLimit } from './middleware/rate-limit.js';
import { FixedWindowLimiter, type CounterBackend } from './ratelimit/limiter.js';
import { createRedisCheck, createUpstreamCheck, type DependencyCheck, type RedisPinger } from './health/checks.js';
import { requireAuth } from './middleware/require-auth.js';
import { errorHandler, notFoundHandler } from './middleware/error-handler.js';
import { cors } from './middleware/cors.js';
import { ipControls } from './middleware/ip-controls.js';
import { requestId } from './middleware/request-id.js';
import { requestLogger } from './middleware/request-logger.js';
import { createUpstreamProxy } from './proxy/proxy.middleware.js';
import { createHealthRouter } from './routes/health.routes.js';
import type { Logger } from './utils/logger.js';
import packageJson from '../package.json';

export interface CreateAppOptions {
  config: GatewayConfig;
  logger: Logger;
  /**
   * Storage seam for rate limiting. Production passes the Redis adapter
   * (built in server.ts); tests inject an in-memory fake. Absent = no
   * limited route may exist (wiring throws rather than running unlimited).
   */
  rateLimitBackend?: CounterBackend;
  /** Raw Redis client for the readiness probe. Absent = no Redis check. */
  redisClient?: RedisPinger;
}

/**
 * Build the Express application WITHOUT starting to listen.
 *
 * Why separate app from server: `createApp` is a pure factory — tests import
 * it and make requests with supertest without binding a real port, while
 * `server.ts` owns the side effects (listen, signals). This keeps every
 * test fast, parallel-safe, and free of "port already in use" flakes.
 *
 * Middleware order is a security decision — do not reorder casually:
 * request id → request logging → security headers → IP controls → CORS →
 * JSON body limit → local routes (/ and health) → per-route auth →
 * per-route rate limit → upstream proxy → 404 → central error handler.
 * Rationale: network-level rejects (IP) cost least and run first; CORS
 * preflights short-circuit before auth (browsers omit credentials on
 * preflights); bounded body parsing precedes any handler/proxy work;
 * auth precedes rate limiting (rejected callers consume no quota) and both
 * precede proxying (denied requests never touch upstreams). Local routes
 * come BEFORE proxies on purpose: even a catch-all "/" upstream can
 * never shadow /health or /ready.
 */
export function createApp(options: CreateAppOptions): Express {
  const { config, logger } = options;
  const app = express();

  // Never advertise the framework — it only helps fingerprinting.
  app.disable('x-powered-by');
  // Default: trust no proxy, so X-Forwarded-* from arbitrary clients is
  // ignored. Set TRUST_PROXY explicitly for your topology (e.g. "1" behind
  // one load balancer) or IP-based auth can be spoofed.
  app.set('trust proxy', parseTrustProxy(config.trustProxy));

  app.use(requestId());
  app.use(requestLogger(logger));
  // Sensible secure headers (HSTS, noSniff, same-origin policies, ...).
  app.use(helmet());
  // Network edge: IP allow/deny first (cheapest reject), then CORS.
  // Preflights short-circuit here — they never reach auth or upstreams.
  app.use(ipControls(config.ipAllowlist, config.ipDenylist));
  app.use(cors(config.corsOrigins));
  // Bounded JSON parsing — oversized bodies are rejected (413) before any
  // handler or upstream proxy logic sees them.
  app.use(express.json({ limit: config.bodyLimit }));

  app.get('/', (_req: Request, res: Response) => {
    res.status(200).json({
      service: 'secure-api-gateway',
      version: packageJson.version,
      status: 'running',
      endpoints: { health: '/health', ready: '/ready' },
    });
  });

  const healthChecks: DependencyCheck[] = [];
  if (config.upstreams.length > 0) {
    healthChecks.push(createUpstreamCheck(config.upstreams.map((route) => route.target)));
  }
  if (options.redisClient !== undefined) {
    healthChecks.push(createRedisCheck(options.redisClient));
  }

  app.use(
    createHealthRouter({
      checks: healthChecks,
      failClosedOnRedisDown: config.rateLimitOnError === 'fail-closed',
      logger,
    }),
  );

  // Verifier is built once: the JWKS client keeps its cache/rate limiter.
  // Null when no route uses JWT — requireAuth then throws at wiring time
  // rather than letting a protected route degrade to public.
  const verifier: JwtVerifier | null =
    config.jwt !== null ? createJwtVerifier(config.jwt, logger) : null;
  const apiKeyStore: ApiKeyStore | null =
    config.apiKeys !== null ? createApiKeyStore(config.apiKeys, logger) : null;
  const authDeps = { jwtVerifier: verifier, apiKeyStore };
  const limiter =
    options.rateLimitBackend !== undefined
      ? new FixedWindowLimiter(options.rateLimitBackend, {
          onError: config.rateLimitOnError,
          logger,
        })
      : null;

  // One auth + proxy pair per configured route, in order — first matching
  // prefix wins. Auth runs BEFORE proxying: denied requests never touch an
  // upstream (targets stay config-only; client input never influences them).
  for (const route of config.upstreams) {
    app.use(
      route.prefix,
      requireAuth(route.auth, authDeps, route.prefix),
      requireRateLimit(route.rateLimit, limiter, route.prefix),
      createUpstreamProxy(route, logger),
    );
  }

  // 404 for everything unmatched, then the single error-shaping middleware.
  app.use(notFoundHandler);
  app.use(errorHandler(logger));

  return app;
}
