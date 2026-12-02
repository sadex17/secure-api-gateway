/**
 * Centralized runtime configuration.
 *
 * Why this module exists: every runtime value the gateway needs (port, log
 * level, limits, timeouts, upstream routes) is read from environment
 * variables HERE and nowhere else. Business logic imports the frozen
 * `GatewayConfig` object. Invalid config aborts startup with the offending
 * variable named, so the service never runs half-configured (fail fast).
 */

import {
  ALLOWED_JWT_ALGORITHMS,
  assertValidPublicKeyPem,
  type JwtAlgorithm,
  type JwtConfig,
} from '../auth/jwt.js';
import { type ApiKeyRecord } from '../auth/apikey.js';
import { assertValidIpList } from '../middleware/ip-controls.js';
import {
  type RateLimitKeyBy,
  type RateLimitOnError,
  type RateLimitPolicy,
} from '../ratelimit/limiter.js';
import type { RouteAuth } from '../middleware/require-auth.js';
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
  /** Per-route auth policy. `none` keeps the route public (explicit). */
  readonly auth: RouteAuth;
  /** Per-route rate-limit policy, or null for unlimited. */
  readonly rateLimit: RateLimitPolicy | null;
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
   * Validated JWT settings, or null when no route uses JWT auth (JWT_* vars
   * are then ignored). Non-null guarantees a usable key source + claims.
   */
  readonly jwt: JwtConfig | null;
  /**
   * Validated API-key records, or null when no route uses API keys (API_KEYS
   * is then ignored). Non-null guarantees usable hashes + unique ids.
   */
  readonly apiKeys: readonly ApiKeyRecord[] | null;
  /**
   * Redis URL for rate limiting, or null when no route is limited (REDIS_URL
   * is then ignored). Redis is internal infra: any host is allowed — the
   * SSRF guard governs proxy targets, not operator-configured backends.
   */
  readonly redisUrl: string | null;
  /**
   * What happens when the Redis backend fails. `fail-open` (default) keeps
   * serving without quota (loudly logged); `fail-closed` refuses with 503.
   * See ADR 0006 for the rationale.
   */
  readonly rateLimitOnError: RateLimitOnError;
  /**
   * Exact CORS origins (`https://app.example.com`). Empty = never emit
   * CORS headers (safest default for an API gateway).
   */
  readonly corsOrigins: readonly string[];
  /**
   * Global IP controls. Deny wins; empty allow-list allows all. Applies to
   * every route including health endpoints — include your probers.
   */
  readonly ipAllowlist: readonly string[];
  readonly ipDenylist: readonly string[];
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
  const { prefix, target, stripPrefix, timeoutMs, auth, ratelimit } = entry as Record<string, unknown>;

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
    auth: parseRouteAuth(auth, index),
    rateLimit: parseRouteRateLimit(ratelimit, index),
  };
}

const RATE_LIMIT_KEY_BY: readonly RateLimitKeyBy[] = ['ip', 'principal', 'route'];

/**
 * Per-route quota. Unlimited-by-default is explicit (`undefined`); any other
 * value must be a well-formed policy — a typo must never silently mean
 * "unlimited" on a route the operator meant to protect.
 */
function parseRouteRateLimit(raw: unknown, index: number): RateLimitPolicy | null {
  if (raw === undefined) {
    return null;
  }
  if (typeof raw !== 'object' || raw === null) {
    throw new Error(`Invalid UPSTREAMS: routes[${index}].ratelimit must be an object`);
  }
  const { windowMs, max, keyBy } = raw as { windowMs?: unknown; max?: unknown; keyBy?: unknown };
  if (typeof windowMs !== 'number' || !Number.isSafeInteger(windowMs) || windowMs <= 0) {
    throw new Error(`Invalid UPSTREAMS: routes[${index}].ratelimit.windowMs must be a positive integer (ms)`);
  }
  if (typeof max !== 'number' || !Number.isSafeInteger(max) || max <= 0) {
    throw new Error(`Invalid UPSTREAMS: routes[${index}].ratelimit.max must be a positive integer`);
  }
  if (keyBy !== undefined && !(RATE_LIMIT_KEY_BY as readonly unknown[]).includes(keyBy)) {
    throw new Error(
      `Invalid UPSTREAMS: routes[${index}].ratelimit.keyBy must be one of ${RATE_LIMIT_KEY_BY.join(', ')}`,
    );
  }
  return { windowMs, max, keyBy: (keyBy as RateLimitKeyBy | undefined) ?? 'ip' };
}

