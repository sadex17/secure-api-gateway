import type { Server } from 'node:http';
import type { Socket } from 'node:net';
import { createApp } from './app.js';
import { loadConfig } from './config/index.js';
import { checkUpstreamHosts } from './proxy/ssrf-guard.js';
import { closeRedis, connectRedis, createRedisBackend, createRedisClient } from './ratelimit/redis.js';
import type { Redis } from 'ioredis';
import { createLogger, type Logger } from './utils/logger.js';

export interface ShutdownOptions {
  shutdownTimeoutMs: number;
  /** Optional cleanup (e.g. Redis quit) run after the server drains. */
  onShutdown?: () => Promise<void>;
}

/**
 * Graceful shutdown, step by step:
 * 1. `server.close()` stops accepting NEW connections but lets in-flight
 *    requests finish — that is the "drain".
 * 2. If draining takes longer than `shutdownTimeoutMs`, open sockets are
 *    destroyed and we exit non-zero: better to fail loudly than hang a
 *    deploy/restart forever.
 * 3. The `shuttingDown` guard makes the function idempotent — SIGTERM and
 *    SIGINT arriving together (or twice) trigger exactly one shutdown, so
 *    the second signal cannot double-close the server or double-exit.
 * 4. A `close` error (rare) is logged and surfaced as non-zero exit.
 *
 * Returns the shutdown function so tests can invoke it with a fake server
 * without sending real OS signals.
 */
export function setupGracefulShutdown(
  server: Server,
  logger: Logger,
  options: ShutdownOptions,
): () => Promise<void> {
  let shuttingDown = false;

  // Track sockets so a hung keep-alive connection cannot block shutdown.
  const openSockets = new Set<Socket>();
  server.on('connection', (socket: Socket) => {
    openSockets.add(socket);
    socket.on('close', () => {
      openSockets.delete(socket);
    });
  });

  const shutdown = (signal: string): Promise<void> => {
    if (shuttingDown) {
      logger.warn({ signal }, 'Shutdown already in progress, ignoring duplicate signal');
      return Promise.resolve();
    }
    shuttingDown = true;
    logger.info({ signal }, 'Shutdown signal received, draining connections');

    return new Promise<void>((resolve, reject) => {
      const forceTimer = setTimeout(() => {
        logger.error('Graceful shutdown timed out, destroying open connections');
        for (const socket of openSockets) {
          socket.destroy();
        }
        reject(new Error('Graceful shutdown timed out'));
      }, options.shutdownTimeoutMs);
      // Don't let the force timer itself keep the event loop alive.
      forceTimer.unref?.();

      server.close((err?: Error) => {
        clearTimeout(forceTimer);
        if (err) {
          logger.error({ err }, 'Error while closing HTTP server');
          reject(err);
          return;
        }
        // Server drained — now release owned resources, bounded by the
        // same force timer semantics (cleanup must not hang shutdown).
        void Promise.resolve()
          .then(() => options.onShutdown?.())
          .then(
            () => logger.info('HTTP server closed cleanly'),
            (cleanupErr: unknown) => {
              logger.error({ err: cleanupErr }, 'Error during shutdown cleanup');
            },
          )
          .then(() => resolve());
      });
    });
  };

  const handleSignal = (signal: string): void => {
    shutdown(signal).then(
      () => process.exit(0),
      () => process.exit(1),
    );
  };

  // `once` + the shuttingDown flag: belt and suspenders against duplicates.
  process.once('SIGTERM', () => handleSignal('SIGTERM'));
  process.once('SIGINT', () => handleSignal('SIGINT'));

  return (signal = 'manual') => shutdown(signal);
}

/** Wire config → safety checks → logger → app → listen. Async because the
 * upstream-host DNS check (SSRF layer 2) runs before the port opens. Throws
 * on invalid config or unsafe upstreams (fail fast). Returns the Redis
 * client (if any) so tests can release it — the process owns it otherwise. */
export async function startServer(): Promise<{
  server: Server;
  logger: Logger;
  redisClient: Redis | null;
  shutdown: (signal?: string) => Promise<void>;
}> {
  // The ONLY process.env read outside tests — config module owns the rest.
  const config = loadConfig();
  const logger = createLogger(config.logLevel);

  if (config.allowPrivateUpstreams) {
    logger.warn(
      'ALLOW_PRIVATE_UPSTREAMS=true: SSRF guard disabled. Local development only — never in production.',
    );
  } else {
    // Every external destination — upstream targets AND the JWKS endpoint —
    // is DNS-checked before the port opens (fail closed).
    const externalTargets = [
      ...config.upstreams.map((route) => ({ target: route.target })),
      ...(config.jwt?.jwksUri !== undefined ? [{ target: config.jwt.jwksUri }] : []),
    ];
    await checkUpstreamHosts(externalTargets, { allowPrivate: config.allowPrivateUpstreams });
  }

  // Redis is created here (not in app.ts) because server.ts owns its
  // lifecycle: connect probe now, quit on shutdown. Absent when no route
  // is limited — limited routes without a backend fail at wiring.
  const redisClient = config.redisUrl !== null ? createRedisClient(config.redisUrl) : null;
  if (redisClient !== null) {
    await connectRedis(redisClient, logger);
  }

  const app = createApp({
    config,
    logger,
    ...(redisClient !== null ? { rateLimitBackend: createRedisBackend(redisClient) } : {}),
    ...(redisClient !== null ? { redisClient } : {}),
  });

  const server = app.listen(config.port, () => {
    // Log safe operational facts only: no secrets exist in Phase 1 config,
    // and this stays true as new vars are added — never log whole config.
    logger.info({ port: config.port, env: config.env }, 'Secure API Gateway listening');
  });

  const shutdown = setupGracefulShutdown(server, logger, {
    shutdownTimeoutMs: config.shutdownTimeoutMs,
    ...(redisClient !== null
      ? {
          onShutdown: async (): Promise<void> => {
            await closeRedis(redisClient);
          },
        }
      : {}),
  });

  return { server, logger, redisClient, shutdown };
}
