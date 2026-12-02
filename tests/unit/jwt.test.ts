import { generateKeyPairSync } from 'node:crypto';
import jwt, { type SignOptions } from 'jsonwebtoken';
import { describe, expect, it } from 'vitest';
import { createJwtVerifier, type JwtConfig } from '../../src/auth/jwt.js';
import { GatewayError } from '../../src/middleware/error-handler.js';

const ISSUER = 'https://issuer.test';
const AUDIENCE = 'gateway-test';

const { publicKey, privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
const PUBLIC_PEM = publicKey.export({ format: 'pem', type: 'spki' }).toString();
const PRIVATE_PEM = privateKey.export({ format: 'pem', type: 'pkcs8' }).toString();

// A second, untrusted key: signatures from it must fail verification.
const { privateKey: otherPrivateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
const OTHER_PRIVATE_PEM = otherPrivateKey.export({ format: 'pem', type: 'pkcs8' }).toString();

function baseConfig(overrides: Partial<JwtConfig> = {}): JwtConfig {
  return {
    issuer: ISSUER,
    audience: AUDIENCE,
    algorithms: ['RS256'],
    clockSkewSeconds: 0,
    publicKeyPem: PUBLIC_PEM,
    ...overrides,
  };
}

function sign(
  payload: Record<string, unknown> = { sub: 'user-1' },
  options: { key?: string; alg?: 'RS256' | 'HS256'; kid?: string | null; issuer?: string | null; audience?: string | null; expiresIn?: SignOptions['expiresIn'] } = {},
): string {
  const { key = PRIVATE_PEM, alg = 'RS256', kid = 'test-key', issuer = ISSUER, audience = AUDIENCE, expiresIn = '1h' } = options;
  return jwt.sign(payload, alg === 'HS256' ? 'shared-secret' : key, {
    algorithm: alg,
    ...(kid !== null ? { keyid: kid } : {}),
    ...(issuer !== null ? { issuer } : {}),
    ...(audience !== null ? { audience } : {}),
    expiresIn,
  });
}

async function codeOf(promise: Promise<unknown>): Promise<{ status: number; code: string }> {
  try {
    await promise;
  } catch (err) {
    expect(err).toBeInstanceOf(GatewayError);
    const gateway = err as GatewayError;
    return { status: gateway.status, code: gateway.code };
  }
  throw new Error('expected verification to reject');
}

const silentLogger = { warn: () => {} };

describe('createJwtVerifier (static key)', () => {
  it('accepts a valid token and extracts sub + scopes', async () => {
    const verifier = createJwtVerifier(baseConfig(), silentLogger);
    const principal = await verifier.verify(sign({ sub: 'user-1', scope: 'read write' }));
    expect(principal).toEqual({ sub: 'user-1', scopes: ['read', 'write'], issuer: ISSUER });
  });

  it('merges scope string and scp array, deduped', async () => {
    const verifier = createJwtVerifier(baseConfig(), silentLogger);
    const principal = await verifier.verify(
      sign({ sub: 'user-1', scope: 'read write', scp: ['write', 'admin'] }),
    );
    expect(principal.scopes).toEqual(['read', 'write', 'admin']);
  });

  it('accepts tokens without scopes (scopes are opt-in per route)', async () => {
    const verifier = createJwtVerifier(baseConfig(), silentLogger);
    const principal = await verifier.verify(sign({ sub: 'user-1' }));
    expect(principal.scopes).toEqual([]);
  });

  it('rejects tokens with an empty sub (present but meaningless)', async () => {
    const verifier = createJwtVerifier(baseConfig(), silentLogger);
    expect(await codeOf(verifier.verify(sign({ sub: '' })))).toEqual({
      status: 401,
      code: 'INVALID_TOKEN',
    });
  });

  it('rejects expired tokens with TOKEN_EXPIRED', async () => {
    const verifier = createJwtVerifier(baseConfig(), silentLogger);
    expect(await codeOf(verifier.verify(sign({}, { expiresIn: '-10s' })))).toEqual({
      status: 401,
      code: 'TOKEN_EXPIRED',
    });
  });

  it('honours explicit clock-skew tolerance, nothing more', async () => {
    const token = sign({ sub: 'user-1' }, { expiresIn: '-3s' });
    const tolerant = createJwtVerifier(baseConfig({ clockSkewSeconds: 10 }), silentLogger);
    expect((await tolerant.verify(token)).sub).toBe('user-1');
    const strict = createJwtVerifier(baseConfig({ clockSkewSeconds: 0 }), silentLogger);
    expect(await codeOf(strict.verify(token))).toEqual({ status: 401, code: 'TOKEN_EXPIRED' });
  });

  it.each([
    ['wrong audience', { audience: 'someone-else' }],
    ['wrong issuer', { issuer: 'https://evil.test' }],
    ['future nbf', {}],
  ])('rejects %s with INVALID_TOKEN', async (_label, overrides) => {
    const verifier = createJwtVerifier(baseConfig(), silentLogger);
    const payload =
      _label === 'future nbf'
        ? { sub: 'user-1', nbf: Math.floor(Date.now() / 1000) + 3600 }
        : { sub: 'user-1' };
    expect(await codeOf(verifier.verify(sign(payload, overrides)))).toEqual({
      status: 401,
      code: 'INVALID_TOKEN',
    });
  });

  it('rejects missing sub with INVALID_TOKEN', async () => {
    const verifier = createJwtVerifier(baseConfig(), silentLogger);
    expect(await codeOf(verifier.verify(sign({} as Record<string, unknown>)))).toEqual({
      status: 401,
      code: 'INVALID_TOKEN',
    });
  });

  it('rejects forged signatures with INVALID_TOKEN', async () => {
    const verifier = createJwtVerifier(baseConfig(), silentLogger);
    expect(await codeOf(verifier.verify(sign({ sub: 'user-1' }, { key: OTHER_PRIVATE_PEM })))).toEqual({
      status: 401,
      code: 'INVALID_TOKEN',
    });
  });

  it.each([['empty'], ['not-a-jwt'], ['a.b'], ['a.b.c']])('rejects malformed token %s', async (token) => {
    const verifier = createJwtVerifier(baseConfig(), silentLogger);
    expect(await codeOf(verifier.verify(token))).toEqual({ status: 401, code: 'INVALID_TOKEN' });
  });

  it('rejects alg:none without any crypto', async () => {
    const encode = (obj: object): string => Buffer.from(JSON.stringify(obj)).toString('base64url');
    const forged = `${encode({ alg: 'none', typ: 'JWT' })}.${encode({ sub: 'user-1' })}.`;
    const verifier = createJwtVerifier(baseConfig(), silentLogger);
    expect(await codeOf(verifier.verify(forged))).toEqual({ status: 401, code: 'INVALID_TOKEN' });
  });

  it('rejects HS256 even though jsonwebtoken could verify it', async () => {
    const token = sign({ sub: 'user-1' }, { alg: 'HS256' });
    const verifier = createJwtVerifier(baseConfig(), silentLogger);
    expect(await codeOf(verifier.verify(token))).toEqual({ status: 401, code: 'INVALID_TOKEN' });
  });

  it('ignores kid for the single static key (documented behavior)', async () => {
    const verifier = createJwtVerifier(baseConfig(), silentLogger);
    const principal = await verifier.verify(sign({ sub: 'user-1' }, { kid: 'unknown-kid' }));
    expect(principal.sub).toBe('user-1');
  });

  it('rejects tokens with an empty kid when JWKS is configured', async () => {
    const verifier = createJwtVerifier(
      baseConfig({ jwksUri: 'https://jwks.test/.well-known/jwks.json', publicKeyPem: undefined }),
      silentLogger,
    );
    expect(await codeOf(verifier.verify(sign({ sub: 'user-1' }, { kid: '' })))).toEqual({
      status: 401,
      code: 'INVALID_TOKEN',
    });
  });

  it('rejects tokens without a kid when JWKS is configured (kid is mandatory there)', async () => {
    const verifier = createJwtVerifier(
      baseConfig({ jwksUri: 'https://jwks.test/.well-known/jwks.json', publicKeyPem: undefined }),
      silentLogger,
    );
    expect(await codeOf(verifier.verify(sign({ sub: 'user-1' }, { kid: null })))).toEqual({
      status: 401,
      code: 'INVALID_TOKEN',
    });
  });

  it('fails closed when no key source is configured at all', async () => {
    const withoutKey: JwtConfig = {
      issuer: ISSUER,
      audience: AUDIENCE,
      algorithms: ['RS256'],
      clockSkewSeconds: 0,
    };
    const verifier = createJwtVerifier(withoutKey, silentLogger);
    expect(await codeOf(verifier.verify(sign({ sub: 'user-1' })))).toEqual({
      status: 401,
      code: 'INVALID_TOKEN',
    });
  });

  it('generic messages never leak token details', async () => {
    const verifier = createJwtVerifier(baseConfig(), silentLogger);
    try {
      await verifier.verify('super.secret.payload');
      expect.unreachable();
    } catch (err) {
      const gateway = err as GatewayError;
      expect(gateway.message).toBe('Unauthenticated');
      expect(JSON.stringify(gateway)).not.toContain('super.secret');
    }
  });
});