/**
 * Redis is required ONLY when a route is actually limited — same conditional
 * pattern as JWT/API keys. Scheme-restricted to redis(s); no private-IP
 * blocking (internal infra, operator-configured, not request-driven).
 */
function parseRedisUrl(env: NodeJS.ProcessEnv, rateLimitRequired: boolean): string | null {
  const raw = (env['REDIS_URL'] ?? '').trim();
  if (!rateLimitRequired) {
    return null;
  }
  if (raw === '') {
    throw new Error('Invalid REDIS_URL: required when a route uses rate limiting');
  }
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new Error('Invalid REDIS_URL: not a valid URL');
  }
  if (url.protocol !== 'redis:' && url.protocol !== 'rediss:') {
    throw new Error(`Invalid REDIS_URL: must use redis(s), got ${url.protocol}`);
  }
  return raw;
}

/**
 * Per-route auth policy. Public-by-default is explicit (`"none"` or
 * omitted); any other value must be a well-formed jwt policy. Unknown
 * schemes fail closed — a typo must never silently mean "public".
 */
function parseRouteAuth(raw: unknown, index: number): RouteAuth {
  if (raw === undefined || raw === 'none') {
    return { scheme: 'none' };
  }
  if (raw === 'jwt' || raw === 'apikey') {
    return { scheme: raw, scopes: [] };
  }
  if (typeof raw === 'object' && raw !== null) {
    const { scheme, scopes } = raw as { scheme?: unknown; scopes?: unknown };
    if (scheme !== 'jwt' && scheme !== 'apikey') {
      throw new Error(
        `Invalid UPSTREAMS: routes[${index}].auth.scheme must be "jwt" or "apikey" (got ${JSON.stringify(scheme)})`,
      );
    }
    if (scopes === undefined) {
      return { scheme: 'jwt', scopes: [] };
    }
    if (!Array.isArray(scopes) || !scopes.every((s) => typeof s === 'string' && s !== '')) {
      throw new Error(`Invalid UPSTREAMS: routes[${index}].auth.scopes must be non-empty strings`);
    }
    return { scheme, scopes: [...scopes] };
  }
  throw new Error(
    `Invalid UPSTREAMS: routes[${index}].auth must be "none", "jwt", "apikey", or {"scheme":...,"scopes":[...]}`,
  );
}

const DEFAULT_JWT_ALGORITHMS: readonly JwtAlgorithm[] = ['RS256'];
function isJwtAlgorithm(value: string): value is JwtAlgorithm {
  return (ALLOWED_JWT_ALGORITHMS as readonly string[]).includes(value);
}

const DEFAULT_CLOCK_SKEW_SECONDS = 5;

/**
 * JWT settings are validated ONLY when a route actually requires them.
 * A gateway with no jwt routes ignores JWT_* entirely (no phantom
 * failures); a gateway WITH jwt routes fails fast on any gap — a
 * protected route must never run with half-configured auth.
 */
