import { isIP } from 'node:net';
import type { NextFunction, Request, RequestHandler, Response } from 'express';
import { GatewayError } from './error-handler.js';

/**
 * Global IP allow/deny lists. Semantics: deny wins over allow; an empty
 * allow-list means "allow all" (fail-open default — restrictions are
 * operator opt-in). Denied requests get 403 with a generic message.
 *
 * Applies to EVERYTHING including /health and /ready: if you set an
 * allow-list, include your orchestrator's prober or liveness checks fail.
 *
 * Matching: exact IPv4/IPv6 plus IPv4 CIDR. IPv4-mapped IPv6
 * (`::ffff:127.0.0.1`, which is what Express reports for IPv4 clients) is
 * normalized before matching, so lists work regardless of socket family.
 * IPv6 CIDR is rejected at config time (exact matches only) — documented
 * follow-up, not silent misbehavior.
 */
export function normalizeIp(ip: string): string {
  const lower = ip.toLowerCase();
  const mapped = lower.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);
  if (mapped?.[1] !== undefined) {
    return mapped[1];
  }
  return lower.replace(/^\[|\]$/g, '');
}

function ipv4ToInt(ip: string): number | null {
  const parts = ip.split('.');
  if (parts.length !== 4 || !parts.every((p) => /^\d+$/.test(p))) {
    return null;
  }
  const octets = parts.map(Number);
  if (!octets.every((n) => n >= 0 && n <= 255)) {
    return null;
  }
  // >>> 0 keeps it unsigned 32-bit (bitwise ops are signed in JS).
  return ((octets[0] as number) * 2 ** 24 + (octets[1] as number) * 2 ** 16 + (octets[2] as number) * 2 ** 8 + (octets[3] as number)) >>> 0;
}

function parseCidrV4(entry: string): { base: number; maskBits: number } | null {
  // Only called when entry contains '/'. An empty mask ("10.0.0.1/") must
  // NOT parse as /0 (match-all) — that would turn a typo into allow-the-world.
  const slash = entry.indexOf('/');
  const maskText = entry.slice(slash + 1);
  if (!/^\d+$/.test(maskText)) {
    return null;
  }
  const base = ipv4ToInt(entry.slice(0, slash));
  const maskBits = Number(maskText); // digits-only per the check above: always a non-negative integer
  if (base === null || maskBits > 32) {
    return null;
  }
  return { base, maskBits };
}

/** True when `ip` matches one literal or CIDR entry. Garbage never matches. */
export function ipMatchesList(ip: string, list: readonly string[]): boolean {
  const normalized = normalizeIp(ip);
  const asInt = ipv4ToInt(normalized);
  for (const rawEntry of list) {
    const entry = rawEntry.trim();
    if (entry === '') {
      continue;
    }
    if (asInt !== null && entry.includes('/')) {
      const cidr = parseCidrV4(entry);
      if (cidr !== null) {
        // >>> 0 on both sides: compare as unsigned.
        const mask = cidr.maskBits === 0 ? 0 : (0xffffffff << (32 - cidr.maskBits)) >>> 0;
        if (((asInt & mask) >>> 0) === ((cidr.base & mask) >>> 0)) {
          return true;
        }
        continue;
      }
      continue; // malformed CIDR: validation rejects it at boot; never match here
    }
    if (normalizeIp(entry) === normalized) {
      return true;
    }
  }
  return false;
}

/** Deny wins; empty allow-list allows all. Unknown IPs fail closed only when listed. */
export function isIpAllowed(ip: string, allow: readonly string[], deny: readonly string[]): boolean {
  if (ipMatchesList(ip, deny)) {
    return false;
  }
  if (allow.length === 0) {
    return true;
  }
  return ipMatchesList(ip, allow);
}

export function ipControls(allow: readonly string[], deny: readonly string[]): RequestHandler {
  return (req: Request, _res: Response, next: NextFunction): void => {
    // req.ip honors the gateway's `trust proxy` setting: with the default
    // (trust nothing) a spoofed X-Forwarded-For is ignored and the socket
    // address is used. Tests pin both behaviors.
    if (!isIpAllowed(req.ip ?? 'unknown', allow, deny)) {
      next(new GatewayError(403, 'FORBIDDEN', 'Forbidden'));
      return;
    }
    next();
  };
}

/** Config-time validation: every entry must be matchable (literal or v4 CIDR). */
export function assertValidIpList(name: string, list: readonly string[]): void {
  for (const rawEntry of list) {
    const entry = rawEntry.trim();
    if (entry === '') {
      throw new Error(`Invalid ${name}: entries must not be empty`);
    }
    if (entry.includes('/')) {
      if (isIP(entry.slice(0, entry.indexOf('/'))) === 6) {
        throw new Error(
          `Invalid ${name}: IPv6 CIDR ${JSON.stringify(entry)} is not supported (use exact IPv6 addresses)`,
        );
      }
      if (parseCidrV4(entry) === null) {
        throw new Error(`Invalid ${name}: ${JSON.stringify(entry)} is not a valid IPv4 address or CIDR`);
      }
      continue;
    }
    if (isIP(normalizeIp(entry)) === 0) {
      throw new Error(`Invalid ${name}: ${JSON.stringify(entry)} is not a valid IP address`);
    }
  }
}
