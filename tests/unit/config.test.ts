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
