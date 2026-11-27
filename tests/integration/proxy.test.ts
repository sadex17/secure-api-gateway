import http from 'node:http';
import type { AddressInfo } from 'node:net';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../../src/app.js';
import { loadConfig } from '../../src/config/index.js';
import { createLogger } from '../../src/utils/logger.js';

interface EchoPayload {
  proxied: true;
  method: string;
  url: string;
  receivedRequestId: unknown;
  receivedForwardedFor: unknown;
  receivedConnection: unknown;
  body: unknown;
}

/** Local stub upstream: echoes what the gateway forwarded. Real TCP, no internet. */
function startEchoServer(): Promise<{ server: http.Server; port: number }> {
  const server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (chunk: Buffer) => {
      raw += chunk.toString();
    });
    req.on('end', () => {
      let body: unknown = null;
      if (raw !== '') {
        try {
          body = JSON.parse(raw);
        } catch {
          body = raw;
        }
      }
      const payload: EchoPayload = {
        proxied: true,
        method: req.method ?? '',
        url: req.url ?? '',
        receivedRequestId: req.headers['x-request-id'] ?? null,
        receivedForwardedFor: req.headers['x-forwarded-for'] ?? null,
        receivedConnection: req.headers['connection'] ?? null,
        body,
      };
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(payload));
    });
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      resolve({ server, port: (server.address() as AddressInfo).port });
    });
  });
}

/** Stub that accepts then never answers within the test budget (timeout path). */
function startDelayServer(delayMs: number): Promise<{ server: http.Server; port: number }> {
  const server = http.createServer((_req, res) => {
    setTimeout(() => {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end('{}');
    }, delayMs);
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      resolve({ server, port: (server.address() as AddressInfo).port });
    });
  });
}

function closeServer(server: http.Server): Promise<void> {
  return new Promise((resolve, reject) => {
    server.close((err) => (err ? reject(err) : resolve()));
  });
}

function proxyEnv(upstreams: object) {
  return {
    NODE_ENV: 'test',
    ALLOW_PRIVATE_UPSTREAMS: 'true', // loopback stubs: local-dev override, always explicit
    UPSTREAMS: JSON.stringify(upstreams),
  };
}

describe('proxy integration (local stub upstreams, no live ports in app)', () => {
  let echo: { server: http.Server; port: number };
  let delay: { server: http.Server; port: number };
  let refusedPort: number;

  beforeAll(async () => {
    echo = await startEchoServer();
    delay = await startDelayServer(2000);
    // Reserve a port that is guaranteed closed: bind it, then release it.
    const temp = await startEchoServer();
    refusedPort = temp.port;
    await closeServer(temp.server);
  });

  afterAll(async () => {
    await closeServer(echo.server);
    await closeServer(delay.server);
  });

  function proxyApp() {
    const config = loadConfig(
      proxyEnv({
        routes: [
          { prefix: '/api', target: `http://127.0.0.1:${echo.port}` },
          { prefix: '/keep', target: `http://127.0.0.1:${echo.port}`, stripPrefix: false },
          { prefix: '/slow', target: `http://127.0.0.1:${delay.port}`, timeoutMs: 150 },
          { prefix: '/dead', target: `http://127.0.0.1:${refusedPort}`, timeoutMs: 1000 },
        ],
      }),
    );
    return createApp({ config, logger: createLogger('error') });
  }

  it('forwards method, stripped path, query, and safe headers to the upstream', async () => {
    const response = await request(proxyApp()).get('/api/users?page=2').set('X-Request-Id', 'test-123');
    expect(response.status).toBe(200);
    const payload = response.body as EchoPayload;
    expect(payload.proxied).toBe(true);
    expect(payload.method).toBe('GET');
    expect(payload.url).toBe('/users?page=2'); // prefix stripped, query kept
    expect(payload.receivedRequestId).toBe('test-123');
    expect(payload.receivedForwardedFor).toBeTruthy(); // xfwd asserted by the gateway
    expect(response.headers['x-request-id']).toBe('test-123'); // echoed back to client
  });

  it('generates and propagates a request id when the client sends none', async () => {
    const response = await request(proxyApp()).get('/api/users');
    const payload = response.body as EchoPayload;
    expect(typeof payload.receivedRequestId).toBe('string');
    expect(payload.receivedRequestId).toBe(response.headers['x-request-id']);
  });

  it('preserves the prefix when stripPrefix is false', async () => {
    const response = await request(proxyApp()).get('/keep/users');
    expect(response.status).toBe(200);
    expect((response.body as EchoPayload).url).toBe('/keep/users');
  });

  it('forwards parsed JSON bodies intact (body-parser + proxy re-serialization)', async () => {
    const response = await request(proxyApp())
      .post('/api/echo')
      .set('Content-Type', 'application/json')
      .send({ hello: 'world', nested: { n: 1 } });
    expect(response.status).toBe(200);
    expect((response.body as EchoPayload).body).toEqual({ hello: 'world', nested: { n: 1 } });
    expect((response.body as EchoPayload).url).toBe('/echo');
  });

  it('never forwards client hop-by-hop connection tokens upstream', async () => {
    const response = await request(proxyApp()).get('/api/users').set('Connection', 'keep-alive, x-custom-hop');
    expect(response.status).toBe(200);
    expect(String((response.body as EchoPayload).receivedConnection ?? '')).not.toContain('x-custom-hop');
  });

  it('maps an upstream timeout to 504 with a generic message', async () => {
    const response = await request(proxyApp()).get('/slow/hang');
    expect(response.status).toBe(504);
    expect(response.body).toEqual({
      error: { code: 'GATEWAY_TIMEOUT', message: 'Gateway Timeout' },
    });
  });

  it('maps a refused upstream connection to 502 with a generic message', async () => {
    const response = await request(proxyApp()).get('/dead/anything');
    expect(response.status).toBe(502);
    expect(response.body).toEqual({
      error: { code: 'BAD_GATEWAY', message: 'Bad Gateway' },
    });
    expect(JSON.stringify(response.body)).not.toContain(String(refusedPort));
  });

  it('leaves unmatched paths to the local 404 even with upstreams configured', async () => {
    const response = await request(proxyApp()).get('/unconfigured');
    expect(response.status).toBe(404);
    expect(response.body.error.code).toBe('NOT_FOUND');
  });

  it('never proxies /health, even with a catch-all upstream route', async () => {
    const config = loadConfig(
      proxyEnv({ routes: [{ prefix: '/', target: `http://127.0.0.1:${echo.port}` }] }),
    );
    const app = createApp({ config, logger: createLogger('error') });

    const health = await request(app).get('/health');
    expect(health.status).toBe(200);
    expect(health.body.status).toBe('ok');
    expect(health.body.proxied).toBeUndefined(); // answered locally, not by the stub

    const other = await request(app).get('/anything');
    expect(other.status).toBe(200);
    expect((other.body as EchoPayload).proxied).toBe(true);
  });
});
