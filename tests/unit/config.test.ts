import { createHash, generateKeyPairSync } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { loadConfig, parseTrustProxy } from '../../src/config/index.js';

describe('loadConfig', () => {
  it('applies development defaults for an empty environment', () => {
    const config = loadConfig({});
    expect(config).toMatchObject({
      env: 'development',
      port: 3000,
      logLevel: 'info',
      trustProxy: '',
      bodyLimit: '1mb',
      upstreamTimeoutMs: 10_000,
      shutdownTimeoutMs: 10_000,
    });
  });

  it('accepts a fully specified valid environment', () => {
    const config = loadConfig({
      NODE_ENV: 'production',
      PORT: '8080',
      LOG_LEVEL: 'warn',
      TRUST_PROXY: '1',
      BODY_LIMIT: '500kb',
      UPSTREAM_TIMEOUT_MS: '5000',
      SHUTDOWN_TIMEOUT_MS: '15000',
    });
    expect(config.port).toBe(8080);
    expect(config.env).toBe('production');
    expect(config.logLevel).toBe('warn');
    expect(config.trustProxy).toBe('1');
    expect(config.bodyLimit).toBe('500kb');
    expect(config.upstreamTimeoutMs).toBe(5000);
    expect(config.shutdownTimeoutMs).toBe(15_000);
  });

  it('returns a frozen object so config cannot be mutated at runtime', () => {
    expect(Object.isFrozen(loadConfig({}))).toBe(true);
  });

  it.each([['0'], ['65536'], ['abc'], [''], ['3.5'], ['-1']])(
    'rejects invalid PORT=%s by naming the variable',
    (port) => {
      expect(() => loadConfig({ PORT: port })).toThrow(/PORT/);
    },
  );

  it('rejects an unknown LOG_LEVEL by naming the variable', () => {
    expect(() => loadConfig({ LOG_LEVEL: 'verbose' })).toThrow(/LOG_LEVEL/);
  });

  it('rejects an unknown NODE_ENV by naming the variable', () => {
    expect(() => loadConfig({ NODE_ENV: 'staging' })).toThrow(/NODE_ENV/);
  });

  it.each([['huge'], ['-5'], ['1mbFoo'], ['mb']])('rejects invalid BODY_LIMIT=%s', (limit) => {
    expect(() => loadConfig({ BODY_LIMIT: limit })).toThrow(/BODY_LIMIT/);
  });

  it.each([['UPSTREAM_TIMEOUT_MS', '0'], ['UPSTREAM_TIMEOUT_MS', '-1'], ['UPSTREAM_TIMEOUT_MS', 'fast'], ['SHUTDOWN_TIMEOUT_MS', '0']])(
    'rejects invalid %s=%s',
    (name, value) => {
      expect(() => loadConfig({ [name]: value })).toThrow(new RegExp(name));
    },
  );
});

