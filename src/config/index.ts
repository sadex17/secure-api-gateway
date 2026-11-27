/**
 * Centralized runtime configuration.
 *
 * Why this module exists: every runtime value the gateway needs (port, log
 * level, limits, timeouts, upstream routes) is read from environment
 * variables HERE and nowhere else. Business logic imports the frozen
 * `GatewayConfig` object. Invalid config aborts startup with the offending
 * variable named, so the service never runs half-configured (fail fast).
 */

import { isPrivateIpLiteral } from '../proxy/ssrf-guard.js';

export type NodeEnv = 'development' | 'test' | 'production';
export type LogLevel = 'debug' | 'info' | 'warn' | 'error';

/**
 * One proxy route. First matching prefix wins (routes are matched in order).
 * `prefix` is an Express mount path (segment-aware: "/api" matches
 * "/api/users" but NOT "/apix"). `stripPrefix` (default true) removes the
 * prefix before forwarding, so clients see "/api/users" while the upstream
 * sees "/users". `timeoutMs` overrides the global upstream budget.
 */
export interface UpstreamRoute {
  readonly prefix: string;
  /** Validated "http(s)://host[:port]" with no credentials. */
  readonly target: string;
  readonly stripPrefix: boolean;
  readonly timeoutMs: number;
}

export interface GatewayConfig {
  readonly env: NodeEnv;
  /** TCP port to listen on (1-65535). */
  readonly port: number;
  readonly logLevel: LogLevel;
  /**
   * Raw TRUST_PROXY value. Empty string means "trust no proxy" — the safe
   * default. Use {@link parseTrustProxy} to convert for Express.
   */
  readonly trustProxy: string;
  /** express.json() body limit, e.g. "1mb". */
  readonly bodyLimit: string;
  /** Default upstream response budget in ms (per-route override possible). */
  readonly upstreamTimeoutMs: number;
  /** Graceful-shutdown drain budget in ms. */
  readonly shutdownTimeoutMs: number;
  /** Ordered proxy route table. Empty = no proxying (health-only gateway). */
  readonly upstreams: readonly UpstreamRoute[];
  /**
   * Dev-only escape hatch: allow loopback/private/link-local upstream
   * targets. NEVER true in production — it disables the SSRF guard. When
   * true, startup logs a warning; when false (default), private targets are
   * rejected and non-literal hostnames are DNS-checked at startup.
   */
  readonly allowPrivateUpstreams: boolean;
}

const DEFAULTS = {
  env: 'development',
  port: 3000,
  logLevel: 'info',
  trustProxy: '',
  bodyLimit: '1mb',
  upstreamTimeoutMs: 10_000,
  shutdownTimeoutMs: 10_000,
  allowPrivateUpstreams: false,
} as const;

/** express.json() accepts byte strings like "1mb" — accept the same shape. */
const BODY_LIMIT_PATTERN = /^\d+(\.\d+)?\s*(b|kb|mb|gb)$/i;

function parsePort(raw: string | undefined): number {
  const value = raw ?? String(DEFAULTS.port);
  if (!/^\d+$/.test(value.trim())) {
    throw new Error(`Invalid PORT=${JSON.stringify(raw)}: must be an integer 1-65535`);
  }
  const port = Number(value);
  if (!Number.isSafeInteger(port) || port < 1 || port > 65535) {
    throw new Error(`Invalid PORT=${JSON.stringify(raw)}: must be an integer 1-65535`);
  }
  return port;
}

function parseEnum<T extends string>(
  name: string,
  raw: string | undefined,
  allowed: readonly T[],
  fallback: T,
): T {
  const value = raw ?? fallback;
  if (!allowed.includes(value as T)) {
    throw new Error(
      `Invalid ${name}=${JSON.stringify(raw)}: must be one of ${allowed.join(', ')}`,
    );
  }
  return value as T;
}

function parsePositiveInt(name: string, raw: string | undefined, fallback: number): number {
  const value = raw ?? String(fallback);
  if (!/^\d+$/.test(value.trim())) {
    throw new Error(`Invalid ${name}=${JSON.stringify(raw)}: must be a positive integer (ms)`);
  }
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed <= 0) {
    throw new Error(`Invalid ${name}=${JSON.stringify(raw)}: must be a positive integer (ms)`);
  }
  return parsed;
}

function parseBodyLimit(raw: string | undefined): string {
  const value = (raw ?? DEFAULTS.bodyLimit).trim();
  if (!BODY_LIMIT_PATTERN.test(value) && !/^\d+$/.test(value)) {
    throw new Error(
      `Invalid BODY_LIMIT=${JSON.stringify(raw)}: use bytes like "1mb", "500kb" or a byte count`,
    );
  }
  return value;
}

/**
 * Convert the raw TRUST_PROXY string into the value Express expects.
 * Empty/whitespace means "trust nothing" (secure default against header
 * spoofing). A bare number means "trust that many hops" (e.g. "1" behind
 * one load balancer). Anything else passes through as Express subnet/name
 * syntax.
 */
export function parseTrustProxy(raw: string): boolean | number | string {
  const value = raw.trim();
  if (value === '' || value.toLowerCase() === 'false') {
    return false;
  }
  if (value.toLowerCase() === 'true') {
    return true;
  }
  if (/^\d+$/.test(value)) {
    return Number(value);
  }
  return value;
}

function normalizePrefix(raw: unknown, index: number): string {
  if (typeof raw !== 'string' || !raw.startsWith('/')) {
    throw new Error(`Invalid UPSTREAMS: routes[${index}].prefix must be a path starting with "/"`);
  }
  // Strip trailing slashes so "/api/" and "/api" behave identically.
  const normalized = raw.replace(/\/+$/, '') || '/';
  if (normalized.includes('?') || normalized.includes('#')) {
    throw new Error(`Invalid UPSTREAMS: routes[${index}].prefix must not contain query or fragment`);
  }
  return normalized;
}

