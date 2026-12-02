import { randomBytes } from 'node:crypto';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../../src/app.js';
import { hashApiKey } from '../../src/auth/apikey.js';
import { loadConfig } from '../../src/config/index.js';
import { createLogger } from '../../src/utils/logger.js';

const RAW_KEY = `sk-live-${randomBytes(16).toString('hex')}`;
const ORIGIN = 'https://app.example.com';

describe('network protections integration (stub upstream, loopback client)', () => {
  let upstream: http.Server;
  let upstreamPort: number;
  let upstreamHits = 0;

  beforeAll(async () => {
    upstream = http.createServer((req, res) => {
      upstreamHits += 1;
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ proxied: true }));
    });
    await new Promise<void>((resolve) => upstream.listen(0, '127.0.0.1', resolve));
    upstreamPort = (upstream.address() as AddressInfo).port;
  });

  afterAll(async () => {
    await new Promise((resolve, reject) => upstream.close((e) => (e ? reject(e) : resolve(undefined))));
  });

  function secApp(extraEnv: NodeJS.ProcessEnv = {}) {
    const config = loadConfig({
      NODE_ENV: 'test',
      ALLOW_PRIVATE_UPSTREAMS: 'true',
      BODY_LIMIT: '1kb',
      CORS_ORIGINS: ORIGIN,
      API_KEYS: JSON.stringify({ keys: [{ id: 'svc', hash: hashApiKey(RAW_KEY), scopes: [] }] }),
      UPSTREAMS: JSON.stringify({
        routes: [
          { prefix: '/api', target: `http://127.0.0.1:${upstreamPort}` },
          { prefix: '/guarded', target: `http://127.0.0.1:${upstreamPort}`, auth: 'apikey' },
        ],
      }),
      ...extraEnv,
    });
    return createApp({ config, logger: createLogger('error') });
  }

  describe('CORS', () => {
    it('echoes listed origins with Vary on real requests', async () => {
      const response = await request(secApp()).get('/api/data').set('Origin', ORIGIN);
      expect(response.status).toBe(200);
      expect(response.headers['access-control-allow-origin']).toBe(ORIGIN);
      expect(response.headers['vary']).toMatch(/Origin/);
    });

    it('emits no CORS headers for unlisted origins or non-CORS requests', async () => {
      const unlisted = await request(secApp()).get('/api/data').set('Origin', 'https://evil.test');
      expect(unlisted.headers['access-control-allow-origin']).toBeUndefined();
      const none = await request(secApp()).get('/api/data');
      expect(none.headers['access-control-allow-origin']).toBeUndefined();
    });

    it('short-circuits preflights before auth: 204, no upstream contact, no token needed', async () => {
      const before = upstreamHits;
      const response = await request(secApp())
        .options('/guarded/data')
        .set('Origin', ORIGIN)
        .set('Access-Control-Request-Method', 'GET')
        .set('Access-Control-Request-Headers', 'X-Api-Key');
      expect(response.status).toBe(204);
      expect(response.headers['access-control-allow-origin']).toBe(ORIGIN);
      expect(response.headers['access-control-allow-methods']).toContain('GET');
      expect(response.headers['access-control-allow-headers']).toContain('X-Api-Key');
      expect(upstreamHits).toBe(before); // never reached auth, limiter, or upstream
    });

    it('does not short-circuit preflights from unlisted origins', async () => {
      const response = await request(secApp())
        .options('/guarded/data')
        .set('Origin', 'https://evil.test')
        .set('Access-Control-Request-Method', 'GET');
      expect(response.headers['access-control-allow-origin']).toBeUndefined();
      expect(response.status).not.toBe(204);
    });

    it('omits Allow-Headers when the preflight requests none (no empty header)', async () => {
      const response = await request(secApp())
        .options('/api/data')
        .set('Origin', ORIGIN)
        .set('Access-Control-Request-Method', 'GET')
        .set('Access-Control-Request-Headers', '   ');
      expect(response.status).toBe(204);
      expect(response.headers['access-control-allow-headers']).toBeUndefined();
    });
  });

  describe('IP controls', () => {
    it('denies listed IPs everywhere, including health endpoints', async () => {
      const app = secApp({ IP_DENYLIST: '127.0.0.1' });
      expect((await request(app).get('/health')).status).toBe(403);
      expect((await request(app).get('/api/data')).status).toBe(403);
    });

    it('restricts to the allow-list (CIDR-aware) when set', async () => {
      const denied = secApp({ IP_ALLOWLIST: '10.9.9.9' });
      expect((await request(denied).get('/api/data')).status).toBe(403);
      const allowed = secApp({ IP_ALLOWLIST: '127.0.0.0/8' });
      expect((await request(allowed).get('/api/data')).status).toBe(200);
    });

    it('ignores spoofed X-Forwarded-For by default (trust nothing)', async () => {
      const before = upstreamHits;
      const response = await request(secApp({ IP_DENYLIST: '1.2.3.4' }))
        .get('/api/data')
        .set('X-Forwarded-For', '1.2.3.4');
      expect(response.status).toBe(200); // header ignored: real client is loopback
      expect(upstreamHits).toBeGreaterThan(before);
    });

    it('honors X-Forwarded-For once TRUST_PROXY explicitly allows it', async () => {
      const response = await request(secApp({ IP_DENYLIST: '1.2.3.4', TRUST_PROXY: '1' }))
        .get('/api/data')
        .set('X-Forwarded-For', '1.2.3.4');
      expect(response.status).toBe(403); // now the header IS the client identity
    });
  });

  describe('middleware order pins', () => {
    it('rejects oversized bodies (413) before auth runs (no 401, upstream untouched)', async () => {
      const app = secApp({ BODY_LIMIT: '10b' });
      const before = upstreamHits;
      const response = await request(app)
        .post('/guarded/data')
        .set('Content-Type', 'application/json')
        .send({ padding: 'deliberately larger than ten bytes' });
      expect(response.status).toBe(413);
      expect(upstreamHits).toBe(before);
    });

    it('rejects denied IPs (403) before auth runs (no 401)', async () => {
      const app = secApp({ IP_DENYLIST: '127.0.0.1' });
      const response = await request(app).get('/guarded/data'); // no API key
      expect(response.status).toBe(403);
      expect(response.body).toEqual({ error: { code: 'FORBIDDEN', message: 'Forbidden' } });
    });
  });
});
