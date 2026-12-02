import http from 'node:http';
import type { AddressInfo } from 'node:net';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../../src/app.js';
import { loadConfig } from '../../src/config/index.js';
import { createLogger } from '../../src/utils/logger.js';
import type { RedisPinger } from '../../src/health/checks.js';

const workingRedis: RedisPinger = { ping: () => Promise.resolve('PONG') };
const deadRedis: RedisPinger = { ping: () => Promise.reject(new Error('down')) };

describe('readiness integration (local stubs, no live ports in app)', () => {
  let upstream: http.Server;
  let upstreamPort: number;

  beforeAll(async () => {
    upstream = http.createServer((_req, res) => {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end('{}');
    });
    await new Promise<void>((resolve) => upstream.listen(0, '127.0.0.1', resolve));
    upstreamPort = (upstream.address() as AddressInfo).port;
  });

  afterAll(async () => {
    await new Promise<void>((resolve, reject) => upstream.close((e) => (e ? reject(e) : resolve(undefined))));
  });

  function readyApp(extraEnv: NodeJS.ProcessEnv = {}, redis?: RedisPinger) {
    const config = loadConfig({
      NODE_ENV: 'test',
      ALLOW_PRIVATE_UPSTREAMS: 'true',
      UPSTREAMS: JSON.stringify({ routes: [{ prefix: '/api', target: `http://127.0.0.1:${upstreamPort}` }] }),
      ...extraEnv,
    });
    return createApp({ config, logger: createLogger('error'), redisClient: redis });
  }

  it('reports ready with an honestly empty check set when nothing is configured', async () => {
    const config = loadConfig({ NODE_ENV: 'test' });
    const app = createApp({ config, logger: createLogger('error') });
    const response = await request(app).get('/ready');
    expect(response.status).toBe(200);
    expect(response.body).toMatchObject({ status: 'ready', checks: {} });
  });

  it('reports ready with passing checks (upstream reachable, redis pong)', async () => {
    const response = await request(readyApp({ REDIS_URL: 'redis://localhost:6379' }, workingRedis)).get('/ready');
    expect(response.status).toBe(200);
    expect(response.body).toMatchObject({ status: 'ready', checks: { redis: 'pass', upstreams: 'pass' } });
  });

  it('stays ready on Redis failure under fail-open (degraded but serving)', async () => {
    const response = await request(readyApp({ REDIS_URL: 'redis://localhost:6379' }, deadRedis)).get('/ready');
    expect(response.status).toBe(200);
    expect(response.body).toMatchObject({ status: 'ready', checks: { redis: 'fail', upstreams: 'pass' } });
  });

  it('reports not-ready on Redis failure under fail-closed', async () => {
    const response = await request(
      readyApp({ REDIS_URL: 'redis://localhost:6379', RATELIMIT_ON_ERROR: 'fail-closed' }, deadRedis),
    ).get('/ready');
    expect(response.status).toBe(503);
    expect(response.body).toMatchObject({ status: 'not-ready', checks: { redis: 'fail' } });
  });

  it('reports not-ready when an upstream is unreachable, regardless of policy', async () => {
    const temp = http.createServer();
    await new Promise<void>((resolve) => temp.listen(0, '127.0.0.1', resolve));
    const deadPort = (temp.address() as AddressInfo).port;
    await new Promise<void>((resolve, reject) => temp.close((e) => (e ? reject(e) : resolve(undefined))));

    for (const onError of ['fail-open', 'fail-closed'] as const) {
      const config = loadConfig({
        NODE_ENV: 'test',
        ALLOW_PRIVATE_UPSTREAMS: 'true',
        RATELIMIT_ON_ERROR: onError,
        UPSTREAMS: JSON.stringify({ routes: [{ prefix: '/api', target: `http://127.0.0.1:${deadPort}` }] }),
      });
      const app = createApp({ config, logger: createLogger('error') });
      const response = await request(app).get('/ready');
      expect(response.status).toBe(503);
      expect(response.body).toMatchObject({ status: 'not-ready', checks: { upstreams: 'fail' } });
    }
  });

  it('never exposes addresses, latencies, or error text in readiness responses', async () => {
    const response = await request(readyApp({ REDIS_URL: 'redis://localhost:6379' }, deadRedis)).get('/ready');
    const body = JSON.stringify(response.body);
    expect(body).not.toContain('127.0.0.1');
    expect(body).not.toContain(String(upstreamPort));
    expect(body).not.toContain('down');
    expect(Object.keys(response.body.checks).sort()).toEqual(['redis', 'upstreams']);
  });
});
