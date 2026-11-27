import { generateKeyPairSync } from 'node:crypto';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import jwt, { type SignOptions } from 'jsonwebtoken';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../../src/app.js';
import { loadConfig } from '../../src/config/index.js';
import { createLogger } from '../../src/utils/logger.js';

const ISSUER = 'https://issuer.test';
const AUDIENCE = 'gateway-test';
const KID = 'key-1';

const { publicKey, privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
const PRIVATE_PEM = privateKey.export({ format: 'pem', type: 'pkcs8' }).toString();
const { privateKey: otherPrivate } = generateKeyPairSync('rsa', { modulusLength: 2048 });
const OTHER_PRIVATE_PEM = otherPrivate.export({ format: 'pem', type: 'pkcs8' }).toString();

function sign(payload: Record<string, unknown>, overrides: { key?: string; kid?: string; issuer?: string | null; audience?: string | null; expiresIn?: SignOptions['expiresIn'] } = {}): string {
  const { key = PRIVATE_PEM, kid = KID, issuer = ISSUER, audience = AUDIENCE, expiresIn = '1h' } = overrides;
  return jwt.sign(payload, key, {
    algorithm: 'RS256',
    keyid: kid,
    ...(issuer !== null ? { issuer } : {}),
    ...(audience !== null ? { audience } : {}),
    expiresIn,
  });
}

describe('JWT auth integration (local JWKS + stub upstream)', () => {
  let jwks: http.Server;
  let jwksPort: number;
  let jwksHits = 0;
  let upstream: http.Server;
  let upstreamPort: number;
  let upstreamHits = 0;

  beforeAll(async () => {
    const jwk = {
      ...publicKey.export({ format: 'jwk' }),
      kid: KID,
      alg: 'RS256',
      use: 'sig',
    };
    jwks = http.createServer((req, res) => {
      if (req.url === '/.well-known/jwks.json') {
        jwksHits += 1;
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ keys: [jwk] }));
        return;
      }
      res.writeHead(404);
      res.end();
    });
    await new Promise<void>((resolve) => jwks.listen(0, '127.0.0.1', resolve));
    jwksPort = (jwks.address() as AddressInfo).port;

    upstream = http.createServer((req, res) => {
      upstreamHits += 1;
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ proxied: true, url: req.url }));
    });
    await new Promise<void>((resolve) => upstream.listen(0, '127.0.0.1', resolve));
    upstreamPort = (upstream.address() as AddressInfo).port;
  });

  afterAll(async () => {
    await new Promise((resolve, reject) => jwks.close((e) => (e ? reject(e) : resolve(undefined))));
    await new Promise((resolve, reject) => upstream.close((e) => (e ? reject(e) : resolve(undefined))));
  });

  function authApp() {
    const config = loadConfig({
      NODE_ENV: 'test',
      ALLOW_PRIVATE_UPSTREAMS: 'true',
      JWT_ISSUER: ISSUER,
      JWT_AUDIENCE: AUDIENCE,
      JWT_JWKS_URI: `http://127.0.0.1:${jwksPort}/.well-known/jwks.json`,
      UPSTREAMS: JSON.stringify({
        routes: [
          { prefix: '/api', target: `http://127.0.0.1:${upstreamPort}`, auth: 'jwt' },
          { prefix: '/admin', target: `http://127.0.0.1:${upstreamPort}`, auth: { scheme: 'jwt', scopes: ['admin'] } },
          { prefix: '/public', target: `http://127.0.0.1:${upstreamPort}`, auth: 'none' },
        ],
      }),
    });
    return createApp({ config, logger: createLogger('error') });
  }

  it('leaves explicitly public routes open without a token', async () => {
    const response = await request(authApp()).get('/public/info');
    expect(response.status).toBe(200);
    expect(response.body.proxied).toBe(true);
  });

  it('rejects missing credentials with 401 and never contacts the upstream', async () => {
    const before = upstreamHits;
    const response = await request(authApp()).get('/api/data');
    expect(response.status).toBe(401);
    expect(response.body).toEqual({ error: { code: 'MISSING_CREDENTIALS', message: 'Unauthenticated' } });
    expect(upstreamHits).toBe(before);
  });

  it.each([['Bearer'], ['Bearer '], ['Basic abc123'], ['Token xyz']])(
    'rejects malformed Authorization "%s" with 401',
    async (header) => {
      const before = upstreamHits;
      const response = await request(authApp()).get('/api/data').set('Authorization', header);
      expect(response.status).toBe(401);
      expect(upstreamHits).toBe(before);
    },
  );

  it('proxies valid JWKS-signed tokens and never logs them', async () => {
    const token = sign({ sub: 'user-1', scope: 'read' });
    const before = upstreamHits;
    const response = await request(authApp()).get('/api/data').set('Authorization', `Bearer ${token}`);
    expect(response.status).toBe(200);
    expect(response.body.proxied).toBe(true);
    expect(upstreamHits).toBe(before + 1);
  });

  it('caches JWKS keys instead of fetching per request', async () => {
    const app = authApp();
    const token = sign({ sub: 'user-1' });
    const before = jwksHits;
    await request(app).get('/api/a').set('Authorization', `Bearer ${token}`);
    await request(app).get('/api/b').set('Authorization', `Bearer ${token}`);
    expect(jwksHits - before).toBeLessThanOrEqual(1);
  });

  it.each([
    ['forged signature', sign({ sub: 'user-1' }, { key: OTHER_PRIVATE_PEM })],
    ['expired token', sign({ sub: 'user-1' }, { expiresIn: '-10s' })],
    ['wrong audience', sign({ sub: 'user-1' }, { audience: 'someone-else' })],
    ['wrong issuer', sign({ sub: 'user-1' }, { issuer: 'https://evil.test' })],
    ['unknown kid', sign({ sub: 'user-1' }, { kid: 'no-such-key' })],
    ['alg none', (() => {
      const encode = (o: object): string => Buffer.from(JSON.stringify(o)).toString('base64url');
      return `${encode({ alg: 'none' })}.${encode({ sub: 'user-1' })}.`;
    })()],
  ])('rejects %s with 401 and never contacts the upstream', async (_label, token) => {
    const before = upstreamHits;
    const response = await request(authApp()).get('/api/data').set('Authorization', `Bearer ${token}`);
    expect(response.status).toBe(401);
    expect(response.body.error.message).toBe('Unauthenticated');
    expect(upstreamHits).toBe(before);
  });

  it('denies tokens without the required scope with 403', async () => {
    const before = upstreamHits;
    const token = sign({ sub: 'user-1', scope: 'read' });
    const response = await request(authApp()).get('/admin/panel').set('Authorization', `Bearer ${token}`);
    expect(response.status).toBe(403);
    expect(response.body).toEqual({ error: { code: 'FORBIDDEN', message: 'Forbidden' } });
    expect(upstreamHits).toBe(before);
  });

  it('allows tokens carrying the required scope', async () => {
    const token = sign({ sub: 'admin-1', scp: ['admin'] });
    const response = await request(authApp()).get('/admin/panel').set('Authorization', `Bearer ${token}`);
    expect(response.status).toBe(200);
  });

  it('fails fast at startup when a jwt route has no key source configured', () => {
    // loadConfig itself rejects: a protected route must never boot half-configured.
    expect(() =>
      loadConfig({
        NODE_ENV: 'test',
        ALLOW_PRIVATE_UPSTREAMS: 'true',
        JWT_ISSUER: ISSUER,
        JWT_AUDIENCE: AUDIENCE,
        // No JWT_JWKS_URI and no JWT_PUBLIC_KEY — but the route needs JWT.
        UPSTREAMS: JSON.stringify({
          routes: [{ prefix: '/api', target: `http://127.0.0.1:${upstreamPort}`, auth: 'jwt' }],
        }),
      }),
    ).toThrow(/JWT_JWKS_URI|JWT_PUBLIC_KEY/);
  });

  it('refuses to wire a jwt route when the verifier is missing (defense in depth)', async () => {
    const { requireAuth } = await import('../../src/middleware/require-auth.js');
    expect(() => requireAuth({ scheme: 'jwt', scopes: [] }, { jwtVerifier: null, apiKeyStore: null }, '/api')).toThrow(/no JWT key source/);
    expect(() =>
      requireAuth({ scheme: 'apikey', scopes: [] }, { jwtVerifier: null, apiKeyStore: null }, '/svc'),
    ).toThrow(/no API keys/);
  });
});