describe('loadConfig UPSTREAMS route table', () => {
  const publicTarget = 'http://203.0.113.10:4000';

  it('defaults to an empty route table when UPSTREAMS is unset', () => {
    expect(loadConfig({}).upstreams).toEqual([]);
    expect(loadConfig({}).allowPrivateUpstreams).toBe(false);
  });

  it('parses a multi-route table with per-route defaults', () => {
    const config = loadConfig({
      UPSTREAMS: JSON.stringify({
        routes: [
          { prefix: '/api', target: 'https://example.com/api/v1' },
          { prefix: '/legacy', target: publicTarget, stripPrefix: false, timeoutMs: 2000 },
        ],
      }),
    });
    expect(config.upstreams).toHaveLength(2);
    expect(config.upstreams[0]).toMatchObject({
      prefix: '/api',
      target: 'https://example.com', // normalized to origin: path dropped
      stripPrefix: true,
      timeoutMs: 10_000, // falls back to UPSTREAM_TIMEOUT_MS
    });
    expect(config.upstreams[1]).toMatchObject({
      prefix: '/legacy',
      target: publicTarget,
      stripPrefix: false,
      timeoutMs: 2000,
    });
  });

  it('normalizes trailing slashes so "/api/" and "/api" behave identically', () => {
    const config = loadConfig({
      UPSTREAMS: JSON.stringify({ routes: [{ prefix: '/api/', target: publicTarget }] }),
    });
    expect(config.upstreams[0]?.prefix).toBe('/api');
  });

  it.each([['not json'], ['[]'], ['{"routes":[]}'], ['{"routes":{}}'], ['{"nope":1}']])(
    'rejects malformed UPSTREAMS=%s by naming the variable',
    (raw) => {
      expect(() => loadConfig({ UPSTREAMS: raw })).toThrow(/UPSTREAMS/);
    },
  );

  it('rejects routes with bad prefix, scheme, credentials, or duplicates', () => {
    const bad: unknown[] = [
      { prefix: 'api', target: publicTarget }, // missing leading slash
      { prefix: '/api', target: 'ftp://example.com' },
      { prefix: '/api', target: 'http://user:pass@example.com' },
      { prefix: '/api', target: 'not-a-url' },
      { prefix: '/api', target: publicTarget },
      { prefix: '/api', target: 'http://203.0.113.11:4000' }, // duplicate prefix
    ];
    expect(() => loadConfig({ UPSTREAMS: JSON.stringify({ routes: bad }) })).toThrow(/UPSTREAMS/);
  });

  it.each([
    ['loopback', 'http://127.0.0.1:4000'],
    ['localhost name', 'http://localhost:4000'],
    ['private 10/8', 'http://10.1.2.3:4000'],
    ['private 192.168/16', 'http://192.168.1.1:4000'],
    ['link-local/metadata', 'http://169.254.169.254/'],
    ['ipv6 loopback', 'http://[::1]:4000'],
  ])('blocks %s targets by default (SSRF layer 1)', (_label, target) => {
    expect(() =>
      loadConfig({ UPSTREAMS: JSON.stringify({ routes: [{ prefix: '/api', target }] }) }),
    ).toThrow(/UPSTREAMS/);
  });

  it('permits private targets only with the explicit dev override', () => {
    const config = loadConfig({
      ALLOW_PRIVATE_UPSTREAMS: 'true',
      UPSTREAMS: JSON.stringify({ routes: [{ prefix: '/api', target: 'http://127.0.0.1:4000' }] }),
    });
    expect(config.allowPrivateUpstreams).toBe(true);
    expect(config.upstreams[0]?.target).toBe('http://127.0.0.1:4000');
  });

  it('treats ALLOW_PRIVATE_UPSTREAMS strictly: only "true" (any case) opts in', () => {
    expect(loadConfig({ ALLOW_PRIVATE_UPSTREAMS: '1' }).allowPrivateUpstreams).toBe(false);
    expect(loadConfig({ ALLOW_PRIVATE_UPSTREAMS: 'yes' }).allowPrivateUpstreams).toBe(false);
    expect(loadConfig({ ALLOW_PRIVATE_UPSTREAMS: 'TRUE' }).allowPrivateUpstreams).toBe(true);
  });
});

describe('parseTrustProxy', () => {
  it('trusts nothing by default (secure default against header spoofing)', () => {
    expect(parseTrustProxy('')).toBe(false);
    expect(parseTrustProxy('   ')).toBe(false);
    expect(parseTrustProxy('false')).toBe(false);
  });

  it('converts hop counts to numbers for single-LB topologies', () => {
    expect(parseTrustProxy('1')).toBe(1);
  });

  it('passes Express subnet/name syntax through untouched', () => {
    expect(parseTrustProxy('loopback')).toBe('loopback');
    expect(parseTrustProxy('10.0.0.0/8')).toBe('10.0.0.0/8');
  });
});