function parseJwt(
  env: NodeJS.ProcessEnv,
  jwtRequired: boolean,
  allowPrivate: boolean,
): JwtConfig | null {
  if (!jwtRequired) {
    return null;
  }
  const issuer = (env['JWT_ISSUER'] ?? '').trim();
  if (issuer === '') {
    throw new Error('Invalid JWT_ISSUER: required when a route uses JWT auth (non-empty string)');
  }
  const audience = (env['JWT_AUDIENCE'] ?? '').trim();
  if (audience === '') {
    throw new Error('Invalid JWT_AUDIENCE: required when a route uses JWT auth (non-empty string)');
  }

  const rawAlgorithms = env['JWT_ALGORITHMS'];
  const parsedAlgorithms =
    rawAlgorithms === undefined || rawAlgorithms.trim() === ''
      ? [...DEFAULT_JWT_ALGORITHMS]
      : rawAlgorithms.split(',').map((a) => a.trim().toUpperCase());
  const algorithms: JwtAlgorithm[] = [];
  for (const alg of parsedAlgorithms) {
    if (!isJwtAlgorithm(alg)) {
      throw new Error(
        `Invalid JWT_ALGORITHMS: ${JSON.stringify(alg)} not supported ` +
          `(allowed: ${ALLOWED_JWT_ALGORITHMS.join(', ')}; symmetric HS* rejected by design)`,
      );
    }
    algorithms.push(alg);
  }

  const rawSkew = env['JWT_CLOCK_SKEW_SECONDS'] ?? String(DEFAULT_CLOCK_SKEW_SECONDS);
  if (!/^\d+$/.test(rawSkew.trim())) {
    throw new Error('Invalid JWT_CLOCK_SKEW_SECONDS: must be a non-negative integer (seconds)');
  }
  const clockSkewSeconds = Number(rawSkew);

  const rawJwksUri = (env['JWT_JWKS_URI'] ?? '').trim();
  const rawPublicKey = env['JWT_PUBLIC_KEY'] ?? '';
  if (rawJwksUri === '' && rawPublicKey.trim() === '') {
    throw new Error(
      'Invalid JWT configuration: set JWT_JWKS_URI or JWT_PUBLIC_KEY when a route uses JWT auth',
    );
  }
  let jwksUri: string | undefined;
  if (rawJwksUri !== '') {
    let url: URL;
    try {
      url = new URL(rawJwksUri);
    } catch {
      throw new Error('Invalid JWT_JWKS_URI: not a valid URL');
    }
    // Key delivery over plaintext HTTP invites key injection — require TLS
    // except in local dev (where loopback stubs are the norm).
    if (url.protocol !== 'https:' && !(allowPrivate && url.protocol === 'http:')) {
      throw new Error('Invalid JWT_JWKS_URI: must use https (http allowed only with ALLOW_PRIVATE_UPSTREAMS=true)');
    }
    if (!allowPrivate && isPrivateIpLiteral(url.hostname)) {
      throw new Error(
        'Invalid JWT_JWKS_URI: resolves to a private address ' +
          '(set ALLOW_PRIVATE_UPSTREAMS=true for local development only)',
      );
    }
    jwksUri = url.toString();
  }
  let publicKeyPem: string | undefined;
  if (rawPublicKey.trim() !== '') {
    // Env-provided PEMs arrive with escaped newlines: decode them first.
    publicKeyPem = rawPublicKey.replace(/\\n/g, '\n');
    assertValidPublicKeyPem(publicKeyPem);
  }
  return { issuer, audience, algorithms, clockSkewSeconds, jwksUri, publicKeyPem };
}

/** Storage format for one provisioned key: `sha256:` + 64 lowercase hex chars. */
const API_KEY_HASH_PATTERN = /^sha256:[0-9a-f]{64}$/;

/**
 * API keys are validated ONLY when a route actually requires them — the same
 * conditional pattern as JWT. Only hashes are stored (raw keys are
 * unrecoverable from config), ids are unique non-empty labels, revoked
 * defaults to false.
 */
function parseApiKeys(env: NodeJS.ProcessEnv, apiKeyRequired: boolean): readonly ApiKeyRecord[] | null {
  if (!apiKeyRequired) {
    return null;
  }
  const raw = env['API_KEYS'];
  if (raw === undefined || raw.trim() === '') {
    throw new Error('Invalid API_KEYS: required when a route uses API-key auth (JSON like {"keys":[...]})');
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new Error('Invalid API_KEYS: must be JSON like {"keys":[{"id":"svc-a","hash":"sha256:..."}]}');
  }
  if (typeof parsed !== 'object' || parsed === null || !Array.isArray((parsed as { keys?: unknown }).keys)) {
    throw new Error('Invalid API_KEYS: must be an object with a "keys" array');
  }
  const keys = (parsed as { keys: unknown[] }).keys;
  if (keys.length === 0) {
    throw new Error('Invalid API_KEYS: "keys" must contain at least one key');
  }
  const seen = new Set<string>();
  return keys.map((entry, index): ApiKeyRecord => {
    if (typeof entry !== 'object' || entry === null) {
      throw new Error(`Invalid API_KEYS: keys[${index}] must be an object`);
    }
    const { id, hash, scopes, revoked } = entry as Record<string, unknown>;
    if (typeof id !== 'string' || id.trim() === '') {
      throw new Error(`Invalid API_KEYS: keys[${index}].id must be a non-empty string`);
    }
    if (seen.has(id)) {
      throw new Error(`Invalid API_KEYS: duplicate id ${JSON.stringify(id)}`);
    }
    seen.add(id);
    if (typeof hash !== 'string' || !API_KEY_HASH_PATTERN.test(hash)) {
      throw new Error(
        `Invalid API_KEYS: keys[${index}].hash must be "sha256:" + 64 lowercase hex chars (store hashes, never raw keys)`,
      );
    }
    if (scopes !== undefined && (!Array.isArray(scopes) || !scopes.every((s) => typeof s === 'string' && s !== ''))) {
      throw new Error(`Invalid API_KEYS: keys[${index}].scopes must be non-empty strings`);
    }
    if (revoked !== undefined && typeof revoked !== 'boolean') {
      throw new Error(`Invalid API_KEYS: keys[${index}].revoked must be a boolean`);
    }
    return {
      id,
      hash,
      scopes: scopes === undefined ? [] : [...(scopes as string[])],
      revoked: revoked ?? false,
    };
  });
}

