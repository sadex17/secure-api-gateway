import { startServer } from './server.js';

// Thin executable entry: all wiring lives in server.ts (testable without
// binding a port). `tsx src/index.ts` for dev, `node dist/index.js` in prod.
// Config/SSRF errors print their (secret-free) message and exit non-zero.
startServer().catch((err: unknown) => {
  const message = err instanceof Error ? err.message : String(err);
  console.error(`Secure API Gateway failed to start: ${message}`);
  process.exit(1);
});
