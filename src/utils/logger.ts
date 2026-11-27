import pino from 'pino';
import type { LogLevel } from '../config/index.js';

export type Logger = pino.Logger;

/**
 * Keys that must never appear in logs. Pino redacts them anywhere in a
 * logged object (output shows "[Redacted]"). Add new secret-bearing keys
 * here as phases introduce them (API keys, JWTs, upstream credentials).
 */
const REDACT_PATHS = [
  'authorization',
  'apiKey',
  'api_key',
  'apiKeys',
  'token',
  'accessToken',
  'refreshToken',
  'password',
  'secret',
  'set-cookie',
  'cookie',
  'req.headers.authorization',
  'req.headers.cookie',
];

/** Create the root structured logger. No secrets are logged at creation. */
export function createLogger(level: LogLevel): Logger {
  return pino({
    level,
    base: { service: 'secure-api-gateway' },
    redact: { paths: REDACT_PATHS, censor: '[Redacted]' },
  });
}