/**
 * CORS origins: exact `scheme://host[:port]` values, stored normalized.
 * Anything else (paths, wildcards, credentials, garbage) fails fast — a
 * sloppy origin entry silently breaking browsers is worse than a boot error.
 */
function parseCorsOrigins(raw: string | undefined): readonly string[] {
  if (raw === undefined || raw.trim() === '') {
    return [];
  }
  return raw.split(',').map((entry) => {
    const origin = entry.trim();
    let url: URL;
    try {
      url = new URL(origin);
    } catch {
      throw new Error(`Invalid CORS_ORIGINS: ${JSON.stringify(origin)} is not a valid origin`);
    }
    if ((url.protocol !== 'http:' && url.protocol !== 'https:') || url.username !== '' || url.pathname !== '/' || url.search !== '' || url.hash !== '') {
      throw new Error(
        `Invalid CORS_ORIGINS: ${JSON.stringify(origin)} must be a bare origin like "https://app.example.com"`,
      );
    }
    return url.origin;
  }).filter((origin) => origin !== '');
}

/**
 * IP allow/deny lists: comma-separated literals or IPv4 CIDR. Empty
 * segments are dropped (trailing commas are harmless); everything else
 * must be matchable or boot fails.
 */
function parseIpList(name: string, raw: string | undefined): readonly string[] {
  if (raw === undefined || raw.trim() === '') {
    return [];
  }
  const entries = raw.split(',').map((entry) => entry.trim()).filter((entry) => entry !== '');
  assertValidIpList(name, entries);
  return entries;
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
  const trustProxy = (env['TRUST_PROXY'] ?? DEFAULTS.trustProxy).trim();
  // Sanity check, not full validation: quotes/semicolons/backslashes never
  // appear in legitimate `trust proxy` syntax (hops, IPs, CIDRs, names).
  // Rejecting them fails fast on typos instead of trusting the wrong hops.
  if (/['";\\]/.test(trustProxy)) {
    throw new Error('Invalid TRUST_PROXY: must be hop count, IPs/CIDRs, or names (no quotes or semicolons)');
  }
  const upstreams = parseUpstreamTable(env['UPSTREAMS'], upstreamTimeoutMs, allowPrivateUpstreams);
  const jwtRequired = upstreams.some((route) => route.auth.scheme === 'jwt');
  const apiKeyRequired = upstreams.some((route) => route.auth.scheme === 'apikey');
  const rateLimitRequired = upstreams.some((route) => route.rateLimit !== null);
  const config: GatewayConfig = {
    env: parseEnum('NODE_ENV', env['NODE_ENV'], ['development', 'test', 'production'] as const, DEFAULTS.env),
    port: parsePort(env['PORT']),
    logLevel: parseEnum('LOG_LEVEL', env['LOG_LEVEL'], ['debug', 'info', 'warn', 'error'] as const, DEFAULTS.logLevel),
    trustProxy,
    bodyLimit: parseBodyLimit(env['BODY_LIMIT']),
    upstreamTimeoutMs,
    shutdownTimeoutMs: parsePositiveInt('SHUTDOWN_TIMEOUT_MS', env['SHUTDOWN_TIMEOUT_MS'], DEFAULTS.shutdownTimeoutMs),
    upstreams,
    jwt: parseJwt(env, jwtRequired, allowPrivateUpstreams),
    apiKeys: parseApiKeys(env, apiKeyRequired),
    redisUrl: parseRedisUrl(env, rateLimitRequired),
    rateLimitOnError: parseEnum(
      'RATELIMIT_ON_ERROR',
      env['RATELIMIT_ON_ERROR'],
      ['fail-open', 'fail-closed'] as const,
      'fail-open',
    ),
    corsOrigins: parseCorsOrigins(env['CORS_ORIGINS']),
    ipAllowlist: parseIpList('IP_ALLOWLIST', env['IP_ALLOWLIST']),
    ipDenylist: parseIpList('IP_DENYLIST', env['IP_DENYLIST']),
    allowPrivateUpstreams,
  };
  return Object.freeze(config);
}
