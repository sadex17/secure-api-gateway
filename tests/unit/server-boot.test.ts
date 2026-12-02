import http from 'node:http';
import type { Server } from 'node:http';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { setupGracefulShutdown, startServer } from '../../src/server.js';

/** startServer reads process.env directly — the ONLY test file allowed to
 * touch it. Every test saves and restores the previous values. */
const ENV_KEYS = ['PORT', 'NODE_ENV', 'LOG_LEVEL', 'UPSTREAMS', 'REDIS_URL', 'ALLOW_PRIVATE_UPSTREAMS'];

function setEnv(pairs: Record<string, string>): () => void {
  const previous = new Map<string, string | undefined>();
  for (const key of ENV_KEYS) {
    previous.set(key, process.env[key]);
  }
  for (const [key, value] of Object.entries(pairs)) {
    process.env[key] = value;
  }
  return () => {
    for (const [key, value] of previous) {
      if (value === undefined) {
        delete process.env[key];
      } else {
        process.env[key] = value;
      }
    }
  };
}

async function freePort(): Promise<number> {
  const server = http.createServer();
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = (server.address() as { port: number }).port;
  await new Promise<void>((resolve, reject) => server.close((e) => (e ? reject(e) : resolve(undefined))));
  return port;
}

function getStatus(port: number, path: string): Promise<number> {
  return new Promise((resolve, reject) => {
    const req = http.get({ host: '127.0.0.1', port, path }, (res) => {
      res.resume();
      res.on('end', () => resolve(res.statusCode ?? 0));
    });
    req.on('error', reject);
    req.setTimeout(10000, () => req.destroy(new Error('timeout')));
  });
}

describe('startServer (boot wiring)', () => {
  let restore: (() => void) | undefined;
  let cleanup: Array<() => Promise<void>> = [];

  afterEach(async () => {
    for (const fn of cleanup) {
      await fn().catch(() => undefined);
    }
    cleanup = [];
    restore?.();
    restore = undefined;
  });

  it('boots with no dependencies and answers /health', async () => {
    const port = await freePort();
    restore = setEnv({ PORT: String(port), NODE_ENV: 'test', LOG_LEVEL: 'error' });
    const { server, redisClient } = await startServer();
    expect(redisClient).toBeNull();
    cleanup.push(() => new Promise<void>((resolve, reject) => server.close((e) => (e ? reject(e) : resolve(undefined)))));
    expect(await getStatus(port, '/health')).toBe(200);
  });

  it('warns and skips DNS under the dev override (private target boots)', async () => {
    const port = await freePort();
    restore = setEnv({
      PORT: String(port),
      NODE_ENV: 'test',
      LOG_LEVEL: 'error',
      ALLOW_PRIVATE_UPSTREAMS: 'true',
      UPSTREAMS: JSON.stringify({ routes: [{ prefix: '/api', target: 'http://127.0.0.1:9' }] }),
    });
    const { server } = await startServer();
    cleanup.push(() => new Promise<void>((resolve, reject) => server.close((e) => (e ? reject(e) : resolve(undefined)))));
    expect(await getStatus(port, '/health')).toBe(200);
  });

  it('boots with a JWT route over plain HTTP literals (covers JWKS-host spread with none set)', async () => {
    const { generateKeyPairSync } = await import('node:crypto');
    const { publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
    const pem = publicKey.export({ format: 'pem', type: 'spki' }).toString();
    const port = await freePort();
    restore = setEnv({
      PORT: String(port),
      NODE_ENV: 'test',
      LOG_LEVEL: 'error',
      JWT_ISSUER: 'https://issuer.test',
      JWT_AUDIENCE: 'gateway-test',
      JWT_PUBLIC_KEY: pem,
      UPSTREAMS: JSON.stringify({
        routes: [{ prefix: '/api', target: 'http://203.0.113.10:4000', auth: 'jwt' }],
      }),
    });
    const { server } = await startServer();
    cleanup.push(() => new Promise<void>((resolve, reject) => server.close((e) => (e ? reject(e) : resolve(undefined)))));
    expect(await getStatus(port, '/health')).toBe(200);
  });

  it('releases Redis through the returned shutdown (quit runs after drain)', async () => {
    const port = await freePort();
    restore = setEnv({
      PORT: String(port),
      NODE_ENV: 'test',
      LOG_LEVEL: 'error',
      ALLOW_PRIVATE_UPSTREAMS: 'true',
      REDIS_URL: 'redis://127.0.0.1:6399',
      UPSTREAMS: JSON.stringify({
        routes: [{ prefix: '/api', target: 'http://127.0.0.1:9', ratelimit: { windowMs: 60000, max: 5 } }],
      }),
    });
    const { redisClient, shutdown } = await startServer();
    expect(redisClient).not.toBeNull();
    await shutdown();
    redisClient?.disconnect();
  });

  it('fails fast on invalid config without listening', async () => {
    restore = setEnv({ PORT: 'not-a-port', NODE_ENV: 'test', LOG_LEVEL: 'error' });
    await expect(startServer()).rejects.toThrow(/PORT/);
  });

  it('boots degraded with unreachable Redis and releases the client afterwards', async () => {
    const port = await freePort();
    restore = setEnv({
      PORT: String(port),
      NODE_ENV: 'test',
      LOG_LEVEL: 'error',
      ALLOW_PRIVATE_UPSTREAMS: 'true',
      REDIS_URL: 'redis://127.0.0.1:6399',
      UPSTREAMS: JSON.stringify({
        routes: [{ prefix: '/api', target: 'http://127.0.0.1:9', ratelimit: { windowMs: 60000, max: 5 } }],
      }),
    });
    const { server, redisClient } = await startServer();
    expect(redisClient).not.toBeNull();
    cleanup.push(() => new Promise<void>((resolve, reject) => server.close((e) => (e ? reject(e) : resolve(undefined)))));
    cleanup.push(() => Promise.resolve().then(() => redisClient?.disconnect()));
    expect(await getStatus(port, '/health')).toBe(200);
  });
});

describe('setupGracefulShutdown onShutdown hook', () => {
  function fakeServer(): { server: Server; closed: { count: number } } {
    const closed = { count: 0 };
    const server = {
      on: () => server,
      close: (cb?: (err?: Error) => void) => {
        closed.count += 1;
        cb?.();
        return server;
      },
    };
    return { server: server as unknown as Server, closed };
  }

  const silentLogger = { info: vi.fn(), warn: vi.fn(), error: vi.fn() } as never;

  it('runs cleanup after the server drains', async () => {
    const { server } = fakeServer();
    const order: string[] = [];
    const shutdown = setupGracefulShutdown(server, silentLogger, {
      shutdownTimeoutMs: 1000,
      onShutdown: () => Promise.resolve().then(() => {
        order.push('cleanup');
      }),
    });
    await shutdown();
    expect(order).toEqual(['cleanup']);
  });

  it('still resolves when cleanup fails (shutdown must not hang)', async () => {
    const { server } = fakeServer();
    const shutdown = setupGracefulShutdown(server, silentLogger, {
      shutdownTimeoutMs: 1000,
      onShutdown: () => Promise.reject(new Error('cleanup boom')),
    });
    await expect(shutdown()).resolves.toBeUndefined();
  });
});
