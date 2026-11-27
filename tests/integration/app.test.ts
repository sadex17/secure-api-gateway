import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { createApp } from '../../src/app.js';
import { loadConfig } from '../../src/config/index.js';
import { createLogger } from '../../src/utils/logger.js';

function createTestApp(env: NodeJS.ProcessEnv = {}) {
  const config = loadConfig({ NODE_ENV: 'test', ...env });
  // 'error' level keeps test output clean while still exercising the logger.
  const logger = createLogger('error');
  return createApp({ config, logger });
}

describe('gateway HTTP surface (integration, no live ports)', () => {
  it('identifies the service at the root', async () => {
    const response = await request(createTestApp()).get('/');
    expect(response.status).toBe(200);
    expect(response.body).toMatchObject({
      service: 'secure-api-gateway',
      status: 'running',
      endpoints: { health: '/health', ready: '/ready' },
    });
    expect(typeof response.body.version).toBe('string');
  });

  it('reports liveness at GET /health', async () => {
    const response = await request(createTestApp()).get('/health');
    expect(response.status).toBe(200);
    expect(response.body).toMatchObject({ status: 'ok', service: 'secure-api-gateway' });
    expect(typeof response.body.uptimeSeconds).toBe('number');
  });

  it('reports readiness at GET /ready with an honestly empty check set (Phase 1 has no deps)', async () => {
    const response = await request(createTestApp()).get('/ready');
    expect(response.status).toBe(200);
    expect(response.body).toMatchObject({ status: 'ready', checks: {} });
  });

  it('returns a consistent 404 for unknown routes', async () => {
    const response = await request(createTestApp()).get('/does-not-exist');
    expect(response.status).toBe(404);
    expect(response.body).toEqual({
      error: { code: 'NOT_FOUND', message: 'Route GET /does-not-exist not found' },
    });
  });

  it('rejects malformed JSON with 400', async () => {
    const response = await request(createTestApp())
      .post('/')
      .set('Content-Type', 'application/json')
      .send('{"broken": oops');
    expect(response.status).toBe(400);
    expect(response.body.error.code).toBe('INVALID_JSON');
  });

  it('rejects bodies over the configured limit before any handler runs', async () => {
    const app = createTestApp({ BODY_LIMIT: '10b' });
    const response = await request(app)
      .post('/')
      .set('Content-Type', 'application/json')
      .send({ padding: 'this payload is deliberately larger than ten bytes' });
    expect(response.status).toBe(413);
  });

  it('applies secure HTTP defaults (no framework fingerprint, noSniff set)', async () => {
    const response = await request(createTestApp()).get('/health');
    expect(response.headers['x-powered-by']).toBeUndefined();
    expect(response.headers['x-content-type-options']).toBe('nosniff');
  });
});
