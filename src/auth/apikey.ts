import { createHash, timingSafeEqual } from 'node:crypto';
import type { Logger } from '../utils/logger.js';

/**
 * One provisioned API key. Only the SHA-256 hash is stored — the raw key is
 * unrecoverable from config, so a leaked config file or backup does not leak
 * credentials. Operators generate keys offline and store `sha256:<hex>` here
 * (see `hashApiKey`). `id` is a non-secret label (safe to log); `revoked`
 * disables the key without deleting its record (audit trail).
 */
export interface ApiKeyRecord {
  readonly id: string;
  readonly hash: string;
  readonly scopes: readonly string[];
  readonly revoked: boolean;
}

export type ApiKeyResult =
  | { readonly status: 'valid'; readonly id: string; readonly scopes: readonly string[] }
  | { readonly status: 'revoked'; readonly id: string }
  | { readonly status: 'unknown' };

/** Provisioning helper (also the test helper): raw key → storable hash. */
export function hashApiKey(rawKey: string): string {
  return `sha256:${createHash('sha256').update(rawKey, 'utf8').digest('hex')}`;
}

function hashEquals(aHex: string, bHex: string): boolean {
  const a = Buffer.from(aHex, 'utf8');
  const b = Buffer.from(bHex, 'utf8');
  // Lengths are fixed (64 hex chars) since both sides are SHA-256 digests,
  // but guard anyway: timingSafeEqual throws on length mismatch, and a
  // throw path is itself a timing/information oracle.
  if (a.length !== b.length) {
    return false;
  }
  return timingSafeEqual(a, b);
}

/**
 * In-memory key store built once at startup from validated config. Lookup
 * compares hashes with `timingSafeEqual` (no early-exit string compare), so
 * response timing does not reveal key prefixes. Never logs key material —
 * only key ids (non-secret labels) on revoked/failed lookups.
 */
export function createApiKeyStore(
  records: readonly ApiKeyRecord[],
  logger?: Pick<Logger, 'warn'>,
): ApiKeyStore {
  const byHash = records.map((record) => ({ record, hash: record.hash.slice('sha256:'.length) }));
  return {
    verify(presentedKey: string): ApiKeyResult {
      if (typeof presentedKey !== 'string' || presentedKey === '') {
        return { status: 'unknown' };
      }
      const presentedHash = createHash('sha256').update(presentedKey, 'utf8').digest('hex');
      for (const { record, hash } of byHash) {
        if (hashEquals(presentedHash, hash)) {
          if (record.revoked) {
            logger?.warn({ keyId: record.id }, 'API key rejected: revoked');
            return { status: 'revoked', id: record.id };
          }
          return { status: 'valid', id: record.id, scopes: record.scopes };
        }
      }
      logger?.warn({}, 'API key rejected: unknown key');
      return { status: 'unknown' };
    },
  };
}

export interface ApiKeyStore {
  verify(presentedKey: string): ApiKeyResult;
}