describe('loadConfig route auth + JWT settings', () => {
  const publicTarget = 'http://203.0.113.10:4000';
  const { publicKey: testPublicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const TEST_PUBLIC_PEM: string = testPublicKey.export({ format: 'pem', type: 'spki' });

  function jwtEnv(extra: NodeJS.ProcessEnv = {}): NodeJS.ProcessEnv {
    return {
      JWT_ISSUER: 'https://issuer.test',
      JWT_AUDIENCE: 'gateway-test',
      JWT_PUBLIC_KEY: TEST_PUBLIC_PEM,
      ...extra,
    };
  }

  it('defaults routes to public and ignores JWT_* when no route needs JWT', () => {
    const config = loadConfig({
      UPSTREAMS: JSON.stringify({ routes: [{ prefix: '/api', target: publicTarget }] }),
      JWT_ISSUER: 'garbage that would otherwise fail',
    });
    expect(config.upstreams[0]?.auth).toEqual({ scheme: 'none' });
    expect(config.jwt).toBeNull();
  });

  it.each([[undefined], ['none']])('treats auth=%s as public', (auth) => {
    const route: Record<string, unknown> = { prefix: '/api', target: publicTarget };
    if (auth !== undefined) {
      route['auth'] = auth;
    }
    const config = loadConfig({ UPSTREAMS: JSON.stringify({ routes: [route] }) });
    expect(config.upstreams[0]?.auth).toEqual({ scheme: 'none' });
  });

  it('parses jwt shorthand and scoped object policies', () => {
    const config = loadConfig({
      ...jwtEnv(),
      UPSTREAMS: JSON.stringify({
        routes: [
          { prefix: '/a', target: publicTarget, auth: 'jwt' },
          { prefix: '/b', target: publicTarget, auth: { scheme: 'jwt', scopes: ['admin', 'read'] } },
        ],
      }),
    });
    expect(config.upstreams[0]?.auth).toEqual({ scheme: 'jwt', scopes: [] });
    expect(config.upstreams[1]?.auth).toEqual({ scheme: 'jwt', scopes: ['admin', 'read'] });
  });

  it.each([
    ['unknown scheme string', 'oauth2'],
    ['unknown scheme object', { scheme: 'oauth2' }],
    ['numeric', 42],
    ['scopes not an array', { scheme: 'jwt', scopes: 'admin' }],
    ['empty scope string', { scheme: 'jwt', scopes: [''] }],
  ])('rejects auth policy %s (typos must never mean public)', (_label, auth) => {
    expect(() =>
      loadConfig({
        UPSTREAMS: JSON.stringify({ routes: [{ prefix: '/api', target: publicTarget, auth }] }),
      }),
    ).toThrow(/UPSTREAMS/);
  });

  it('requires issuer, audience, and a key source when JWT is needed', () => {
    const route = JSON.stringify({ routes: [{ prefix: '/api', target: publicTarget, auth: 'jwt' }] });
    expect(() => loadConfig({ UPSTREAMS: route })).toThrow(/JWT_ISSUER/);
    expect(() => loadConfig({ UPSTREAMS: route, JWT_ISSUER: 'https://i.test' })).toThrow(/JWT_AUDIENCE/);
    expect(() =>
      loadConfig({ UPSTREAMS: route, JWT_ISSUER: 'https://i.test', JWT_AUDIENCE: 'g' }),
    ).toThrow(/JWT_JWKS_URI|JWT_PUBLIC_KEY/);
  });

  it('rejects symmetric algorithms by design', () => {
    expect(() =>
      loadConfig({
        ...jwtEnv({ JWT_ALGORITHMS: 'HS256' }),
        UPSTREAMS: JSON.stringify({ routes: [{ prefix: '/api', target: publicTarget, auth: 'jwt' }] }),
      }),
    ).toThrow(/JWT_ALGORITHMS/);
  });

  it('accepts an allow-listed algorithm set and custom skew', () => {
    const { publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
    const pem: string = publicKey.export({ format: 'pem', type: 'spki' }).replace(/\n/g, '\\n');
    const config = loadConfig({
      JWT_ISSUER: 'https://i.test',
      JWT_AUDIENCE: 'g',
      JWT_ALGORITHMS: 'rs256, es256',
      JWT_CLOCK_SKEW_SECONDS: '10',
      JWT_PUBLIC_KEY: pem,
      UPSTREAMS: JSON.stringify({ routes: [{ prefix: '/api', target: publicTarget, auth: 'jwt' }] }),
    });
    expect(config.jwt?.algorithms).toEqual(['RS256', 'ES256']);
    expect(config.jwt?.clockSkewSeconds).toBe(10);
  });

  it('requires https JWKS except in local dev', () => {
    expect(() =>
      loadConfig({
        JWT_ISSUER: 'https://i.test',
        JWT_AUDIENCE: 'g',
        JWT_JWKS_URI: 'http://auth.example.com/.well-known/jwks.json',
        UPSTREAMS: JSON.stringify({ routes: [{ prefix: '/api', target: publicTarget, auth: 'jwt' }] }),
      }),
    ).toThrow(/https/);
    expect(() =>
      loadConfig({
        ALLOW_PRIVATE_UPSTREAMS: 'true',
        JWT_ISSUER: 'https://i.test',
        JWT_AUDIENCE: 'g',
        JWT_JWKS_URI: 'http://127.0.0.1:4444/.well-known/jwks.json',
        UPSTREAMS: JSON.stringify({ routes: [{ prefix: '/api', target: publicTarget, auth: 'jwt' }] }),
      }),
    ).not.toThrow();
  });
});

describe('loadConfig API_KEYS', () => {
  const publicTarget = 'http://203.0.113.10:4000';
  const goodHash = `sha256:${createHash('sha256').update('sk-real-key', 'utf8').digest('hex')}`;

  function routeWith(auth: unknown) {
    return JSON.stringify({ routes: [{ prefix: '/svc', target: publicTarget, auth }] });
  }

  it('ignores API_KEYS when no route uses API keys', () => {
    const config = loadConfig({
      UPSTREAMS: JSON.stringify({ routes: [{ prefix: '/api', target: publicTarget }] }),
      API_KEYS: 'garbage that would otherwise fail',
    });
    expect(config.apiKeys).toBeNull();
  });

  it('parses apikey shorthand and scoped object policies', () => {
    const config = loadConfig({
      API_KEYS: JSON.stringify({ keys: [{ id: 'a', hash: goodHash }] }),
      UPSTREAMS: JSON.stringify({
        routes: [
          { prefix: '/a', target: publicTarget, auth: 'apikey' },
          { prefix: '/b', target: publicTarget, auth: { scheme: 'apikey', scopes: ['admin'] } },
        ],
      }),
    });
    expect(config.upstreams[0]?.auth).toEqual({ scheme: 'apikey', scopes: [] });
    expect(config.upstreams[1]?.auth).toEqual({ scheme: 'apikey', scopes: ['admin'] });
    expect(config.apiKeys).toEqual([{ id: 'a', hash: goodHash, scopes: [], revoked: false }]);
  });

  it('requires API_KEYS when a route uses API keys', () => {
    expect(() => loadConfig({ UPSTREAMS: routeWith('apikey') })).toThrow(/API_KEYS/);
  });

  it.each([
    ['not json', 'not-json'],
    ['missing keys array', '{"nope":[]}'],
    ['empty keys', '{"keys":[]}'],
    ['missing hash', '{"keys":[{"id":"a"}]}'],
    ['raw key instead of hash', '{"keys":[{"id":"a","hash":"sk-plaintext"}]}'],
    ['truncated hash', '{"keys":[{"id":"a","hash":"sha256:abc"}]}'],
    ['uppercase hex', '{"keys":[{"id":"a","hash":"SHA256:AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA"}]}'],
    ['missing id', `{"keys":[{"hash":"${'x'}"}]}`],
  ])('rejects %s', (_label, raw) => {
    const body = raw === `{"keys":[{"hash":"${'x'}"}]}` ? `{"keys":[{"hash":"${goodHash}"}]}` : raw;
    expect(() =>
      loadConfig({ API_KEYS: body, UPSTREAMS: routeWith('apikey') }),
    ).toThrow(/API_KEYS/);
  });

  it('rejects duplicate key ids', () => {
    expect(() =>
      loadConfig({
        API_KEYS: JSON.stringify({
          keys: [
            { id: 'dup', hash: goodHash },
            { id: 'dup', hash: goodHash },
          ],
        }),
        UPSTREAMS: routeWith('apikey'),
      }),
    ).toThrow(/duplicate id/);
  });

  it('parses scopes and revoked flags', () => {
    const config = loadConfig({
      API_KEYS: JSON.stringify({
        keys: [{ id: 'r', hash: goodHash, scopes: ['read'], revoked: true }],
      }),
      UPSTREAMS: routeWith('apikey'),
    });
    expect(config.apiKeys).toEqual([{ id: 'r', hash: goodHash, scopes: ['read'], revoked: true }]);
  });
});

describe('loadConfig rate limiting', () => {
  const publicTarget = 'http://203.0.113.10:4000';
  const limited = (ratelimit: unknown) =>
    JSON.stringify({ routes: [{ prefix: '/api', target: publicTarget, ratelimit }] });

  it('defaults routes to unlimited and ignores REDIS_URL', () => {
    const config = loadConfig({
      UPSTREAMS: JSON.stringify({ routes: [{ prefix: '/api', target: publicTarget }] }),
      REDIS_URL: 'garbage that would otherwise fail',
    });
    expect(config.upstreams[0]?.rateLimit).toBeNull();
    expect(config.redisUrl).toBeNull();
    expect(config.rateLimitOnError).toBe('fail-open');
  });

  it('parses a full rate-limit policy', () => {
    const config = loadConfig({
      REDIS_URL: 'redis://localhost:6379',
      RATELIMIT_ON_ERROR: 'fail-closed',
      UPSTREAMS: limited({ windowMs: 60_000, max: 100, keyBy: 'principal' }),
    });
    expect(config.upstreams[0]?.rateLimit).toEqual({ windowMs: 60_000, max: 100, keyBy: 'principal' });
    expect(config.redisUrl).toBe('redis://localhost:6379');
    expect(config.rateLimitOnError).toBe('fail-closed');
  });

  it('defaults keyBy to ip', () => {
    const config = loadConfig({
      REDIS_URL: 'redis://localhost:6379',
      UPSTREAMS: limited({ windowMs: 1000, max: 5 }),
    });
    expect(config.upstreams[0]?.rateLimit?.keyBy).toBe('ip');
  });

  it.each([
    ['non-object', 'fast'],
    ['missing windowMs', { max: 5 }],
    ['zero windowMs', { windowMs: 0, max: 5 }],
    ['missing max', { windowMs: 1000 }],
    ['zero max', { windowMs: 1000, max: 0 }],
    ['bad keyBy', { windowMs: 1000, max: 5, keyBy: 'user' }],
  ])('rejects ratelimit policy %s', (_label, ratelimit) => {
    expect(() =>
      loadConfig({ REDIS_URL: 'redis://localhost:6379', UPSTREAMS: limited(ratelimit) }),
    ).toThrow(/UPSTREAMS/);
  });

  it('requires REDIS_URL when a route is limited', () => {
    expect(() => loadConfig({ UPSTREAMS: limited({ windowMs: 1000, max: 5 }) })).toThrow(/REDIS_URL/);
    expect(() =>
      loadConfig({ REDIS_URL: 'http://localhost:6379', UPSTREAMS: limited({ windowMs: 1000, max: 5 }) }),
    ).toThrow(/REDIS_URL/);
  });

  it('rejects unknown RATELIMIT_ON_ERROR values', () => {
    expect(() =>
      loadConfig({
        REDIS_URL: 'redis://localhost:6379',
        RATELIMIT_ON_ERROR: 'sometimes',
        UPSTREAMS: limited({ windowMs: 1000, max: 5 }),
      }),
    ).toThrow(/RATELIMIT_ON_ERROR/);
  });
});

describe('loadConfig CORS, IP controls, and trust proxy', () => {
  it('defaults to no CORS, no IP restrictions, and no trusted proxies', () => {
    const config = loadConfig({});
    expect(config.corsOrigins).toEqual([]);
    expect(config.ipAllowlist).toEqual([]);
    expect(config.ipDenylist).toEqual([]);
  });

  it('parses and normalizes CORS origins', () => {
    const config = loadConfig({ CORS_ORIGINS: 'https://app.example.com, https://b.test:3000/' });
    expect(config.corsOrigins).toEqual(['https://app.example.com', 'https://b.test:3000']);
  });

  it.each([
    ['not a url', 'not-a-url'],
    ['wildcard', '*'],
    ['with path', 'https://app.example.com/api'],
    ['with credentials', 'https://user@app.example.com'],
    ['non-http scheme', 'ftp://files.example.com'],
  ])('rejects CORS origin %s', (_label, origin) => {
    expect(() => loadConfig({ CORS_ORIGINS: origin })).toThrow(/CORS_ORIGINS/);
  });

  it('parses IP lists, dropping harmless empty segments', () => {
    const config = loadConfig({ IP_ALLOWLIST: '10.0.0.1, 192.168.0.0/24,', IP_DENYLIST: '::1' });
    expect(config.ipAllowlist).toEqual(['10.0.0.1', '192.168.0.0/24']);
    expect(config.ipDenylist).toEqual(['::1']);
  });

  it.each([
    ['garbage', 'nope'],
    ['bad octet', '999.1.1.1'],
    ['bad mask', '10.0.0.0/33'],
    ['ipv6 CIDR', 'fe80::/10'],
  ])('rejects IP entry %s', (_label, entry) => {
    expect(() => loadConfig({ IP_ALLOWLIST: entry })).toThrow(/IP_ALLOWLIST/);
    expect(() => loadConfig({ IP_DENYLIST: entry })).toThrow(/IP_DENYLIST/);
  });

  it.each([['hop count', '1'], ['names', 'loopback, 10.0.0.0/8'], ['false', 'false'], ['empty', '']])(
    'accepts TRUST_PROXY %s',
    (_label, value) => {
      expect(() => loadConfig({ TRUST_PROXY: value })).not.toThrow();
    },
  );

  it.each([
    ['quoted', '"1"'],
    ['semicolon', '1; rm -rf'],
    ['injection', '1, evil"; drop'],
  ])('rejects TRUST_PROXY %s (fail fast on typos, never trust wrong hops)', (_label, value) => {
    expect(() => loadConfig({ TRUST_PROXY: value })).toThrow(/TRUST_PROXY/);
  });
});

describe('loadConfig API key record validation', () => {
  const publicTarget = 'http://203.0.113.10:4000';
  const route = JSON.stringify({ routes: [{ prefix: '/svc', target: publicTarget, auth: 'apikey' }] });
  const goodHash = `sha256:${createHash('sha256').update('sk-real-key', 'utf8').digest('hex')}`;
  const keys = (k: unknown) => JSON.stringify({ keys: k });

  it.each([
    ['scopes not an array', [{ id: 'a', hash: goodHash, scopes: 'admin' }]],
    ['empty scope string', [{ id: 'a', hash: goodHash, scopes: [''] }]],
    ['non-string scope', [{ id: 'a', hash: goodHash, scopes: [42] }]],
    ['non-boolean revoked', [{ id: 'a', hash: goodHash, revoked: 'yes' }]],
    ['missing id', [{ hash: goodHash }]],
    ['empty id', [{ id: '  ', hash: goodHash }]],
    ['non-object entry', ['nope']],
  ])('rejects %s', (_label, k) => {
    expect(() => loadConfig({ API_KEYS: keys(k), UPSTREAMS: route })).toThrow(/API_KEYS/);
  });
});

describe('loadConfig JWT key source validation', () => {
  const publicTarget = 'http://203.0.113.10:4000';
  const route = JSON.stringify({ routes: [{ prefix: '/api', target: publicTarget, auth: 'jwt' }] });
  const base = { JWT_ISSUER: 'https://issuer.test', JWT_AUDIENCE: 'gateway-test' };

  it('rejects unparsable PEM public keys at boot (not on first request)', () => {
    expect(() => loadConfig({ ...base, JWT_PUBLIC_KEY: 'not-a-pem', UPSTREAMS: route })).toThrow(/parseable PEM/);
  });

  it('rejects non-numeric clock skew', () => {
    expect(() =>
      loadConfig({ ...base, JWT_PUBLIC_KEY: 'x', JWT_CLOCK_SKEW_SECONDS: 'soon', UPSTREAMS: route }),
    ).toThrow(/JWT_CLOCK_SKEW_SECONDS/);
  });

  it('rejects malformed JWKS URIs', () => {
    expect(() => loadConfig({ ...base, JWT_JWKS_URI: 'not a url', UPSTREAMS: route })).toThrow(/JWT_JWKS_URI/);
  });

  it('rejects private JWKS hosts without the dev override', () => {
    expect(() =>
      loadConfig({ ...base, JWT_JWKS_URI: 'https://169.254.169.254/jwks.json', UPSTREAMS: route }),
    ).toThrow(/private address/);
  });
});

describe('loadConfig remaining validation branches', () => {
  const publicTarget = 'http://203.0.113.10:4000';

  it('rejects unparsable REDIS_URL when rate limiting is used', () => {
    expect(() =>
      loadConfig({
        REDIS_URL: '::::',
        UPSTREAMS: JSON.stringify({ routes: [{ prefix: '/api', target: publicTarget, ratelimit: { windowMs: 1000, max: 5 } }] }),
      }),
    ).toThrow(/REDIS_URL/);
  });

  it('parses the jwt shorthand string policy', () => {
    const { publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
    const pem = publicKey.export({ format: 'pem', type: 'spki' }).toString();
    const config = loadConfig({
      JWT_ISSUER: 'https://issuer.test',
      JWT_AUDIENCE: 'gateway-test',
      JWT_PUBLIC_KEY: pem,
      UPSTREAMS: JSON.stringify({ routes: [{ prefix: '/api', target: publicTarget, auth: 'jwt' }] }),
    });
    expect(config.upstreams[0]?.auth).toEqual({ scheme: 'jwt', scopes: [] });
  });

  it('rejects duplicate route prefixes in a dedicated table', () => {
    expect(() =>
      loadConfig({
        UPSTREAMS: JSON.stringify({
          routes: [
            { prefix: '/api', target: publicTarget },
            { prefix: '/api', target: 'http://203.0.113.11:4000' },
          ],
        }),
      }),
    ).toThrow(/duplicate prefix/);
  });
});
