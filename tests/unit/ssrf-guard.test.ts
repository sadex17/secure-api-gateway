import { describe, expect, it } from 'vitest';
import { checkUpstreamHosts, isPrivateIpLiteral } from '../../src/proxy/ssrf-guard.js';
import type { UpstreamRoute } from '../../src/config/index.js';

function route(target: string): UpstreamRoute {
  return { prefix: '/api', target, stripPrefix: true, timeoutMs: 1000, auth: { scheme: 'none' }, rateLimit: null };
}

describe('isPrivateIpLiteral', () => {
  it.each([
    ['127.0.0.1'],
    ['127.0.0.53'],
    ['10.0.0.1'],
    ['172.16.0.1'],
    ['172.31.255.255'],
    ['192.168.0.1'],
    ['169.254.169.254'], // cloud metadata endpoint
    ['0.0.0.0'],
    ['localhost'],
    ['LOCALHOST'],
    ['::1'],
    ['::'],
    ['::ffff:127.0.0.1'], // IPv4-mapped loopback
    ['fe80::1'],
    ['fc00::1'],
    ['[::1]'], // bracketed form from URL parsing
  ])('flags %s as private', (host) => {
    expect(isPrivateIpLiteral(host)).toBe(true);
  });

  it.each([
    ['203.0.113.10'], // TEST-NET-3 documentation range
    ['8.8.8.8'],
    ['172.15.255.255'], // just below 172.16/12
    ['172.32.0.1'], // just above 172.16/12
    ['example.com'],
    ['2001:db8::1'], // documentation range, not private
  ])('treats %s as public (literal check only)', (host) => {
    expect(isPrivateIpLiteral(host)).toBe(false);
  });

  it('does not mistake malformed input for an IP', () => {
    expect(isPrivateIpLiteral('999.1.1.1')).toBe(false);
    expect(isPrivateIpLiteral('example.com.evil.com')).toBe(false);
  });
});

describe('checkUpstreamHosts (SSRF layer 2: startup DNS check)', () => {
  it('rejects literal private targets even when called directly (defense in depth)', async () => {
    await expect(
      checkUpstreamHosts([route('http://127.0.0.1:4000')], { allowPrivate: false }),
    ).rejects.toThrow(/private address/);
  });

  it('passes a public literal IP without any DNS lookup', async () => {
    // Numeric IPs resolve without touching DNS — deterministic in any sandbox.
    await expect(
      checkUpstreamHosts([route('http://203.0.113.10:4000')], { allowPrivate: false }),
    ).resolves.toBeUndefined();
  });

  it('rejects localhost, which resolves to loopback', async () => {
    await expect(
      checkUpstreamHosts([route('http://localhost:4000')], { allowPrivate: false }),
    ).rejects.toThrow(/private address/);
  });

  it('fails closed on unresolvable hosts', async () => {
    await expect(
      checkUpstreamHosts([route('http://nonexistent.invalid')], { allowPrivate: false }),
    ).rejects.toThrow(/cannot resolve/);
  });

  it('skips all checks under the explicit dev override', async () => {
    await expect(
      checkUpstreamHosts(
        [route('http://localhost:4000'), route('http://nonexistent.invalid')],
        { allowPrivate: true },
      ),
    ).resolves.toBeUndefined();
  });
});
