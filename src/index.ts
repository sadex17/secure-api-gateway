import { startServer } from './server.js';

// Thin executable entry: all wiring lives in server.ts (testable without
// binding a port). `tsx src/index.ts` for dev, `node dist/index.js` in prod.
startServer();
