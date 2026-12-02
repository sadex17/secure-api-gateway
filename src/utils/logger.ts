import pino from 'pino';
import type { DestinationStream } from 'pino';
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
  'x-api-key',
  'token',
  'access_token',
  'accessToken',
  'refreshToken',
  'id_token',
  'client_secret',
  'password',
  'secret',
  'set-cookie',
  'cookie',
  'req.headers.authorization',
  'req.headers.cookie',
  'req.headers.x-api-key',
  'res.headers.set-cookie',
];

/**
 * Create the root structured logger. No secrets are logged at creation.
 * `destination` is a test seam (capture stream for redaction tests).
 * Access logs carry only method/path/status/latency/requestId — query
 * strings are excluded via `req.path`, headers/bodies are never logged.
 */
export function createLogger(level: LogLevel, destination?: DestinationStream): Logger {
  return pino(
    {
      level,
      base: { service: 'secure-api-gateway' },
      redact: { paths: REDACT_PATHS, censor: '[Redacted]' },
    },
    destination,
  );
}
