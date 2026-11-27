import { randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { createApiKeyStore, hashApiKey } from '../../src/auth/apikey.js';

const RAW_A = `sk-test-${randomBytes(16).toString('hex')}`;
const RAW_B = `sk-test-${randomBytes(16).toString('hex')}`;

function testStore() {
  return createApiKeyStore(
    [
      { id: 'svc-a', hash: hashApiKey(RAW_A), scopes: ['read', 'write'], revoked: false },
      { id: 'svc-b', hash: hashApiKey(RAW_B), scopes: [], revoked: false },
      { id: 'svc-old', hash: hashApiKey('sk-test-revoked-key'), scopes: ['read'], revoked: true },
    ],
    { warn: () => {} },
  );
}

describe('createApiKeyStore', () => {
  it('verifies a valid key and returns its id + scopes', () => {
    expect(testStore().verify(RAW_A)).toEqual({
      status: 'valid',
      id: 'svc-a',
      scopes: ['read', 'write'],
    });
  });

  it('returns unknown for wrong keys of any shape, without throwing', () => {
    const store = testStore();
    expect(store.verify('sk-test-wrong-key-with-same-length!!')).toEqual({ status: 'unknown' });
    expect(store.verify('short')).toEqual({ status: 'unknown' });
    expect(store.verify('')).toEqual({ status: 'unknown' });
    expect(store.verify('x'.repeat(10000))).toEqual({ status: 'unknown' });
    expect(store.verify('sk-tëst-ünïcödé-✓')).toEqual({ status: 'unknown' });
  });

  it('distinguishes revoked keys (same 401 semantics downstream, distinct status)', () => {
    expect(testStore().verify('sk-test-revoked-key')).toEqual({ status: 'revoked', id: 'svc-old' });
  });

  it('never returns the hash or raw key material', () => {
    const result = testStore().verify(RAW_A);
    expect(JSON.stringify(result)).not.toContain('sha256:');
    expect(JSON.stringify(result)).not.toContain(RAW_A);
  });

  it('hashApiKey is deterministic and SHA-256 shaped', () => {
    const first = hashApiKey(RAW_A);
    expect(first).toBe(hashApiKey(RAW_A));
    expect(first).toMatch(/^sha256:[0-9a-f]{64}$/);
    expect(hashApiKey(RAW_A)).not.toBe(hashApiKey(RAW_B));
  });
});
