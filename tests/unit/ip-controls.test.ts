import { describe, expect, it } from 'vitest';
import {
  assertValidIpList,
  ipMatchesList,
  isIpAllowed,
  normalizeIp,
} from '../../src/middleware/ip-controls.js';

describe('normalizeIp', () => {
  it('unwraps IPv4-mapped IPv6 (what Express reports for IPv4 clients)', () => {
    expect(normalizeIp('::ffff:127.0.0.1')).toBe('127.0.0.1');
  });

  it('lowercases and de-brackets IPv6', () => {
    expect(normalizeIp('[::1]')).toBe('::1');
    expect(normalizeIp('FE80::1')).toBe('fe80::1');
  });

  it('leaves plain IPv4 untouched', () => {
    expect(normalizeIp('10.1.2.3')).toBe('10.1.2.3');
  });
});

describe('ipMatchesList', () => {
  it('matches exact IPv4 addresses (including via mapped form)', () => {
    expect(ipMatchesList('127.0.0.1', ['127.0.0.1'])).toBe(true);
    expect(ipMatchesList('::ffff:127.0.0.1', ['127.0.0.1'])).toBe(true);
    expect(ipMatchesList('127.0.0.2', ['127.0.0.1'])).toBe(false);
  });

  it('matches exact IPv6 addresses', () => {
    expect(ipMatchesList('::1', ['::1'])).toBe(true);
    expect(ipMatchesList('::2', ['::1'])).toBe(false);
  });

  it('matches IPv4 CIDR ranges with correct boundaries', () => {
    expect(ipMatchesList('10.1.2.3', ['10.1.2.0/24'])).toBe(true);
    expect(ipMatchesList('10.1.3.3', ['10.1.2.0/24'])).toBe(false);
    expect(ipMatchesList('192.168.0.1', ['192.168.0.1/32'])).toBe(true);
    expect(ipMatchesList('192.168.0.2', ['192.168.0.1/32'])).toBe(false);
    expect(ipMatchesList('8.8.8.8', ['0.0.0.0/0'])).toBe(true);
  });

  it('never matches garbage against real addresses (validation rejects it at boot)', () => {
    expect(ipMatchesList('1.2.3.4', ['not-an-ip'])).toBe(false);
    expect(ipMatchesList('1.2.3.4', ['10.0.0.0/99'])).toBe(false);
    expect(ipMatchesList('1.2.3.4', [''])).toBe(false);
    expect(ipMatchesList('1.2.3.4', ['a.b.c.d'])).toBe(false);
    expect(ipMatchesList('999.1.1.1', ['10.0.0.0/8'])).toBe(false); // out-of-range octet: no match, no crash
  });
});

describe('isIpAllowed', () => {
  it('allows everything when no lists are set (restrictions are opt-in)', () => {
    expect(isIpAllowed('1.2.3.4', [], [])).toBe(true);
  });

  it('lets deny win over allow', () => {
    expect(isIpAllowed('10.0.0.5', ['10.0.0.0/8'], ['10.0.0.5'])).toBe(false);
    expect(isIpAllowed('10.0.0.6', ['10.0.0.0/8'], [])).toBe(true);
  });

  it('restricts to the allow-list when set', () => {
    expect(isIpAllowed('10.0.0.6', ['10.0.0.6'], [])).toBe(true);
    expect(isIpAllowed('10.0.0.7', ['10.0.0.6'], [])).toBe(false);
  });
});

describe('assertValidIpList', () => {
  it('accepts literals, v4 CIDR, and exact v6', () => {
    expect(() => assertValidIpList('IP_ALLOWLIST', ['10.0.0.1', '192.168.0.0/24', '::1', '::ffff:10.0.0.1'])).not.toThrow();
  });

  it.each([
    ['not an ip', ['nope']],
    ['bad octet', ['999.1.1.1']],
    ['bad mask', ['10.0.0.0/33']],
    ['non-IP base', ['999.1.1.1/24']],
    ['empty mask (must never mean /0 match-all)', ['10.0.0.1/']],
    ['negative mask', ['10.0.0.0/-1']],
    ['ipv6 CIDR', ['fe80::/10']],
    ['empty entry', ['10.0.0.1', '']],
  ])('rejects %s', (_label, list) => {
    expect(() => assertValidIpList('IP_ALLOWLIST', list)).toThrow(/IP_ALLOWLIST/);
  });
});
