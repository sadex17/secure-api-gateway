import { randomBytes } from 'node:crypto';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../../src/app.js';
import { hashApiKey } from '../../src/auth/apikey.js';
import { loadConfig } from '../../src/config/index.js';
import { createLogger } from '../../src/utils/logger.js';
import type { CounterBackend } from '../../src/ratelimit/limiter.js';

/** In-memory backend for HTTP tests: real limiter logic, no Redis process. */
class FakeBackend implements CounterBackend {
  readonly counts = new Map<string, number>();
  incrCalls = 0;
  fail = false;

  async incrWithTtl(key: string, windowMs: number): Promise<{ count: number; ttlMs: number }> {
    this.incrCalls += 1;
    if (this.fail) {
      throw new Error('redis down');
    }
    const count = (this.counts.get(key) ?? 0) + 1;
    this.counts.set(key, count);
    // New key anchors the window now; simpler ttl is fine for HTTP assertions.
    return { count, ttlMs: windowMs };
  }
}

const RAW_A = `sk-live-${randomBytes(16).toString('hex')}`;
const RAW_B = `sk-live-${randomBytes(16).toString('hex')}`;

describe('rate limiting HTTP integration (fake backend, stub upstream)', () => {
  let upstream: http.Server;
  let upstreamPort: number;
  let backend: FakeBackend;

  beforeAll(async () => {
    upstream = http.createServer((req, res) => {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ proxied: true, url: req.url }));
    });
    await new Promise<void>((resolve) => upstream.listen(0, '127.0.0.1', resolve));
    upstreamPort = (upstream.address() as AddressInfo).port;
  });

  afterAll(async () => {
    await new Promise((resolve, reject) => upstream.close((e) => (e ? reject(e) : resolve(undefined))));
  });

  function limitedApp(extraEnv: NodeJS.ProcessEnv = {}, fake: FakeBackend = backend ?? new FakeBackend()) {
    const config = loadConfig({
      NODE_ENV: 'test',
      ALLOW_PRIVATE_UPSTREAMS: 'true',
      // Valid but unused here: the fake backend is injected directly, and
      // config validation still requires a well-formed URL for limited routes.
      REDIS_URL: 'redis://localhost:6379',
      API_KEYS: JSON.stringify({
        keys: [
          { id: 'ka', hash: hashApiKey(RAW_A), scopes: [] },
          { id: 'kb', hash: hashApiKey(RAW_B), scopes: [] },
        ],
      }),
      UPSTREAMS: JSON.stringify({
        routes: [
          { prefix: '/limited', target: `http://127.0.0.1:${upstreamPort}`, ratelimit: { windowMs: 60_000, max: 2 } },
          { prefix: '/quick', target: `http://127.0.0.1:${upstreamPort}`, ratelimit: { windowMs: 2000, max: 1 } },
          { prefix: '/guarded', target: `http://127.0.0.1:${upstreamPort}`, auth: 'apikey', ratelimit: { windowMs: 60_000, max: 1 } },
          { prefix: '/byprincipal', target: `http://127.0.0.1:${upstreamPort}`, auth: 'apikey', ratelimit: { windowMs: 60_000, max: 1, keyBy: 'principal' } },
          { prefix: '/open', target: `http://127.0.0.1:${upstreamPort}` },
        ],
      }),
      ...extraEnv,
    });
    return createApp({ config, logger: createLogger('error'), rateLimitBackend: fake });
  }

  it('sends quota headers and blocks over-quota with 429 + Retry-After', async () => {
    backend = new FakeBackend();
    const app = limitedApp();
    const first = await request(app).get('/limited/a');
    expect(first.status).toBe(200);
    expect(first.headers['ratelimit-limit']).toBe('2');
    expect(first.headers['ratelimit-remaining']).toBe('1');

    expect((await request(app).get('/limited/a')).status).toBe(200);
    const blocked = await request(app).get('/limited/a');
    expect(blocked.status).toBe(429);
    expect(blocked.body).toEqual({ error: { code: 'RATE_LIMITED', message: 'Too Many Requests' } });
    expect(blocked.headers['ratelimit-remaining']).toBe('0');
    expect(Number(blocked.headers['retry-after'])).toBeGreaterThanOrEqual(1);
  });

  it('resets quota in the next window', async () => {
    backend = new FakeBackend();
    const app = limitedApp();
    expect((await request(app).get('/quick/a')).status).toBe(200);
    expect((await request(app).get('/quick/a')).status).toBe(429);
    // Generous sleep: this sandbox is heavily throttled, so the margin
    // between window (2s) and sleep (2.6s) must dwarf scheduling jitter.
    // Window rollover itself is pinned deterministically in unit tests.
    await new Promise((resolve) => setTimeout(resolve, 2600));
    expect((await request(app).get('/quick/a')).status).toBe(200);
  });

  it('leaves unlimited routes untouched (no quota headers)', async () => {
    backend = new FakeBackend();
    const response = await request(limitedApp()).get('/open/a');
    expect(response.status).toBe(200);
    expect(response.headers['ratelimit-limit']).toBeUndefined();
    expect(backend.incrCalls).toBe(0);
  });

  it('rejects unauthenticated callers before they consume quota', async () => {
    backend = new FakeBackend();
    const app = limitedApp();
    const denied = await request(app).get('/guarded/a');
    expect(denied.status).toBe(401);
    expect(backend.incrCalls).toBe(0); // 401 before rate limit: no backend touch
    const allowed = await request(app).get('/guarded/a').set('X-Api-Key', RAW_A);
    expect(allowed.status).toBe(200);
    expect(backend.incrCalls).toBe(1);
  });

  it('isolates principal quotas: one key over limit does not block another', async () => {
    backend = new FakeBackend();
    const app = limitedApp();
    expect((await request(app).get('/byprincipal/a').set('X-Api-Key', RAW_A)).status).toBe(200);
    expect((await request(app).get('/byprincipal/a').set('X-Api-Key', RAW_A)).status).toBe(429);
    expect((await request(app).get('/byprincipal/a').set('X-Api-Key', RAW_B)).status).toBe(200);
  });

  it('fail-closed refuses with 503 when the backend throws', async () => {
    const failing = new FakeBackend();
    failing.fail = true;
    const app = limitedApp({ RATELIMIT_ON_ERROR: 'fail-closed' }, failing);
    const response = await request(app).get('/limited/a');
    expect(response.status).toBe(503);
    expect(response.body.error.code).toBe('LIMITER_UNAVAILABLE');
  });

  it('fail-open (default) serves without quota headers when the backend throws', async () => {
    const failing = new FakeBackend();
    failing.fail = true;
    const response = await request(limitedApp({}, failing)).get('/limited/a');
    expect(response.status).toBe(200);
    expect(response.headers['ratelimit-limit']).toBeUndefined();
  });

  it('fails wiring when a limited route has no backend (no silent unlimited)', async () => {
    const { requireRateLimit } = await import('../../src/middleware/rate-limit.js');
    expect(() =>
      requireRateLimit({ windowMs: 1000, max: 1, keyBy: 'ip' }, null, '/limited'),
    ).toThrow(/no rate-limit backend/);
  });
});
