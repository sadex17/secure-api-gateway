import type { Server } from 'node:http';
import { describe, expect, it, vi } from 'vitest';
import { setupGracefulShutdown } from '../../src/server.js';
import type { Logger } from '../../src/utils/logger.js';

const silentLogger = {
  info: vi.fn(),
  warn: vi.fn(),
  error: vi.fn(),
} as unknown as Logger;

interface FakeServerState {
  closedCalls: number;
  closeBehavior: 'ok' | 'hang' | 'error';
}

/** Minimal Server stand-in: real close/connection semantics, no sockets. */
function createFakeServer(state: FakeServerState): { server: Server; emitConnection: (socket: unknown) => void } {
  const listeners = new Map<string, (arg?: unknown) => void>();
  const server = {
    on(event: string, listener: (arg?: unknown) => void) {
      listeners.set(event, listener);
      return server;
    },
    close(callback?: (err?: Error) => void) {
      state.closedCalls += 1;
      if (state.closeBehavior === 'ok') {
        callback?.();
      } else if (state.closeBehavior === 'error') {
        callback?.(new Error('close failed'));
      }
      // 'hang': never calls back, exercising the force-timeout path.
      return server;
    },
  };
  return {
    server: server as unknown as Server,
    emitConnection: (socket: unknown) => listeners.get('connection')?.(socket),
  };
}

describe('setupGracefulShutdown', () => {
  it('closes the server exactly once even when invoked twice', async () => {
    const state: FakeServerState = { closedCalls: 0, closeBehavior: 'ok' };
    const shutdown = setupGracefulShutdown(createFakeServer(state).server, silentLogger, {
      shutdownTimeoutMs: 1000,
    });
    await Promise.all([shutdown(), shutdown()]);
    expect(state.closedCalls).toBe(1);
  });

  it('rejects when draining exceeds the shutdown timeout', async () => {
    const state: FakeServerState = { closedCalls: 0, closeBehavior: 'hang' };
    const shutdown = setupGracefulShutdown(createFakeServer(state).server, silentLogger, {
      shutdownTimeoutMs: 50,
    });
    await expect(shutdown()).rejects.toThrow(/timed out/);
    expect(state.closedCalls).toBe(1);
  });

  it('destroys tracked open sockets when the force timeout fires', async () => {
    const state: FakeServerState = { closedCalls: 0, closeBehavior: 'hang' };
    const { server, emitConnection } = createFakeServer(state);
    const destroyed: unknown[] = [];
    const shutdown = setupGracefulShutdown(server, silentLogger, { shutdownTimeoutMs: 50 });
    // Connection arrives after wiring (as in production) so it is tracked.
    emitConnection({
      destroy: () => destroyed.push(true),
      on: () => undefined,
    });
    await expect(shutdown()).rejects.toThrow(/timed out/);
    expect(destroyed).toEqual([true]);
  });

  it('surfaces server close errors instead of swallowing them', async () => {
    const state: FakeServerState = { closedCalls: 0, closeBehavior: 'error' };
    const shutdown = setupGracefulShutdown(createFakeServer(state).server, silentLogger, {
      shutdownTimeoutMs: 1000,
    });
    await expect(shutdown()).rejects.toThrow(/close failed/);
  });
});
