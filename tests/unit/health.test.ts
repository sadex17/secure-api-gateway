import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  createRedisCheck,
  createUpstreamCheck,
  resolveUpstreamPort,
  runChecks,
  type DependencyCheck,
} from '../../src/health/checks.js';

describe('runChecks', () => {
  const ok: DependencyCheck = { name: 'a', check: () => Promise.resolve() };
  const bad: DependencyCheck = {
    name: 'b',
    check: () => Promise.reject(new Error('boom')),
  };

  it('passes when every check passes', async () => {
    const { results, allPass } = await runChecks([ok, ok]);
    expect(allPass).toBe(true);
    expect(results).toEqual({ a: 'pass' });
  });

  it('resolves upstream ports without dialing (pure function)', () => {
    expect(resolveUpstreamPort('http://127.0.0.1:4000')).toBe(4000);
    expect(resolveUpstreamPort('http://example.com')).toBe(80);
    expect(resolveUpstreamPort('https://example.com')).toBe(443);
    expect(resolveUpstreamPort('https://example.com:8443/x')).toBe(8443);
  });

  it('fails slow checks instead of hanging readiness (bounded by timeout)', async () => {
    const hanging: DependencyCheck = { name: 'slow', check: () => new Promise<void>(() => {}) };
    const started = Date.now();
    const { results, allPass } = await runChecks([hanging]);
    expect(allPass).toBe(false);
    expect(results).toEqual({ slow: 'fail' });
    // Bounded: fails near the 2s check timeout, never hangs the suite.
    expect(Date.now() - started).toBeLessThan(15_000);
  });

  it('handles non-Error check failures without crashing', async () => {
    const throwing: DependencyCheck = {
      name: 'weird',
      check: () => Promise.reject('string failure'),
    };
    const logger = { warn: vi.fn() };
    const { results, allPass } = await runChecks([throwing], logger);
    expect(allPass).toBe(false);
    expect(results).toEqual({ weird: 'fail' });
    expect(logger.warn.mock.calls[0]?.[0]).toMatchObject({ check: 'weird', reason: 'string failure' });
  });

  it('fails throwing checks and logs the reason server-side', async () => {
    const logger = { warn: vi.fn() };
    const { results, allPass } = await runChecks([ok, bad], logger);
    expect(allPass).toBe(false);
    expect(results).toEqual({ a: 'pass', b: 'fail' });
    expect(logger.warn).toHaveBeenCalledTimes(1);
    expect(logger.warn.mock.calls[0]?.[0]).toMatchObject({ check: 'b' });
  });
});

describe('createRedisCheck', () => {
  it('passes on PONG', async () => {
    const { results } = await runChecks([createRedisCheck({ ping: () => Promise.resolve('PONG') })]);
    expect(results).toEqual({ redis: 'pass' });
  });

  it.each([
    ['rejection', () => Promise.reject(new Error('down'))],
    ['wrong reply', () => Promise.resolve('BOGUS')],
  ])('fails on %s', async (_label, ping) => {
    const { results, allPass } = await runChecks([createRedisCheck({ ping: ping as () => Promise<string> })]);
    expect(allPass).toBe(false);
    expect(results).toEqual({ redis: 'fail' });
  });
});

describe('createUpstreamCheck (real TCP, loopback stubs only)', () => {
  let stub: http.Server;
  let stubPort: number;
  let closedPort: number;

  beforeAll(async () => {
    stub = http.createServer((_req, res) => {
      res.writeHead(200);
      res.end();
    });
    await new Promise<void>((resolve) => stub.listen(0, '127.0.0.1', resolve));
    stubPort = (stub.address() as AddressInfo).port;
    const temp = http.createServer();
    await new Promise<void>((resolve) => temp.listen(0, '127.0.0.1', resolve));
    closedPort = (temp.address() as AddressInfo).port;
    await new Promise<void>((resolve, reject) => temp.close((e) => (e ? reject(e) : resolve(undefined))));
  });

  afterAll(async () => {
    await new Promise<void>((resolve, reject) => stub.close((e) => (e ? reject(e) : resolve(undefined))));
  });

  it('passes when the target accepts TCP', async () => {
    const { allPass } = await runChecks([createUpstreamCheck([`http://127.0.0.1:${stubPort}`])]);
    expect(allPass).toBe(true);
  });

  it('fails when the target refuses', async () => {
    const { results, allPass } = await runChecks([createUpstreamCheck([`http://127.0.0.1:${closedPort}`])]);
    expect(allPass).toBe(false);
    expect(results).toEqual({ upstreams: 'fail' });
  });

  it('aggregates: one failing target fails the single upstreams check', async () => {
    const { allPass } = await runChecks([
      createUpstreamCheck([`http://127.0.0.1:${stubPort}`, `http://127.0.0.1:${closedPort}`]),
    ]);
    expect(allPass).toBe(false);
  });
});
