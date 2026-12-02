import { EventEmitter } from 'node:events';
import { Writable } from 'node:stream';
import type { Request, Response } from 'express';
import { describe, expect, it, vi } from 'vitest';
import { requestLogger } from '../../src/middleware/request-logger.js';
import { createLogger } from '../../src/utils/logger.js';

/** Capture stream: lets tests read back exactly what was logged. */
function capture() {
  const lines: string[] = [];
  const stream = new Writable({
    write(chunk, _encoding, callback) {
      lines.push(chunk.toString());
      callback();
    },
  });
  return { stream, lines };
}

describe('log redaction (proven, not assumed)', () => {
  it.each([
    ['authorization header', { authorization: 'Bearer super-secret-token' }, 'super-secret-token'],
    ['api key fields', { apiKey: 'sk-live-abc', api_key: 'sk-live-def' }, 'sk-live'],
    ['x-api-key header name', { 'x-api-key': 'sk-live-ghi' }, 'sk-live-ghi'],
    ['tokens', { token: 'tok-1', access_token: 'tok-2', accessToken: 'tok-3', refreshToken: 'tok-4', id_token: 'tok-5' }, 'tok-'],
    ['credentials', { password: 'hunter2', secret: 's3cr3t', client_secret: 'cs-1' }, 'hunter2'],
    ['cookies', { cookie: 'session=abc', 'set-cookie': 'session=abc' }, 'session=abc'],
    ['nested req headers', { req: { headers: { authorization: 'Bearer nested', cookie: 'c=1', 'x-api-key': 'k' } } }, 'Bearer nested'],
  ])('redacts %s', (_label, logged, secret) => {
    const { stream, lines } = capture();
    const logger = createLogger('info', stream);
    logger.info(logged, 'test event');
    const output = lines.join('');
    expect(output).not.toContain(secret);
    expect(output).toContain('[Redacted]');
  });

  it('keeps operational fields while redacting around them', () => {
    const { stream, lines } = capture();
    const logger = createLogger('info', stream);
    logger.info({ method: 'GET', path: '/api/data', status: 200, requestId: 'req-1', password: 'pw' }, 'request completed');
    const parsed = JSON.parse(lines.join('')) as Record<string, unknown>;
    expect(parsed).toMatchObject({ method: 'GET', path: '/api/data', status: 200, requestId: 'req-1', service: 'secure-api-gateway' });
    expect(JSON.stringify(parsed)).not.toContain('pw');
  });

  it('emits one JSON object per line (log pipeline compatible)', () => {
    const { stream, lines } = capture();
    const logger = createLogger('info', stream);
    logger.info({ a: 1 }, 'one');
    logger.warn({ b: 2 }, 'two');
    expect(lines).toHaveLength(2);
    for (const line of lines) {
      expect(() => JSON.parse(line)).not.toThrow();
    }
  });
});

describe('requestLogger', () => {
  it('logs exactly method/path/status/latency/requestId — no headers, query, or body', async () => {
    const seen: Array<Record<string, unknown>> = [];
    const logger = { info: (obj: Record<string, unknown>) => seen.push(obj) };
    const req = { method: 'POST', path: '/api/echo', get: () => 'Bearer secret', body: { password: 'pw' }, id: 'req-42' } as unknown as Request;
    const res = new EventEmitter() as EventEmitter & Response;
    (res as { statusCode?: number }).statusCode = 201;

    requestLogger(logger)(req, res, vi.fn());
    expect(seen).toHaveLength(0); // nothing logged until the response finishes
    res.emit('finish');
    expect(seen).toHaveLength(1);
    const entry = seen[0] as Record<string, unknown>;
    expect(entry['method']).toBe('POST');
    expect(entry['path']).toBe('/api/echo');
    expect(entry['status']).toBe(201);
    expect(entry['requestId']).toBe('req-42');
    expect(typeof entry['durationMs']).toBe('number');
    expect(JSON.stringify(entry)).not.toContain('secret');
    expect(JSON.stringify(entry)).not.toContain('password');
    expect(Object.keys(entry).sort()).toEqual(['durationMs', 'method', 'path', 'requestId', 'status']);
  });
});
