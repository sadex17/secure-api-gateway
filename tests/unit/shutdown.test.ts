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
function createFakeServer(state: FakeServerState): Server {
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
  return server as unknown as Server;
}

describe('setupGracefulShutdown', () => {
  it('closes the server exactly once even when invoked twice', async () => {
    const state: FakeServerState = { closedCalls: 0, closeBehavior: 'ok' };
    const shutdown = setupGracefulShutdown(createFakeServer(state), silentLogger, {
      shutdownTimeoutMs: 1000,
    });
    await Promise.all([shutdown(), shutdown()]);
    expect(state.closedCalls).toBe(1);
  });

  it('rejects when draining exceeds the shutdown timeout', async () => {
    const state: FakeServerState = { closedCalls: 0, closeBehavior: 'hang' };
    const shutdown = setupGracefulShutdown(createFakeServer(state), silentLogger, {
      shutdownTimeoutMs: 50,
    });
    await expect(shutdown()).rejects.toThrow(/timed out/);
    expect(state.closedCalls).toBe(1);
  });

  it('surfaces server close errors instead of swallowing them', async () => {
    const state: FakeServerState = { closedCalls: 0, closeBehavior: 'error' };
    const shutdown = setupGracefulShutdown(createFakeServer(state), silentLogger, {
      shutdownTimeoutMs: 1000,
    });
    await expect(shutdown()).rejects.toThrow(/close failed/);
  });
});
