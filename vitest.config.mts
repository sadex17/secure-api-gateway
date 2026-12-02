import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    environment: 'node',
    // Two projects, one suite: unit tests prove logic deterministically
    // (fake clocks, fake backends, no sockets); integration tests prove
    // HTTP behavior against loopback stubs. Run all with `npm test`,
    // or a slice with `npm run test:unit` / `test:integration`.
    projects: [
      {
        test: {
          name: 'unit',
          include: ['tests/unit/**/*.test.ts'],
        },
      },
      {
        test: {
          name: 'integration',
          include: ['tests/integration/**/*.test.ts'],
          // Sandboxed CI is throttled: real sockets + real timers need
          // headroom (the suite documents its one deliberate sleep).
          testTimeout: 20_000,
        },
      },
    ],
    coverage: {
      provider: 'v8',
      reporter: ['text', 'lcov'],
      include: ['src/**/*.ts'],
      // src/index.ts is a 3-line entry shim (start + catch + exit):
      // untestable without killing the worker, so excluded by policy.
      exclude: ['src/index.ts'],
      // Ratchet rule (see docs/testing.md): a PR that drops any metric
      // below the floor fails. Raise the floor when it stays green.
      thresholds: {
        lines: 97,
        functions: 94,
        branches: 95,
        statements: 96,
      },
    },
  },
});