function parseUpstreamRoute(
  entry: unknown,
  index: number,
  fallbackTimeoutMs: number,
  allowPrivate: boolean,
): UpstreamRoute {
  if (typeof entry !== 'object' || entry === null) {
    throw new Error(`Invalid UPSTREAMS: routes[${index}] must be an object`);
  }
  const { prefix, target, stripPrefix, timeoutMs } = entry as Record<string, unknown>;

  const normalizedPrefix = normalizePrefix(prefix, index);

  if (typeof target !== 'string') {
    throw new Error(`Invalid UPSTREAMS: routes[${index}].target must be a URL string`);
  }
  let url: URL;
  try {
    url = new URL(target);
  } catch {
    throw new Error(`Invalid UPSTREAMS: routes[${index}].target is not a valid URL`);
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new Error(
      `Invalid UPSTREAMS: routes[${index}].target must use http(s), got ${url.protocol}`,
    );
  }
  if (url.username !== '' || url.password !== '') {
    throw new Error(`Invalid UPSTREAMS: routes[${index}].target must not contain credentials`);
  }
  // Literal private/loopback IPs are rejected here (sync). Hostnames are
  // DNS-checked at startup in server.ts — see ssrf-guard.ts for why the
  // check is split across two layers.
  if (!allowPrivate && isPrivateIpLiteral(url.hostname)) {
    throw new Error(
      `Invalid UPSTREAMS: routes[${index}].target resolves to a private address ` +
        `(set ALLOW_PRIVATE_UPSTREAMS=true for local development only)`,
    );
  }

  if (stripPrefix !== undefined && typeof stripPrefix !== 'boolean') {
    throw new Error(`Invalid UPSTREAMS: routes[${index}].stripPrefix must be a boolean`);
  }
  let routeTimeout = fallbackTimeoutMs;
  if (timeoutMs !== undefined) {
    if (typeof timeoutMs !== 'number' || !Number.isSafeInteger(timeoutMs) || timeoutMs <= 0) {
      throw new Error(
        `Invalid UPSTREAMS: routes[${index}].timeoutMs must be a positive integer (ms)`,
      );
    }
    routeTimeout = timeoutMs;
  }

  return {
    prefix: normalizedPrefix,
    // Normalized origin: scheme + host + explicit port, no path/query.
    target: url.origin,
    stripPrefix: stripPrefix ?? true,
    timeoutMs: routeTimeout,
  };
}

/**
 * Parse the UPSTREAMS route table. Throws naming the variable and route.
 */
function parseUpstreamTable(
  raw: string | undefined,
  fallbackTimeoutMs: number,
  allowPrivate: boolean,
): readonly UpstreamRoute[] {
  if (raw === undefined || raw.trim() === '') {
    return [];
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new Error('Invalid UPSTREAMS: must be JSON like {"routes":[{"prefix":"/api","target":"http://host:4000"}]}');
  }
  if (typeof parsed !== 'object' || parsed === null || !Array.isArray((parsed as { routes?: unknown }).routes)) {
    throw new Error('Invalid UPSTREAMS: must be an object with a "routes" array');
  }
  const routes = (parsed as { routes: unknown[] }).routes;
  if (routes.length === 0) {
    throw new Error('Invalid UPSTREAMS: "routes" must contain at least one route');
  }
  const seen = new Set<string>();
  return routes.map((entry, index) => {
    const route = parseUpstreamRoute(entry, index, fallbackTimeoutMs, allowPrivate);
    if (seen.has(route.prefix)) {
      throw new Error(`Invalid UPSTREAMS: duplicate prefix ${JSON.stringify(route.prefix)}`);
    }
    seen.add(route.prefix);
    return route;
  });
}

/**
 * Load and validate config. Accepts an explicit env mapping (default:
 * process.env) so tests can pass fake environments without mutating globals.
 * Throws a descriptive Error on the first invalid value. Never logs — the
 * caller decides what is safe to print (and secrets must never be printed).
 */
export function loadConfig(env: NodeJS.ProcessEnv = process.env): GatewayConfig {
  const upstreamTimeoutMs = parsePositiveInt(
    'UPSTREAM_TIMEOUT_MS',
    env['UPSTREAM_TIMEOUT_MS'],
    DEFAULTS.upstreamTimeoutMs,
  );
  const allowPrivateUpstreams =
    (env['ALLOW_PRIVATE_UPSTREAMS'] ?? '').trim().toLowerCase() === 'true';
  const config: GatewayConfig = {
    env: parseEnum('NODE_ENV', env['NODE_ENV'], ['development', 'test', 'production'] as const, DEFAULTS.env),
    port: parsePort(env['PORT']),
    logLevel: parseEnum('LOG_LEVEL', env['LOG_LEVEL'], ['debug', 'info', 'warn', 'error'] as const, DEFAULTS.logLevel),
    trustProxy: (env['TRUST_PROXY'] ?? DEFAULTS.trustProxy).trim(),
    bodyLimit: parseBodyLimit(env['BODY_LIMIT']),
    upstreamTimeoutMs,
    shutdownTimeoutMs: parsePositiveInt('SHUTDOWN_TIMEOUT_MS', env['SHUTDOWN_TIMEOUT_MS'], DEFAULTS.shutdownTimeoutMs),
    upstreams: parseUpstreamTable(env['UPSTREAMS'], upstreamTimeoutMs, allowPrivateUpstreams),
    allowPrivateUpstreams,
  };
  return Object.freeze(config);
}
