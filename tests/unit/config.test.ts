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
