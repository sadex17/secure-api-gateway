import { describe, expect, it, vi } from 'vitest';
import { createProxyReqHandler, writeProxyErrorResponse, type ProxyRequestState } from '../../src/proxy/proxy.middleware.js';

function mockServerResponse(headersSent: boolean, endThrows = false) {
  const calls: { writeHead: Array<[number, unknown]>; end: unknown[] } = { writeHead: [], end: [] };
  const res = {
    headersSent,
    writeHead: vi.fn((status: number, headers: unknown) => {
      calls.writeHead.push([status, headers]);
    }),
    end: vi.fn((payload?: unknown) => {
      calls.end.push(payload);
      if (endThrows) {
        throw new Error('socket gone');
      }
    }),
  };
  return { res: res as never, calls };
}

describe('writeProxyErrorResponse', () => {
  it('writes a generic 502 JSON error without leaking upstream detail', () => {
    const { res, calls } = mockServerResponse(false);
    writeProxyErrorResponse(res, { status: 502, code: 'BAD_GATEWAY' });
    expect(calls.writeHead).toEqual([[502, { 'Content-Type': 'application/json' }]]);
    expect(calls.end).toHaveLength(1);
    expect(calls.end[0]).toBe(JSON.stringify({ error: { code: 'BAD_GATEWAY', message: 'Bad Gateway' } }));
  });

  it('writes Gateway Timeout for 504 mappings', () => {
    const { res, calls } = mockServerResponse(false);
    writeProxyErrorResponse(res, { status: 504, code: 'GATEWAY_TIMEOUT' });
    expect(calls.writeHead[0]?.[0]).toBe(504);
    expect(String(calls.end[0])).toContain('Gateway Timeout');
  });

  it('ends best-effort when headers were already sent (no second writeHead)', () => {
    const { res, calls } = mockServerResponse(true);
    writeProxyErrorResponse(res, { status: 502, code: 'BAD_GATEWAY' });
    expect(calls.writeHead).toHaveLength(0);
    expect(calls.end).toHaveLength(1);
  });

  it('absorbs end() failures on already-sent responses', () => {
    const { res } = mockServerResponse(true, true);
    expect(() => writeProxyErrorResponse(res, { status: 502, code: 'BAD_GATEWAY' })).not.toThrow();
  });

  it('destroys non-HTTP sockets instead of writing', () => {
    const destroyed: unknown[] = [];
    const socket = { destroy: () => destroyed.push(true) };
    writeProxyErrorResponse(socket, { status: 502, code: 'BAD_GATEWAY' });
    expect(destroyed).toEqual([true]);
  });

  it('absorbs destroy failures on non-HTTP sockets', () => {
    const socket = {
      destroy: () => {
        throw new Error('already gone');
      },
    };
    expect(() => writeProxyErrorResponse(socket, { status: 504, code: 'GATEWAY_TIMEOUT' })).not.toThrow();
  });
});

describe('createProxyReqHandler', () => {
  function mockProxyReq(headersSent: boolean) {
    const removed: string[] = [];
    const setHeaders: Record<string, string> = {};
    const written: unknown[] = [];
    const proxyReq = {
      headersSent,
      removeHeader: (name: string): void => {
        removed.push(name);
      },
      setHeader: (name: string, value: string): void => {
        setHeaders[name] = value;
      },
      getHeader: (name: string): string | undefined =>
        name.toLowerCase() === 'content-type' ? 'application/json' : undefined,
      write: (chunk: unknown): void => {
        written.push(chunk);
      },
    };
    return { proxyReq: proxyReq as never, removed, setHeaders, written };
  }

  function mockReq() {
    return {
      readableEnded: true,
      body: { hello: 'world' },
      id: 'req-1',
    } as never;
  }

  it('tracks the upstream request, strips hop-by-hop, propagates the id, rewrites the body last', () => {
    const pending = new WeakMap<object, ProxyRequestState>();
    const req = mockReq();
    pending.set(req, { timedOut: false });
    const { proxyReq, removed, setHeaders, written } = mockProxyReq(false);
    createProxyReqHandler(pending)(proxyReq as never, req as never);
    expect(pending.get(req)?.proxyReq).toBe(proxyReq);
    expect(removed).toContain('connection');
    expect(removed).toContain('transfer-encoding');
    expect(setHeaders['X-Request-Id']).toBe('req-1');
    expect(written).toHaveLength(1);
    expect(String(written[0])).toContain('hello');
  });

  it('skips all mutation on re-emit after headers are sent (no ERR_HTTP_HEADERS_SENT)', () => {
    const pending = new WeakMap<object, ProxyRequestState>();
    const sentProxyReq = {
      headersSent: true,
      removeHeader: (): void => {
        throw new Error('Cannot remove headers after they are sent to the client');
      },
      setHeader: (): void => {
        throw new Error('must not be called');
      },
      getHeader: (): undefined => undefined,
      write: (): void => {
        throw new Error('must not be called');
      },
    };
    expect(() =>
      createProxyReqHandler(pending)(sentProxyReq as never, mockReq() as never),
    ).not.toThrow();
  });

  it('works when the request was never registered (no state to track)', () => {
    const { proxyReq, removed } = mockProxyReq(false);
    expect(() => createProxyReqHandler(new WeakMap())(proxyReq as never, mockReq() as never)).not.toThrow();
    expect(removed).toContain('connection');
  });
});
