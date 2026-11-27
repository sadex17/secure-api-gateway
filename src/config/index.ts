/**
 * Centralized runtime configuration.
 *
 * Why this module exists: every runtime value the gateway needs (port, log
 * level, limits, timeouts) is read from environment variables HERE and
 * nowhere else. Business logic imports the frozen `GatewayConfig` object.
 * Invalid config aborts startup with the offending variable named, so the
 * service never runs half-configured (fail fast).
 */

export type NodeEnv = 'development' | 'test' | 'production';
export type LogLevel = 'debug' | 'info' | 'warn' | 'error';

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
  /** Upstream response timeout budget in ms (enforced from Phase 2). */
  readonly upstreamTimeoutMs: number;
  /** Graceful-shutdown drain budget in ms. */
  readonly shutdownTimeoutMs: number;
}

const DEFAULTS = {
  env: 'development',
  port: 3000,
  logLevel: 'info',
  trustProxy: '',
  bodyLimit: '1mb',
  upstreamTimeoutMs: 10_000,
  shutdownTimeoutMs: 10_000,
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
 * Empty/whitespace means "trust nothing" (secure default). A bare number
 * means "trust that many hops" (e.g. "1" behind one load balancer).
 * Anything else passes through as Express subnet/name syntax.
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

/**
 * Load and validate config. Accepts an explicit env mapping (default:
 * process.env) so tests can pass fake environments without mutating globals.
 * Throws a descriptive Error on the first invalid value. Never logs — the
 * caller decides what is safe to print (and secrets must never be printed).
 */
export function loadConfig(env: NodeJS.ProcessEnv = process.env): GatewayConfig {
  const config: GatewayConfig = {
    env: parseEnum('NODE_ENV', env['NODE_ENV'], ['development', 'test', 'production'] as const, DEFAULTS.env),
    port: parsePort(env['PORT']),
    logLevel: parseEnum('LOG_LEVEL', env['LOG_LEVEL'], ['debug', 'info', 'warn', 'error'] as const, DEFAULTS.logLevel),
    trustProxy: (env['TRUST_PROXY'] ?? DEFAULTS.trustProxy).trim(),
    bodyLimit: parseBodyLimit(env['BODY_LIMIT']),
    upstreamTimeoutMs: parsePositiveInt('UPSTREAM_TIMEOUT_MS', env['UPSTREAM_TIMEOUT_MS'], DEFAULTS.upstreamTimeoutMs),
    shutdownTimeoutMs: parsePositiveInt('SHUTDOWN_TIMEOUT_MS', env['SHUTDOWN_TIMEOUT_MS'], DEFAULTS.shutdownTimeoutMs),
  };
  return Object.freeze(config);
}
