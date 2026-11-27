import type { Request, Response } from 'express';
import { describe, expect, it, vi } from 'vitest';
import { GatewayError, errorHandler, notFoundHandler } from '../../src/middleware/error-handler.js';

function createMockResponse() {
  const res = {
    statusCode: 0,
    body: undefined as unknown,
    status(code: number) {
      this.statusCode = code;
      return this;
    },
    json(payload: unknown) {
      this.body = payload;
      return this;
    },
  };
  return res as unknown as Response & { statusCode: number; body: unknown };
}

function createMockRequest() {
  return { method: 'GET', path: '/test' } as Request;
}

describe('notFoundHandler', () => {
  it('returns a consistent 404 payload', () => {
    const res = createMockResponse();
    notFoundHandler(createMockRequest(), res);
    expect(res.statusCode).toBe(404);
    expect(res.body).toEqual({
      error: { code: 'NOT_FOUND', message: 'Route GET /test not found' },
    });
  });
});

describe('errorHandler', () => {
  const logger = { error: vi.fn(), warn: vi.fn() };

  it('maps GatewayError to its own status, code, and message', () => {
    const res = createMockResponse();
    const handler = errorHandler(logger);
    handler(new GatewayError(401, 'UNAUTHENTICATED', 'Missing credentials'), createMockRequest(), res, vi.fn());
    expect(res.statusCode).toBe(401);
    expect(res.body).toEqual({ error: { code: 'UNAUTHENTICATED', message: 'Missing credentials' } });
  });

  it('maps malformed JSON bodies to 400 without leaking parser internals', () => {
    const res = createMockResponse();
    const syntaxError = Object.assign(new SyntaxError('Unexpected token'), {
      status: 400,
      type: 'entity.parse.failed',
    });
    errorHandler(logger)(syntaxError, createMockRequest(), res, vi.fn());
    expect(res.statusCode).toBe(400);
    expect(res.body).toEqual({ error: { code: 'INVALID_JSON', message: expect.any(String) } });
    expect(JSON.stringify(res.body)).not.toContain('Unexpected token');
  });

  it('maps unknown errors to a generic 500 with no internals leaked', () => {
    const res = createMockResponse();
    errorHandler(logger)(new Error('database password=hunter2 exploded'), createMockRequest(), res, vi.fn());
    expect(res.statusCode).toBe(500);
    expect(res.body).toEqual({ error: { code: 'INTERNAL_ERROR', message: 'Internal Server Error' } });
    expect(JSON.stringify(res.body)).not.toContain('hunter2');
  });

  it('logs server errors as errors and client errors as warnings', () => {
    logger.error.mockClear();
    logger.warn.mockClear();
    const handler = errorHandler(logger);
    handler(new Error('boom'), createMockRequest(), createMockResponse(), vi.fn());
    handler(new GatewayError(400, 'BAD', 'bad'), createMockRequest(), createMockResponse(), vi.fn());
    expect(logger.error).toHaveBeenCalledTimes(1);
    expect(logger.warn).toHaveBeenCalledTimes(1);
  });
});
