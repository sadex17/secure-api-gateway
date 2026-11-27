/**
 * SSRF guard: second layer of upstream safety.
 *
 * Why two layers: config validation (`loadConfig`) is synchronous, so it can
 * only judge *literal* IP addresses in targets. Hostnames ("api.internal")
 * need DNS resolution, which is async — that check lives here and runs once
 * at startup in server.ts, BEFORE the gateway starts listening. A hostname
 * that resolves to a private/loopback/link-local address aborts startup.
 *
 * Known limitation (documented honestly): DNS is resolved per request by the
 * proxy, so a hostile DNS that *changes* answers between startup check and
 * request time (DNS rebinding) is not fully mitigated. The startup check
 * catches misconfiguration — the overwhelmingly common case — and the
 * allow-list design (config-only targets, never client input) keeps the
 * residual risk narrow. Full per-request re-resolution is follow-up work.
 */

import { lookup } from 'node:dns/promises';

/** Anything with a destination URL: upstream routes, JWKS endpoints, ... */
type ExternalTarget = { readonly target: string };

/** Literal-IP check: true for loopback, private, link-local, and odd ranges. */
export function isPrivateIpLiteral(host: string): boolean {
  const h = host.toLowerCase().replace(/^\[|\]$/g, '');
  if (h === 'localhost') {
    return true;
  }
  if (isPrivateIPv4(h)) {
    return true;
  }
  if (h.includes(':')) {
    return isPrivateIPv6(h);
  }
  return false;
}

function isPrivateIPv4(host: string): boolean {
  const parts = host.split('.');
  if (parts.length !== 4 || !parts.every((p) => /^\d+$/.test(p))) {
    return false;
  }
  const octets = parts.map(Number);
  if (!octets.every((n) => n >= 0 && n <= 255)) {
    return false;
  }
  const [a, b] = octets as [number, number, number, number];
  return (
    a === 10 || // 10.0.0.0/8 (RFC 1918)
    a === 127 || // 127.0.0.0/8 loopback
    (a === 172 && b >= 16 && b <= 31) || // 172.16.0.0/12 (RFC 1918)
    (a === 192 && b === 168) || // 192.168.0.0/16 (RFC 1918)
    (a === 169 && b === 254) || // 169.254.0.0/16 link-local + cloud metadata endpoints
    a === 0 // 0.0.0.0/8 ("this network")
  );
}

function isPrivateIPv6(host: string): boolean {
  if (host === '::1' || host === '::') {
    return true;
  }
  // IPv4-mapped IPv6 (e.g. ::ffff:127.0.0.1): judge the embedded address.
  const mapped = host.match(/^(?:::ffff:)(.+)$/);
  if (mapped?.[1] !== undefined && isPrivateIPv4(mapped[1])) {
    return true;
  }
  return (
    host.startsWith('fe80:') || // link-local
    host.startsWith('fc') || // unique local fc00::/7
    host.startsWith('fd') ||
    host.startsWith('ff') // multicast
  );
}

/**
 * Fail-closed startup check: resolve every non-literal upstream hostname and
 * reject the boot if ANY address is non-public. Throws naming the host.
 * Skipped entirely when `allowPrivate` (local-dev override) is true — the
 * caller must log a warning in that case.
 */
export async function checkUpstreamHosts(
  targets: readonly ExternalTarget[],
  opts: { allowPrivate: boolean },
): Promise<void> {
  if (opts.allowPrivate) {
    return;
  }
  for (const route of targets) {
    const hostname = new URL(route.target).hostname;
    if (isPrivateIpLiteral(hostname)) {
      // Belt and suspenders: config validation already rejects these, but
      // hostnames can hide behind case tricks — re-check the parsed form.
      throw new Error(
        `Unsafe target ${route.target}: resolves to a private address ` +
          `(set ALLOW_PRIVATE_UPSTREAMS=true for local development only)`,
      );
    }
    let addresses: Array<{ address: string }>;
    try {
      addresses = await lookup(hostname, { all: true });
    } catch {
      throw new Error(
        `Unsafe target ${route.target}: cannot resolve host ${JSON.stringify(hostname)} (fail closed)`,
      );
    }
    const privateHit = addresses.find((a) => isPrivateIpLiteral(a.address));
    if (privateHit !== undefined) {
      throw new Error(
        `Unsafe target ${route.target}: host ${JSON.stringify(hostname)} ` +
          `resolves to private address ${privateHit.address} ` +
          `(set ALLOW_PRIVATE_UPSTREAMS=true for local development only)`,
      );
    }
  }
}
