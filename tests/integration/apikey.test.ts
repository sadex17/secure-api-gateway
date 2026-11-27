import { generateKeyPairSync, randomBytes } from 'node:crypto';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import jwt from 'jsonwebtoken';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { hashApiKey } from '../../src/auth/apikey.js';
import { createApp } from '../../src/app.js';
import { loadConfig } from '../../src/config/index.js';
import { createLogger } from '../../src/utils/logger.js';

const RAW_KEY = `sk-live-${randomBytes(16).toString('hex')}`;
const RAW_ADMIN = `sk-live-${randomBytes(16).toString('hex')}`;
const RAW_REVOKED = `sk-live-${randomBytes(16).toString('hex')}`;

const { publicKey, privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
const PUBLIC_PEM = publicKey.export({ format: 'pem', type: 'spki' }).toString();
const PRIVATE_PEM = privateKey.export({ format: 'pem', type: 'pkcs8' }).toString();

function apiKeysEnv() {
  return JSON.stringify({
    keys: [
      { id: 'svc-main', hash: hashApiKey(RAW_KEY), scopes: ['read'] },
      { id: 'svc-admin', hash: hashApiKey(RAW_ADMIN), scopes: ['read', 'admin'] },
      { id: 'svc-old', hash: hashApiKey(RAW_REVOKED), scopes: ['read'], revoked: true },
    ],
  });
}

describe('API-key auth integration (local stub upstream)', () => {
  let upstream: http.Server;
  let upstreamPort: number;
  let upstreamHits = 0;

  beforeAll(async () => {
    upstream = http.createServer((req, res) => {
      upstreamHits += 1;
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ proxied: true, url: req.url }));
    });
    await new Promise<void>((resolve) => upstream.listen(0, '127.0.0.1', resolve));
    upstreamPort = (upstream.address() as AddressInfo).port;
  });

  afterAll(async () => {
    await new Promise((resolve, reject) => upstream.close((e) => (e ? reject(e) : resolve(undefined))));
  });

  function keyApp() {
    const config = loadConfig({
      NODE_ENV: 'test',
      ALLOW_PRIVATE_UPSTREAMS: 'true',
      API_KEYS: apiKeysEnv(),
      JWT_ISSUER: 'https://issuer.test',
      JWT_AUDIENCE: 'gateway-test',
      JWT_PUBLIC_KEY: PUBLIC_PEM,
      UPSTREAMS: JSON.stringify({
        routes: [
          { prefix: '/svc', target: `http://127.0.0.1:${upstreamPort}`, auth: 'apikey' },
          { prefix: '/adm', target: `http://127.0.0.1:${upstreamPort}`, auth: { scheme: 'apikey', scopes: ['admin'] } },
          { prefix: '/jwt', target: `http://127.0.0.1:${upstreamPort}`, auth: 'jwt' },
          { prefix: '/open', target: `http://127.0.0.1:${upstreamPort}`, auth: 'none' },
        ],
      }),
    });
    return createApp({ config, logger: createLogger('error') });
  }

  it('leaves explicitly public routes open', async () => {
    const response = await request(keyApp()).get('/open/ping');
    expect(response.status).toBe(200);
    expect(response.body.proxied).toBe(true);
  });

  it('rejects missing keys with 401 and never contacts the upstream', async () => {
    const before = upstreamHits;
    const response = await request(keyApp()).get('/svc/data');
    expect(response.status).toBe(401);
    expect(response.body).toEqual({ error: { code: 'MISSING_CREDENTIALS', message: 'Unauthenticated' } });
    expect(upstreamHits).toBe(before);
  });

  it('rejects unknown keys with 401 and never contacts the upstream', async () => {
    const before = upstreamHits;
    const response = await request(keyApp()).get('/svc/data').set('X-Api-Key', 'sk-live-guessing-is-futile');
    expect(response.status).toBe(401);
    expect(response.body).toEqual({ error: { code: 'INVALID_KEY', message: 'Unauthenticated' } });
    expect(upstreamHits).toBe(before);
  });

  it('rejects revoked keys with 401 (same message, distinct code for operators)', async () => {
    const before = upstreamHits;
    const response = await request(keyApp()).get('/svc/data').set('X-Api-Key', RAW_REVOKED);
    expect(response.status).toBe(401);
    expect(response.body).toEqual({ error: { code: 'KEY_REVOKED', message: 'Unauthenticated' } });
    expect(upstreamHits).toBe(before);
  });

  it('proxies valid keys without leaking key material', async () => {
    const before = upstreamHits;
    const response = await request(keyApp()).get('/svc/data').set('X-Api-Key', RAW_KEY);
    expect(response.status).toBe(200);
    expect(response.body.proxied).toBe(true);
    expect(upstreamHits).toBe(before + 1);
    expect(JSON.stringify(response.body)).not.toContain(RAW_KEY);
  });

  it('denies keys without the required scope with 403', async () => {
    const before = upstreamHits;
    const response = await request(keyApp()).get('/adm/panel').set('X-Api-Key', RAW_KEY);
    expect(response.status).toBe(403);
    expect(response.body).toEqual({ error: { code: 'FORBIDDEN', message: 'Forbidden' } });
    expect(upstreamHits).toBe(before);
  });

  it('allows keys carrying the required scope', async () => {
    const response = await request(keyApp()).get('/adm/panel').set('X-Api-Key', RAW_ADMIN);
    expect(response.status).toBe(200);
  });

  it('JWT routes keep working alongside API-key routes (per-route selection)', async () => {
    const token = jwt.sign({ sub: 'user-1' }, PRIVATE_PEM, {
      algorithm: 'RS256',
      issuer: 'https://issuer.test',
      audience: 'gateway-test',
      expiresIn: '1h',
    });
    const jwtOk = await request(keyApp()).get('/jwt/data').set('Authorization', `Bearer ${token}`);
    expect(jwtOk.status).toBe(200);
    // ...and the JWT route does not accept API keys, nor vice versa.
    const jwtWithKey = await request(keyApp()).get('/jwt/data').set('X-Api-Key', RAW_KEY);
    expect(jwtWithKey.status).toBe(401);
    const svcWithJwt = await request(keyApp()).get('/svc/data').set('Authorization', `Bearer ${token}`);
    expect(svcWithJwt.status).toBe(401);
  });

  it('fails fast when an apikey route has no API_KEYS configured', () => {
    expect(() =>
      loadConfig({
        NODE_ENV: 'test',
        ALLOW_PRIVATE_UPSTREAMS: 'true',
        UPSTREAMS: JSON.stringify({
          routes: [{ prefix: '/svc', target: `http://127.0.0.1:${upstreamPort}`, auth: 'apikey' }],
        }),
      }),
    ).toThrow(/API_KEYS/);
  });

  it('refuses to wire an apikey route without a store (defense in depth)', async () => {
    const { requireAuth } = await import('../../src/middleware/require-auth.js');
    expect(() =>
      requireAuth({ scheme: 'apikey', scopes: [] }, { jwtVerifier: null, apiKeyStore: null }, '/svc'),
    ).toThrow(/no API keys/);
  });

  it('treats whitespace-only keys as missing credentials', async () => {
    const response = await request(keyApp()).get('/svc/data').set('X-Api-Key', '   ');
    expect(response.status).toBe(401);
    expect(response.body.error.code).toBe('MISSING_CREDENTIALS');
  });
});
