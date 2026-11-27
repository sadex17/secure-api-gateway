import express from 'express';
import type { Express, Request, Response } from 'express';
import helmet from 'helmet';
import { parseTrustProxy, type GatewayConfig } from './config/index.js';
import { errorHandler, notFoundHandler } from './middleware/error-handler.js';
import { requestLogger } from './middleware/request-logger.js';
import { createHealthRouter } from './routes/health.routes.js';
import type { Logger } from './utils/logger.js';
import packageJson from '../package.json';

export interface CreateAppOptions {
  config: GatewayConfig;
  logger: Logger;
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
 * request logging → security headers → JSON body limit → routes → 404 →
 * central error handler.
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

  app.use(requestLogger(logger));
  // Sensible secure headers (HSTS, noSniff, same-origin policies, ...).
  app.use(helmet());
  // Bounded JSON parsing — oversized bodies are rejected (413) before any
  // handler or future auth/proxy logic sees them.
  app.use(express.json({ limit: config.bodyLimit }));

  app.get('/', (_req: Request, res: Response) => {
    res.status(200).json({
      service: 'secure-api-gateway',
      version: packageJson.version,
      status: 'running',
      endpoints: { health: '/health', ready: '/ready' },
    });
  });

  app.use(createHealthRouter());

  // 404 for everything unmatched, then the single error-shaping middleware.
  app.use(notFoundHandler);
  app.use(errorHandler(logger));

  return app;
}
